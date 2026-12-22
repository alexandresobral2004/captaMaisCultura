import {
  classificarAbrangencia,
  restritoAOutraRegiao,
  type Abrangencia,
} from '../../triagem/regiao';
import type {
  CandidatoDescoberto,
  ConfigExecucaoFailFast,
  DecisaoCurtoCircuito,
  DocumentoExtraido,
} from '../tipos';
import type { AutomatoAhoCorasick } from './aho-corasick';
import type { CategoriaDicionarioEdital } from './dicionarios-secoes';
import { obterModeloScorer } from '../fase7-governance/modelo-scorer';
import { avaliarComRegressaoLogistica, extrairFeatures } from '../fase7-governance/scorer-regressao-logistica';
import { validarPrazoPorJanelaProximidade } from './validador-temporal';

/**
 * Fase 6 - Regras 11, 12 e 13:
 * - Valida coocorrência estrutural de seções normativas via Aho-Corasick
 * - Valida janela temporal ±15 tokens
 * - Valida restrição territorial do Ceará/Nordeste/Brasil (regiao.ts)
 * - Calcula Zone Scoring ponderado (URL/Metadados + Cabeçalho + Corpo/Eixo + Território/Prazo - Penalidades)
 */

const REGEX_NUMERACAO_EDITAL =
  /\b(?:edital|chamada\s+p[uú]blica|chamamento\s+p[uú]blico|sele[cç][aã]o\s+p[uú]blica)[^\n]{0,40}?\bn[º°o.]?\s*\d{1,4}\s*\/\s*202\d\b/i;

const REGEX_EDITAL_ENCERRADO = /\b(?:encerrado|conclu[íi]do|finalizado|fechado|divulgado|premiados?|agraciados?|adjudicad[oa]|homologad[oa])\b/i;

function detectarEditalEncerrado(texto: string): boolean {
  // Busca por palavras-chave de encerramento nos primeiros 5000 chars
  const amostra = texto.slice(0, 5000);

  // Conta ocorrências de palavras-chave
  const matches = amostra.match(REGEX_EDITAL_ENCERRADO) || [];
  if (matches.length > 0) return true;

  // Padrões adicionais com contexto
  const padroesCunho = [
    /resultado\s+(?:divulgado|final|publicado)/i,
    /sele[cç][aã]o\s+(?:encerrada|conclu[íi]da)/i,
    /inscri[cç][aã]o\s+(?:finalizada|encerrada)/i,
    /processo\s+(?:conclu[íi]do|finalizado)/i,
    /candidatos?\s+(?:selecionados?|aprovados?)/i,
  ];

  for (const padrao of padroesCunho) {
    if (padrao.test(amostra)) return true;
  }

  return false;
}

export interface ZonasPontuacao {
  urlEMetadados: number;   // 0..15
  cabecalho: number;       // 0..25
  corpoEstrutura: number;  // 0..40
  territorioEPrazo: number;// 0..20
  penalidades: number;     // 0..-60
}

export interface ResultadoAvaliacaoProfunda {
  decisao: DecisaoCurtoCircuito;
  statusSugerido: 'aprovar' | 'duvida' | 'descartar';
  scoreTotal: number;
  zonas: ZonasPontuacao;
  eixoDetectado: 'Cultura' | 'Pesquisa';
  abrangencia: Abrangencia;
  secoesEncontradas: string[];
  dataLimiteIso: string | null;
  motivos: string[];
}

