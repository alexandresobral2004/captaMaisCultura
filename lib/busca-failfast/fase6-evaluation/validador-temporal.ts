import type { DecisaoCurtoCircuito } from '../tipos';

/**
 * Fase 6 - Regra 12: Validação Temporal por Janela de Proximidade (±15 tokens).
 * Localiza âncoras de inscrição/submissão/prazo, extrai datas apenas dentro da janela
 * posicional [idx - 15, idx + 15] ao redor das âncoras e descarta editais cujo prazo
 * máximo identificado já tenha expirado (t_prazo < hojeIso).
 */

const MESES_PT: Readonly<Record<string, string>> = {
  janeiro: '01',
  fevereiro: '02',
  marco: '03',
  abril: '04',
  maio: '05',
  junho: '06',
  julho: '07',
  agosto: '08',
  setembro: '09',
  outubro: '10',
  novembro: '11',
  dezembro: '12',
};

const ANCORAS_PRAZO = new Set([
  'inscricao',
  'inscricoes',
  'submissao',
  'submissoes',
  'encerramento',
  'prazo',
  'prazos',
  'limite',
  'prorrogado',
  'prorrogada',
  'prorrogacao',
  'recebimento',
  'propostas',
  'candidaturas',
  'cronograma',
  'ate',
]);

const ANCORAS_REFERENCIA_PASSADA = new Set([
  'lei',
  'decreto',
  'portaria',
  'resolucao',
  'instrucao',
  'constituicao',
  'nascidos',
  'nascimento',
  'fundada',
  'criada',
]);

interface TokenPosicional {
  bruto: string;
  norm: string;
  inicio: number;
  fim: number;
}

