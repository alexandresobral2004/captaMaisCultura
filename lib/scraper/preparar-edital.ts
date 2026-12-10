import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import type { Edital } from '../db/editais-store';
import { classificarTipoItem, type TipoItem } from './tipo-item';
import { pipelineLogger, type DetalhesTipoItem } from './pipeline-logger';
import { registrarItemBaixado, editalComMesmoArquivo } from './itens-baixados';
import { calcularPontuacaoEdital } from '../ai/scoring';
import { analisarBlacklist } from '../filtros-ti';
import { baixarELerPDFEdital } from './pdf-downloader';
import { buscarSinaisDeEdital, validarDocumentoEdital } from './validacao-documento';
import { registrarDecisao } from './funil';
import { carregarPadroesAtivos } from './padroes/carregar';
import { casarPadroes, doMesmoOrgaoEDominio, padraoDecide, type PadraoAtivo } from './padroes/casar';
import { avaliarCabecalho, JANELA_CABECALHO } from './padroes/documento';
import { normalizarOrgao } from './padroes/orgao';
import { camadaDocumento } from '../triagem/pontuacao';
import { SCORE_ALTO, SCORE_MEDIO } from '../triagem/limiares';
import { obterArmazenamento } from '../storage/armazenamento';
import { validarSeEhEditalComJev } from '../filtros-ti/validador-edital-jev';

type ResultadoExtracao = Awaited<ReturnType<typeof baixarELerPDFEdital>>;

export interface EditalPreparado {
  /** Campos a mesclar no edital antes de salvar (fonte, PDF, score, motivos, status). */
  campos: Partial<Edital>;
  /** Texto extraído do PDF/HTML; vazio quando não há conteúdo. */
  texto: string;
  /** Há conteúdo suficiente para seguir para a análise por IA. */
  pdfEncontrado: boolean;
  scoreFinal: number;
}

function slugify(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .toLowerCase();
}