export function avaliarDocumentoProfundo(params: {
  candidato: CandidatoDescoberto;
  documento: DocumentoExtraido;
  automato: AutomatoAhoCorasick<CategoriaDicionarioEdital>;
  config: ConfigExecucaoFailFast;
}): ResultadoAvaliacaoProfunda {
  const { candidato, documento, automato, config } = params;
  const tituloEfetivo = candidato.tituloInferido || documento.forensePdf?.title || candidato.orgao;
  const motivos: string[] = [];

  // 1. Checagem de restrição territorial (Ceará / Nordeste / Brasil)
  const regiao = restritoAOutraRegiao({
    titulo: tituloEfetivo,
    orgao: candidato.orgao,
    descricao: candidato.trechoContexto,
  });
  if (regiao.restrito) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase6_evaluation',
        regra: 'R13_VETO_TERRITORIAL',
        motivo: regiao.motivo ?? 'Restrito a outro estado ou município fora do Ceará',
      },
      statusSugerido: 'descartar',
      scoreTotal: 0,
      zonas: { urlEMetadados: 0, cabecalho: 0, corpoEstrutura: 0, territorioEPrazo: 0, penalidades: 0 },
      eixoDetectado: candidato.eixoPortal === 'Pesquisa' ? 'Pesquisa' : 'Cultura',
      abrangencia: 'Brasil',
      secoesEncontradas: [],
      dataLimiteIso: null,
      motivos: [regiao.motivo ?? 'Restrição territorial'],
    };
  }

  // 1.5. Checagem de edital já encerrado (Regra 15)
  if (detectarEditalEncerrado(documento.textoLimpo)) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase6_evaluation',
        regra: 'R15_EDITAL_ENCERRADO',
        motivo: 'Edital já encerrado ou com processo de seleção concluído',
      },
      statusSugerido: 'descartar',
      scoreTotal: 0,
      zonas: { urlEMetadados: 0, cabecalho: 0, corpoEstrutura: 0, territorioEPrazo: 0, penalidades: 0 },
      eixoDetectado: candidato.eixoPortal === 'Pesquisa' ? 'Pesquisa' : 'Cultura',
      abrangencia: 'Brasil',
      secoesEncontradas: [],
      dataLimiteIso: null,
      motivos: ['Edital já encerrado ou seleção concluída'],
    };
  }

  // 1.6. Scorer treinado (regressão logística): pega encerrados que a R15 não cobre.
  // Limiar alto de propósito: no golden dataset todo edital aberto fica abaixo de 0.25.
  const limiarScorer = Number(process.env.FAILFAST_LIMIAR_SCORER ?? '0.6');
  const scorer = avaliarComRegressaoLogistica({
    features: extrairFeatures({ id: candidato.urlCanonica, texto: documento.textoLimpo, hojeIso: config.hojeIso }),
    modelo: obterModeloScorer(),
    limiarDecisao: limiarScorer,
  });
  if (scorer.probEncerramentoPorModelo >= limiarScorer) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase6_evaluation',
        regra: 'R16_SCORER_ENCERRADO',
        motivo: `Scorer treinado: ${scorer.scoreAjustado}% de chance de encerrado/inválido`,
      },
      statusSugerido: 'descartar',
      scoreTotal: 0,
      zonas: { urlEMetadados: 0, cabecalho: 0, corpoEstrutura: 0, territorioEPrazo: 0, penalidades: 0 },
      eixoDetectado: candidato.eixoPortal === 'Pesquisa' ? 'Pesquisa' : 'Cultura',
      abrangencia: 'Brasil',
      secoesEncontradas: [],
      dataLimiteIso: null,
      motivos: ['Scorer treinado indica edital encerrado', ...scorer.motivosPrincipais],
    };
  }

  const abrangencia = classificarAbrangencia({
    titulo: tituloEfetivo,
    orgao: candidato.orgao,
  });

  // 2. Caso especial: PDF escaneado cujo OCR estava indisponível/sem cota
  if (documento.forensePdf?.ocrIndisponivel) {
    return {
      decisao: {
        aprovado: true,
        motivo: 'PDF escaneado encaminhado para revisão humana (OCR indisponível/cota esgotada)',
      },
      statusSugerido: 'duvida',
      scoreTotal: config.tauDuvida,
      zonas: { urlEMetadados: 10, cabecalho: 10, corpoEstrutura: 15, territorioEPrazo: 10, penalidades: 0 },
      eixoDetectado: candidato.eixoPortal === 'Pesquisa' ? 'Pesquisa' : 'Cultura',
      abrangencia,
      secoesEncontradas: [],
      dataLimiteIso: null,
      motivos: ['PDF escaneado aguardando OCR / revisão humana'],
    };
  }

  // 3. Validação Temporal por Janela ±15 tokens (Regra 12)
  const temporal = validarPrazoPorJanelaProximidade({
    texto: documento.textoLimpo,
    hojeIso: config.hojeIso,
    dataLimiteExplicita: candidato.dataLimiteExplicita,
  });

  if (!temporal.decisao.aprovado) {
    return {
      decisao: temporal.decisao,
      statusSugerido: 'descartar',
      scoreTotal: 0,
      zonas: { urlEMetadados: 0, cabecalho: 0, corpoEstrutura: 0, territorioEPrazo: 0, penalidades: 0 },
      eixoDetectado: candidato.eixoPortal === 'Pesquisa' ? 'Pesquisa' : 'Cultura',
      abrangencia,
      secoesEncontradas: [],
      dataLimiteIso: temporal.dataLimiteIso,
      motivos: [temporal.decisao.motivo],
    };
  }

  // 4. Varredura única Aho-Corasick O(n + m + z) (Regra 11)
  const matches = automato.buscar(documento.textoLimpo);
  const secoesSet = new Set<CategoriaDicionarioEdital>();
  const secoesCabecalho = new Set<CategoriaDicionarioEdital>();
  let hitsCultura = 0;
  let hitsTiTec = 0;
  let hitsTiInst = 0;
  let hitsPenalidadeCulturaCabecalho = 0;
  let hitsBlacklistTi = 0;

  for (const m of matches) {
    if (m.categoria.startsWith('SEC_')) {
      secoesSet.add(m.categoria);
      if (m.inicio <= 2500) secoesCabecalho.add(m.categoria);
    } else if (m.categoria === 'EIXO_CULTURA') {
      hitsCultura += 1;
    } else if (m.categoria === 'EIXO_TI_TECNOLOGIA') {
      hitsTiTec += 1;
    } else if (m.categoria === 'EIXO_TI_INSTITUCIONAL') {
      hitsTiInst += 1;
    } else if (m.categoria === 'PENALIDADE_CULTURA_EXCLUIR') {
      if (m.inicio <= 2000) hitsPenalidadeCulturaCabecalho += 1;
    } else if (m.categoria === 'PENALIDADE_TI_BLACKLIST') {
      hitsBlacklistTi += 1;
    }
  }

  const secoesEncontradas = Array.from(secoesSet);
  const temObjeto = secoesSet.has('SEC_OBJETO');
  const temInscricaoOuCronograma =
    secoesSet.has('SEC_INSCRICAO') || secoesSet.has('SEC_CRONOGRAMA');
  const qtdSecoesNormativas = secoesEncontradas.length;

  // Coocorrência estrutural mínima da Regra 11: exige pelo menos 2 seções normativas,
  // sendo obrigatório Objeto ou Inscrição/Cronograma
  if (qtdSecoesNormativas < 2 || (!temObjeto && !temInscricaoOuCronograma)) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase6_evaluation',
        regra: 'R11_SECOES_OBRIGATORIAS_AUSENTES',
        motivo: `Coocorrência estrutural insuficiente (seções encontradas: ${secoesEncontradas.join(', ') || 'nenhuma'})`,
      },
      statusSugerido: 'descartar',
      scoreTotal: 15,
      zonas: { urlEMetadados: 5, cabecalho: 5, corpoEstrutura: 5, territorioEPrazo: 0, penalidades: 0 },
      eixoDetectado: candidato.eixoPortal === 'Pesquisa' ? 'Pesquisa' : 'Cultura',
      abrangencia,
      secoesEncontradas,
      dataLimiteIso: temporal.dataLimiteIso,
      motivos: ['Estrutura normativa de edital ausente (Objeto/Inscrições/Cronograma)'],
    };
  }

  // Determinação do eixo temático
  let eixoDetectado: 'Cultura' | 'Pesquisa';
  if (candidato.eixoPortal === 'Cultura') {
    eixoDetectado = 'Cultura';
  } else if (candidato.eixoPortal === 'Pesquisa') {
    eixoDetectado = 'Pesquisa';
  } else {
    eixoDetectado = hitsTiTec * 2 + hitsTiInst > hitsCultura * 1.5 && hitsTiTec >= 2 ? 'Pesquisa' : 'Cultura';
  }

  // 5. Cálculo do Zone Scoring (Regra 13)
  // Zona 1: URL e Metadados (0..15)
  let urlEMetadados = Math.min(10, Math.round(candidato.scorePreFetch / 10));
  if (documento.formato === 'pdf') urlEMetadados += 5;
  urlEMetadados = Math.min(15, urlEMetadados);

  // Zona 2: Cabeçalho (0..25)
  const cabecalhoTexto = documento.textoLimpo.slice(0, 2500);
  let cabecalho = 0;
  if (secoesCabecalho.has('SEC_IDENTIFICACAO')) {
    cabecalho += 12;
    motivos.push('Identificação normativa no cabeçalho (+12)');
  }
  if (REGEX_NUMERACAO_EDITAL.test(cabecalhoTexto) || REGEX_NUMERACAO_EDITAL.test(tituloEfetivo)) {
    cabecalho += 8;
    motivos.push('Numeração oficial de edital N/AAAA (+8)');
  }
  if (secoesCabecalho.has('SEC_OBJETO') || candidato.orgao.length >= 3) {
    cabecalho += 5;
  }
  cabecalho = Math.min(25, cabecalho);

  // Zona 3: Corpo, Estrutura de Seções e Eixo Temático (0..40)
  let corpoEstrutura = 0;
  if (temObjeto) corpoEstrutura += 10;
  if (temInscricaoOuCronograma) corpoEstrutura += 10;
  if (secoesSet.has('SEC_RECURSOS')) corpoEstrutura += 6;
  if (secoesSet.has('SEC_ELEGIBILIDADE')) corpoEstrutura += 4;
  if (secoesSet.has('SEC_SELECAO')) corpoEstrutura += 4;

  const relevanciaTematica =
    eixoDetectado === 'Cultura'
      ? Math.min(8, hitsCultura * 2)
      : Math.min(8, hitsTiTec * 2 + Math.min(3, hitsTiInst));
  corpoEstrutura = Math.min(40, corpoEstrutura + relevanciaTematica);
  motivos.push(`Seções estruturais (${qtdSecoesNormativas}) + eixo ${eixoDetectado} (+${corpoEstrutura})`);

  // Zona 4: Território e Prazo (0..20)
  let territorioEPrazo = abrangencia === 'Ceará' ? 10 : 8;
  if (temporal.dataLimiteIso) {
    territorioEPrazo += 10;
    motivos.push(`Prazo vigente validado: ${temporal.dataLimiteIso} (+10)`);
  } else if (temporal.fluxoContinuo) {
    territorioEPrazo += 8;
    motivos.push('Fluxo contínuo identificado (+8)');
  } else {
    territorioEPrazo += 3;
  }
  territorioEPrazo = Math.min(20, territorioEPrazo);

  // Penalidades (0..-60)
  let penalidades = 0;
  if (documento.forensePdf?.impressoDeNavegador) {
    penalidades -= 30;
    motivos.push('PDF impresso de navegador com traços de notícia (-30)');
  }
  if (hitsPenalidadeCulturaCabecalho > 0) {
    const p = -Math.min(25, hitsPenalidadeCulturaCabecalho * 12);
    penalidades += p;
    motivos.push(`Marcadores pós-certame/exclusão no cabeçalho (${p})`);
  }
  if (eixoDetectado === 'Pesquisa' && hitsTiTec === 0 && hitsBlacklistTi >= 2) {
    penalidades -= 20;
    motivos.push('Eixo Pesquisa sem vocabulário de tecnologia e com termos fora do escopo (-20)');
  }
  if (eixoDetectado === 'Cultura' && hitsCultura === 0 && candidato.eixoPortal === 'auto' && hitsTiTec === 0) {
    penalidades -= 18;
    motivos.push('Baixa aderência temática aos eixos Cultura e Pesquisa/TI (-18)');
  }

  const scoreBruto =
    urlEMetadados + cabecalho + corpoEstrutura + territorioEPrazo + penalidades;
  const scoreTotal = Math.max(0, Math.min(100, scoreBruto));

  const zonas: ZonasPontuacao = {
    urlEMetadados,
    cabecalho,
    corpoEstrutura,
    territorioEPrazo,
    penalidades,
  };

  if (scoreTotal >= config.tauAprovar) {
    return {
      decisao: { aprovado: true, motivo: `Aprovado no Zone Scoring (${scoreTotal} >= ${config.tauAprovar})` },
      statusSugerido: 'aprovar',
      scoreTotal,
      zonas,
      eixoDetectado,
      abrangencia,
      secoesEncontradas,
      dataLimiteIso: temporal.dataLimiteIso,
      motivos,
    };
  }

  if (scoreTotal >= config.tauDuvida) {
    return {
      decisao: {
        aprovado: true,
        motivo: `Zona cinzenta no Zone Scoring (${scoreTotal} entre ${config.tauDuvida} e ${config.tauAprovar - 1})`,
      },
      statusSugerido: 'duvida',
      scoreTotal,
      zonas,
      eixoDetectado,
      abrangencia,
      secoesEncontradas,
      dataLimiteIso: temporal.dataLimiteIso,
      motivos,
    };
  }

  return {
    decisao: {
      aprovado: false,
      faseCorte: 'fase6_evaluation',
      regra: 'R13_ZONE_SCORE_INSUFICIENTE',
      motivo: `Zone Score abaixo do limiar (${scoreTotal} < ${config.tauDuvida})`,
    },
    statusSugerido: 'descartar',
    scoreTotal,
    zonas,
    eixoDetectado,
    abrangencia,
    secoesEncontradas,
    dataLimiteIso: temporal.dataLimiteIso,
    motivos,
  };
}