function normalizarSemAcento(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function dataValidaIso(ano: number, mes: number, dia: number): string | null {
  if (ano < 2015 || ano > 2040) return null;
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null;
  const dt = new Date(Date.UTC(ano, mes - 1, dia));
  if (
    dt.getUTCFullYear() !== ano ||
    dt.getUTCMonth() !== mes - 1 ||
    dt.getUTCDate() !== dia
  ) {
    return null;
  }
  return `${String(ano).padStart(4, '0')}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}

export function normalizarDataParaIso(entrada: string | undefined | null): string | null {
  if (!entrada) return null;
  const limpo = entrada.trim();
  if (!limpo) return null;

  // Formato ISO YYYY-MM-DD (ou timestamp ISO)
  const mIso = limpo.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (mIso) {
    return dataValidaIso(Number(mIso[1]), Number(mIso[2]), Number(mIso[3]));
  }

  // Formato BR DD/MM/YYYY ou DD.MM.YYYY ou DD-MM-YYYY
  const mBr = limpo.match(/\b(\d{1,2})[/. -](\d{1,2})[/. -](20\d{2})\b/);
  if (mBr) {
    return dataValidaIso(Number(mBr[3]), Number(mBr[2]), Number(mBr[1]));
  }

  // Formato extenso PT-BR: "15 de outubro de 2027" ou "1º de março de 2027"
  const norm = normalizarSemAcento(limpo);
  const mExt = norm.match(
    /\b(\d{1,2})(?:o|º|°)?\s+de\s+(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\s+de\s+(20\d{2})\b/,
  );
  if (mExt) {
    const mesStr = MESES_PT[mExt[2]];
    if (mesStr) {
      return dataValidaIso(Number(mExt[3]), Number(mesStr), Number(mExt[1]));
    }
  }

  return null;
}

function tokenizarComPosicao(texto: string): TokenPosicional[] {
  const tokens: TokenPosicional[] = [];
  const rx = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(texto)) !== null) {
    const bruto = m[0];
    const norm = normalizarSemAcento(bruto).replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
    tokens.push({
      bruto,
      norm,
      inicio: m.index,
      fim: m.index + bruto.length,
    });
  }
  return tokens;
}

function extrairDatasDeTrecho(trecho: string): string[] {
  const datas: string[] = [];

  const rxNumerica = /\b(\d{1,2})[/.](\d{1,2})[/.](20\d{2})\b|\b(20\d{2})-(\d{2})-(\d{2})\b/g;
  let m: RegExpExecArray | null;
  while ((m = rxNumerica.exec(trecho)) !== null) {
    const iso = m[1]
      ? dataValidaIso(Number(m[3]), Number(m[2]), Number(m[1]))
      : dataValidaIso(Number(m[4]), Number(m[5]), Number(m[6]));
    if (iso) datas.push(iso);
  }

  const norm = normalizarSemAcento(trecho);
  const rxExtenso =
    /\b(\d{1,2})(?:o|º|°)?\s+de\s+(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\s+de\s+(20\d{2})\b/g;
  while ((m = rxExtenso.exec(norm)) !== null) {
    const mes = MESES_PT[m[2]];
    if (mes) {
      const iso = dataValidaIso(Number(m[3]), Number(mes), Number(m[1]));
      if (iso) datas.push(iso);
    }
  }

  return datas;
}

export interface ResultadoValidacaoTemporal {
  decisao: DecisaoCurtoCircuito;
  dataLimiteIso: string | null;
  datasEncontradasNaJanela: string[];
  fluxoContinuo: boolean;
}

export function validarPrazoPorJanelaProximidade(params: {
  texto: string;
  hojeIso: string;
  dataLimiteExplicita?: string;
  janelaTokens?: number;
}): ResultadoValidacaoTemporal {
  const janela = params.janelaTokens ?? 15;
  const textoNormCurto = normalizarSemAcento(params.texto.slice(0, 12000));
  const fluxoContinuo =
    /\b(fluxo continuo|inscricoes permanentes|credenciamento permanente|prazo indeterminado)\b/.test(
      textoNormCurto,
    );

  // 1. Se veio data explícita estruturada (ex: API Prosas / Capta), valida diretamente
  const explicitaIso = normalizarDataParaIso(params.dataLimiteExplicita);
  if (explicitaIso) {
    if (explicitaIso < params.hojeIso && !fluxoContinuo) {
      return {
        decisao: {
          aprovado: false,
          faseCorte: 'fase6_evaluation',
          regra: 'R12_PRAZO_EXPLICITO_EXPIRADO',
          motivo: `Prazo explícito expirado (${explicitaIso} < ${params.hojeIso})`,
        },
        dataLimiteIso: explicitaIso,
        datasEncontradasNaJanela: [explicitaIso],
        fluxoContinuo,
      };
    }
    return {
      decisao: { aprovado: true, motivo: `Prazo explícito vigente (${explicitaIso})` },
      dataLimiteIso: explicitaIso,
      datasEncontradasNaJanela: [explicitaIso],
      fluxoContinuo,
    };
  }

  // 2. Extração posicional na janela ±15 tokens ao redor de âncoras de prazo
  const tokens = tokenizarComPosicao(params.texto);
  const datasCandidatas = new Set<string>();

  for (let i = 0; i < tokens.length; i++) {
    if (!ANCORAS_PRAZO.has(tokens[i].norm)) continue;

    // Ignora preposição "até" isolada se não houver palavra de prazo/inscrição na vizinhança ±6
    if (tokens[i].norm === 'ate') {
      let temContextoPrazo = false;
      for (let k = Math.max(0, i - 6); k <= Math.min(tokens.length - 1, i + 6); k++) {
        if (k !== i && ANCORAS_PRAZO.has(tokens[k].norm) && tokens[k].norm !== 'ate') {
          temContextoPrazo = true;
          break;
        }
      }
      if (!temContextoPrazo) continue;
    }

    // Verifica se a âncora imediata anterior é referência legislativa ("Lei nº ... de DD/MM/AAAA")
    let contextoLei = false;
    for (let k = Math.max(0, i - 4); k <= Math.min(tokens.length - 1, i + 2); k++) {
      if (ANCORAS_REFERENCIA_PASSADA.has(tokens[k].norm)) {
        contextoLei = true;
        break;
      }
    }
    if (contextoLei && tokens[i].norm === 'ate') continue;

    const iniToken = tokens[Math.max(0, i - janela)];
    const fimToken = tokens[Math.min(tokens.length - 1, i + janela)];
    const trecho = params.texto.slice(iniToken.inicio, fimToken.fim);

    for (const dt of extrairDatasDeTrecho(trecho)) {
      datasCandidatas.add(dt);
    }
  }

  const ordenadas = Array.from(datasCandidatas).sort();
  if (ordenadas.length === 0) {
    return {
      decisao: {
        aprovado: true,
        motivo: fluxoContinuo
          ? 'Edital em fluxo contínuo'
          : 'Nenhuma data de encerramento identificada na janela ±15 tokens',
      },
      dataLimiteIso: null,
      datasEncontradasNaJanela: [],
      fluxoContinuo,
    };
  }

  // Considera o maior prazo associado às janelas de inscrição/cronograma/prorrogação
  const maiorPrazo = ordenadas[ordenadas.length - 1];
  if (maiorPrazo < params.hojeIso && !fluxoContinuo) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase6_evaluation',
        regra: 'R12_PRAZO_JANELA_EXPIRADO',
        motivo: `Prazo de inscrição expirado na janela ±15 tokens (${maiorPrazo} < ${params.hojeIso})`,
      },
      dataLimiteIso: maiorPrazo,
      datasEncontradasNaJanela: ordenadas,
      fluxoContinuo,
    };
  }

  return {
    decisao: { aprovado: true, motivo: `Prazo vigente identificado (${maiorPrazo})` },
    dataLimiteIso: maiorPrazo,
    datasEncontradasNaJanela: ordenadas,
    fluxoContinuo,
  };
}