function dominioDe(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/**
 * Classifica o item baixado e registra um evento na fase `download` (sem linha no console: o JobRunner duplicaria).
 * Só registra: não descarta nada. Devolve o tipo classificado, ou null se a classificação falhar (o erro é engolido).
 */
async function registrarTipoItem(edital: Edital, resultado: ResultadoExtracao): Promise<TipoItem | null> {
  try {
    const texto = resultado.texto || '';
    const classificacao = classificarTipoItem({
      fonte: resultado.fonte,
      assinaturaPdf: resultado.assinaturaPdf,
      contentType: resultado.contentType,
      titulo: edital.titulo,
      texto,
    });
    const urlDocumento = resultado.pdfUrlEncontrada ?? null;
    const urlOrigem = edital.link;
    const url = urlDocumento ?? urlOrigem;
    const dominio = dominioDe(url);

    let hashSha256: string | null = null;
    if (classificacao.formato === 'pdf' && fs.existsSync(resultado.caminhoArquivo)) {
      hashSha256 = createHash('sha256').update(fs.readFileSync(resultado.caminhoArquivo)).digest('hex');
    } else if (texto) {
      hashSha256 = createHash('sha256').update(texto, 'utf8').digest('hex');
    }

    const detalhes: DetalhesTipoItem = {
      editalId: edital.id,
      portal: edital.orgao,
      titulo: edital.titulo,
      urlOrigem,
      urlDocumento,
      dominio,
      fonte: resultado.fonte,
      formato: classificacao.formato,
      formatoSuspeito: classificacao.formatoSuspeito,
      tipoItem: classificacao.tipoItem,
      tipoConfianca: classificacao.tipoConfianca,
      tipoMotivo: classificacao.tipoMotivo,
      tamanhoBytes: resultado.tamanhoBytes || Buffer.byteLength(texto, 'utf8'),
      hashSha256,
    };
    pipelineLogger.logTipoItem(detalhes);
    const palavrasChave = Array.from(new Set(buscarSinaisDeEdital(texto).termos.map((t) => t.palavra)));
    const cabecalho = texto.slice(0, JANELA_CABECALHO) || null;
    await registrarItemBaixado(detalhes, pipelineLogger.jobAtualId(), { cabecalho, palavrasChave });
    return classificacao.tipoItem;
  } catch (erro) {
    console.warn('[TIPO] Falha ao classificar o item:', erro instanceof Error ? erro.name : 'desconhecido');
    return null;
  }
}

/**
 * Copia o PDF da pasta temporária para o armazenamento (chave `downloads/<nome>`) e apaga a temporária.
 * Devolve a chave gravada, ou '' se não há PDF. Se o upload falhar, a exceção sobe: o edital
 * não pode ficar marcado como analisado sem o PDF guardado.
 */
async function persistirPdf(
  resultado: ResultadoExtracao,
  pdfEncontrado: boolean,
  edital: Edital,
  score: number
): Promise<string> {
  if (!pdfEncontrado || !resultado.caminhoArquivo || !fs.existsSync(resultado.caminhoArquivo)) return '';

  const prefixo = new Date().toISOString().slice(0, 10);
  const nomeArquivo = `${prefixo}-${slugify(edital.orgao || 'orgao')}-${score}.pdf`;
  const chave = `downloads/${nomeArquivo}`;

  const conteudo = fs.readFileSync(resultado.caminhoArquivo);
  await obterArmazenamento().salvar(chave, conteudo);

  try { fs.unlinkSync(resultado.caminhoArquivo); } catch { /* temporário */ }
  return chave;
}

/**
 * Reconhecimento: se a URL casa um padrão ativo (semente ou gerado) do mesmo órgão e domínio, registra no funil.
 * Só registra: a decisão do edital é a mesma com ou sem padrão. Nunca lança.
 */
async function registrarReconhecimento(edital: Edital, padroes: PadraoAtivo[]): Promise<void> {
  try {
    const dominio = dominioDe(edital.link);
    if (!edital.link || !dominio) return;
    const alvo = { url: edital.link, orgao: normalizarOrgao(edital.orgao), dominio };
    const achados = casarPadroes(alvo, padroes);
    if (achados.length === 0) {
      // Observar (ponto 2): link direto fora do padrão que decide. Em aplicar, não seria baixado.
      // Gerado ou manual em qualquer modo: a semente nunca decide, então não entra aqui
      const decisor = padroes.find((p) => p.origem !== 'semente' && doMesmoOrgaoEDominio(p, alvo));
      const linkDireto = !edital.pdfUrl && edital.link.toLowerCase().endsWith('.pdf');
      if (decisor && linkDireto) {
        registrarDecisao({
          editalId: edital.id,
          titulo: edital.titulo,
          etapa: 'reconhecimento',
          resultado: 'passou',
          motivo: `[observar] link fora do padrão #${decisor.id}; não seria baixado em aplicar (só registro)`,
        });
      }
      return;
    }
    const origem = achados.some((p) => p.origem === 'semente') ? 'semente' : 'padrão';
    registrarDecisao({
      editalId: edital.id,
      titulo: edital.titulo,
      etapa: 'reconhecimento',
      resultado: 'passou',
      motivo: `casou ${origem} #${achados[0].id} (só registro; a decisão não muda)`,
    });
  } catch (erro) {
    console.warn('[preparar-edital] reconhecimento ignorado:', erro);
  }
}

/**
 * Fase 2 (aplicar): link direto fora de todo padrão que decide não é baixado; vai para revisão humana (`duvida`).
 * Só vale para padrão gerado ou manual em `aplicar`. Devolve null quando não se aplica. Nunca lança.
 */
async function revisaoPorPadrao(edital: Edital, padroes: PadraoAtivo[]): Promise<EditalPreparado | null> {
  try {
    const dominio = dominioDe(edital.link);
    if (!edital.link || !dominio || edital.pdfUrl) return null;
    if (!edital.link.toLowerCase().endsWith('.pdf')) return null;
    const alvo = { url: edital.link, orgao: normalizarOrgao(edital.orgao), dominio };
    const decisores = padroes.filter((p) => padraoDecide(p) && doMesmoOrgaoEDominio(p, alvo));
    if (decisores.length === 0 || casarPadroes(alvo, decisores).length > 0) return null;
    const motivo = `[PADRÃO] link fora do padrão #${decisores[0].id}; não baixado, para revisão humana`;
    registrarDecisao({ editalId: edital.id, titulo: edital.titulo, etapa: 'padrao', resultado: 'duvida', motivo });
    return {
      pdfEncontrado: false,
      scoreFinal: 0,
      texto: '',
      campos: { fonteConteudo: 'sem_pdf', statusAnalise: 'duvida', erroAnalise: motivo, motivosPontuacao: [motivo] },
    };
  } catch (erro) {
    console.warn('[preparar-edital] revisão por padrão ignorada:', erro);
    return null;
  }
}

/**
 * Observar (ponto 3): avalia o cabeçalho contra os padrões em observar e só registra o que mudaria em aplicar.
 * Não muda a decisão nem chama o Jev de forma diferente. Nunca lança.
 */
function registrarObservarDocumento(edital: Edital, padroes: PadraoAtivo[], texto: string): void {
  try {
    const alvo = { url: edital.link, orgao: normalizarOrgao(edital.orgao), dominio: dominioDe(edital.link) ?? '' };
    const decisao = avaliarCabecalho(padroes.filter((p) => doMesmoOrgaoEDominio(p, alvo)), texto, 'observar');
    if (decisao.proibida) {
      const { padrao, palavra } = decisao.proibida;
      registrarDecisao({
        editalId: edital.id,
        titulo: edital.titulo,
        etapa: 'reconhecimento',
        resultado: 'passou',
        motivo: `[observar] palavra proibida "${palavra}" no cabeçalho (padrão #${padrao.id}); seria descartado em aplicar (só registro)`,
      });
    }
    if (decisao.confirma) {
      registrarDecisao({
        editalId: edital.id,
        titulo: edital.titulo,
        etapa: 'reconhecimento',
        resultado: 'passou',
        motivo: `[observar] padrão #${decisao.confirma.id} confirmaria o documento e dispensaria o Jev (só registro)`,
      });
    }
  } catch (erro) {
    console.warn('[preparar-edital] observação do documento ignorada:', erro);
  }
}

/**
 * Passo único do scan para um edital já triado: baixa o PDF (S3 > link > HTML),
 * pontua respeitando o eixo e organiza o arquivo. Não salva nem chama a IA;
 * quem chama decide (rota de busca salva como pendente, job semanal segue para a IA).
 */
export async function prepararEdital(edital: Edital): Promise<EditalPreparado> {
  // Carrega uma vez por edital: o reconhecimento e a revisão usam a mesma lista
  const padroes = await carregarPadroesAtivos();
  await registrarReconhecimento(edital, padroes);
  const revisao = await revisaoPorPadrao(edital, padroes);
  if (revisao) return revisao;
  const resultado = await baixarELerPDFEdital(
    edital.id,
    {
      pdfUrlS3: edital.pdfUrl,
      linkExterno: edital.link,
      descricaoHtml: edital.descricao,
      padroes,
      orgaoNormalizado: normalizarOrgao(edital.orgao),
    },
    edital.orgao,
    edital.titulo,
    edital.dataLimite
  );
  // Mesmo arquivo já baixado para outro edital: o portal repete um PDF genérico (anexo, página institucional).
  // Checado antes de registrar o item, para o duplicado não aparecer na lista de itens baixados.
  if (resultado.caminhoArquivo && fs.existsSync(resultado.caminhoArquivo)) {
    const hashArquivo = createHash('sha256').update(fs.readFileSync(resultado.caminhoArquivo)).digest('hex');
    const outroEdital = await editalComMesmoArquivo(hashArquivo, edital.id);
    if (outroEdital) {
      const motivo = `[DUPLICADO] mesmo arquivo já baixado para o edital ${outroEdital}`;
      registrarDecisao({ editalId: edital.id, titulo: edital.titulo, etapa: 'documento', resultado: 'descartado', motivo });
      try { fs.unlinkSync(resultado.caminhoArquivo); } catch { /* arquivo temporário */ }
      return {
        pdfEncontrado: false,
        scoreFinal: 0,
        texto: '',
        campos: {
          fonteConteudo: resultado.fonte,
          statusAnalise: 'descartado',
          erroAnalise: `Não parece um edital: ${motivo}.`,
          motivosPontuacao: [motivo],
        },
      };
    }
  }

  // Só registrado nesta rodada: nenhuma decisão usa o tipo ainda
  const tipoItem = await registrarTipoItem(edital, resultado);

  const pdfEncontrado = resultado.fonte !== 'sem_pdf' && !!resultado.texto;
  let documentoConfirmado = false;
  let emDuvida: string | null = null;
  // A dúvida da triagem (eixo ou relevância) não some só porque o documento é mesmo um edital
  const duvidaDaTriagem = edital.statusAnalise === 'duvida';

  // Antes de pontuar, confere se o texto baixado é de um edital (palavras-chave + decisão do Jev)
  if (pdfEncontrado) {
    // Fase 3 (aplicar): palavra proibida no cabeçalho descarta; padrão que confirma dispensa o Jev
    const alvoDoc = { url: edital.link, orgao: normalizarOrgao(edital.orgao), dominio: dominioDe(edital.link) ?? '' };
    const decisaoPadrao = avaliarCabecalho(padroes.filter((p) => doMesmoOrgaoEDominio(p, alvoDoc)), resultado.texto);
    if (decisaoPadrao.proibida) {
      const { padrao, palavra } = decisaoPadrao.proibida;
      const motivo = `[PADRÃO] palavra proibida "${palavra}" no cabeçalho (padrão #${padrao.id})`;
      registrarDecisao({ editalId: edital.id, titulo: edital.titulo, etapa: 'padrao', resultado: 'descartado', motivo });
      try { if (fs.existsSync(resultado.caminhoArquivo)) fs.unlinkSync(resultado.caminhoArquivo); } catch { /* arquivo temporário */ }
      return {
        pdfEncontrado: false,
        scoreFinal: 0,
        texto: '',
        campos: {
          fonteConteudo: resultado.fonte,
          statusAnalise: 'descartado',
          erroAnalise: `Não parece um edital: ${motivo}.`,
          motivosPontuacao: [motivo],
        },
      };
    }
    const validacao = await validarDocumentoEdital(
      { titulo: edital.titulo, orgao: edital.orgao, texto: resultado.texto, editalId: edital.id },
      undefined,
      { padraoConfirma: decisaoPadrao.confirma ? { id: decisaoPadrao.confirma.id } : undefined },
    );
    const c4 = camadaDocumento(validacao.grupos);
    registrarDecisao({
      editalId: edital.id,
      titulo: edital.titulo,
      etapa: 'documento',
      resultado: validacao.decisao === 'valido' ? 'passou' : validacao.decisao,
      motivo: `${validacao.motivo} [C4 documento ${c4.pontos > 0 ? '+' : ''}${c4.pontos}: ${c4.achados.join('; ') || 'nada'}]`,
      probabilidade: validacao.probabilidade,
    });
    if (validacao.decisao === 'descartado') {
      try { if (fs.existsSync(resultado.caminhoArquivo)) fs.unlinkSync(resultado.caminhoArquivo); } catch { /* arquivo temporário */ }
      return {
        pdfEncontrado: false,
        scoreFinal: 0,
        texto: '',
        campos: {
          fonteConteudo: resultado.fonte,
          statusAnalise: 'descartado',
          erroAnalise: `Não parece um edital: ${validacao.motivo}.`,
          motivosPontuacao: [`[VALIDAÇÃO] ${validacao.motivo}. Palavras encontradas: ${validacao.termos.join(', ') || 'nenhuma'}`],
        },
      };
    }
    registrarObservarDocumento(edital, padroes, resultado.texto);
    documentoConfirmado = validacao.decisao === 'valido';
    if (validacao.decisao === 'duvida') emDuvida = `${validacao.motivo}. Palavras encontradas: ${validacao.termos.join(', ')}`;
  }
  const pdfReal =
    ['pdf_s3', 'pdf_link'].includes(resultado.fonte) ||
    (resultado.fonte === 'html_link' && !!resultado.pdfUrlEncontrada);
  const eixo = edital.categoriaArea === 'Cultura' || edital.categoriaArea === 'Pesquisa' ? edital.categoriaArea : undefined;

  const pontuacao = await calcularPontuacaoEdital({
    titulo: edital.titulo,
    descricao: edital.descricao,
    url: edital.link,
    orgao: edital.orgao,
    portalOrigem: edital.orgao,
    fonteConteudo: resultado.fonte,
    pdfEncontrado,
    pdfReal,
    documentoConfirmado,
    textoExtraido: resultado.texto,
    pdfUrlEncontrada: resultado.pdfUrlEncontrada,
    eixo,
  });

  // A blacklist de TI só vale para o eixo Pesquisa; em Cultura ela seria um falso positivo.
  const blacklist = eixo === 'Cultura' ? null : analisarBlacklist(edital.titulo, edital.descricao);
  const penalidade = blacklist?.scoreNegativo ?? 0; // informativo: não reduz a nota
  const scoreFinal = pontuacao.scoreFinal;
  const nivel = scoreFinal >= SCORE_ALTO ? 'alto' : scoreFinal >= SCORE_MEDIO ? 'medio' : 'baixo';

  const motivos = [...(pontuacao.motivos || [])];
  if (emDuvida) motivos.unshift(`[VALIDAÇÃO] ${emDuvida}`);
  if (duvidaDaTriagem) motivos.unshift(...(edital.motivosPontuacao ?? []));
  if (blacklist && penalidade > 0) motivos.push(...blacklist.motivos.map(m => `${m} (informativo)`));
  if (blacklist && pontuacao.whitelist.válido && (blacklist.recomendacao === 'revisar' || blacklist.recomendacao === 'bloquear')) {
    motivos.push(
      `[CONFLITO] Whitelist casou termos de TI, mas a blacklist apontou termos suspeitos (${blacklist.recomendacao}). Encaminhado para revisão humana.`
    );
  }

  // Persiste o PDF antes de devolver: a chave gravada vai para pdfSalvoEm
  const chavePdf = await persistirPdf(resultado, pdfEncontrado, edital, scoreFinal);

  // Valida se é realmente um edital com Jev (detecta não-editais que escaparam dos filtros)
  const validacaoJev = await validarSeEhEditalComJev(edital, resultado.texto || '');

  const campos: Partial<Edital> = {
    fonteConteudo: resultado.fonte,
    pdfSalvoEm: chavePdf || undefined,
    scorePontuacao: scoreFinal,
    nivelPontuacao: nivel,
    motivosPontuacao: motivos,
    modoAnaliseIA: 'completo',
    statusAnalise: emDuvida || duvidaDaTriagem ? 'duvida' : pdfEncontrado ? 'pendente' : 'sem_pdf',
  };

  // Se Jev marca como não-edital, adiciona validação automática
  if (!validacaoJev.ehEdital) {
    campos.validacaoEdital = 'invalido';
    campos.validacaoEditalMotivo = `[AUTOMÁTICO] ${validacaoJev.motivo}`;
  }

  return {
    // Em dúvida, o texto fica guardado mas a análise automática espera a revisão de uma pessoa
    pdfEncontrado: pdfEncontrado && !emDuvida && !duvidaDaTriagem,
    scoreFinal,
    texto: resultado.texto || '',
    campos,
  };
}
