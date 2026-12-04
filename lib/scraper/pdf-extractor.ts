import * as cheerio from 'cheerio';
import axios from 'axios';
import { casarPadroes, doMesmoOrgaoEDominio, padraoDecide, type PadraoAtivo } from './padroes/casar';

export interface ResultadoExtracao {
  url: string | null;
  metodo: 'meta_tags' | 'link_direto' | 'html_parse' | 'ia_sugestao' | 'nao_encontrado';
  confianca: number; // 0-100
  motivo: string;
  /** Só registro (observar): o que a escolha seria com os padrões em observar. Não muda a URL escolhida. */
  observacao?: string;
}

/** Bônus para o candidato que casa um padrão que decide. */
export const BONUS_PADRAO_DECIDE = 3;
/** Penalidade para o candidato que não casa o padrão que decide do mesmo órgão e domínio. */
export const PENALIDADE_FORA_DO_PADRAO = -2;

/** Contexto de padrões para escolher o PDF. Sem ele, a escolha é a de sempre. */
interface ContextoPadroes {
  titulo?: string;
  padroes?: PadraoAtivo[];
  /** Órgão já normalizado (mesma chave dos padrões). */
  orgao?: string;
}

interface EscolhaPdf {
  url: string | null;
  observacao?: string;
}

/**
 * Extrai a URL do PDF de um edital usando múltiplas estratégias
 * Ordem de prioridade: Meta tags → Links diretos → Parse HTML → Cheerio (último recurso)
 */
export async function extrairUrlPDF(
  html: string,
  url: string,
  metadata?: ContextoPadroes & { descricao?: string }
): Promise<ResultadoExtracao> {
  // Estratégia 1: Meta tags
  const urlMetaTags = extrairDasMetaTags(html);
  if (urlMetaTags) {
    return {
      url: urlMetaTags,
      metodo: 'meta_tags',
      confianca: 99,
      motivo: 'URL encontrada em meta tags OG'
    };
  }

  // Estratégia 2: Links diretos com terminação .pdf
  const linkDireto = extrairDosLinksDiretos(html, url, metadata);
  if (linkDireto.url) {
    return {
      url: linkDireto.url,
      metodo: 'link_direto',
      confianca: 95,
      motivo: 'URL de PDF encontrada em link direto',
      observacao: linkDireto.observacao,
    };
  }

  // Estratégia 3: Parse estruturado de botões/links
  const urlHtmlParse = extrairDoHTMLParse(html, url);
  if (urlHtmlParse) {
    return {
      url: urlHtmlParse,
      metodo: 'html_parse',
      confianca: 85,
      motivo: 'URL extraída de botão/link com contexto'
    };
  }

  // Estratégia 4: Busca final com Cheerio (último recurso)
  const urlIA = extrairComIA(html, url, metadata);
  if (urlIA && urlIA.url) {
    return {
      url: urlIA.url,
      metodo: 'ia_sugestao',
      confianca: urlIA.confianca || 70,
      motivo: 'URL encontrada por busca final de links',
      observacao: urlIA.observacao,
    };
  }

  return {
    url: null,
    metodo: 'nao_encontrado',
    confianca: 0,
    motivo: 'Não foi possível extrair URL do PDF'
  };
}

/**
 * Estratégia 1: Procura meta tags (og:attachment, og:document, etc)
 */
function extrairDasMetaTags(html: string): string | null {
  const $ = cheerio.load(html);

  // Procura tags Open Graph
  const metatags = [
    "meta[property='og:attachment']",
    "meta[property='og:document']",
    "meta[property='og:pdf']",
    "meta[property='document']",
    "meta[name='document-url']"
  ];

  for (const selector of metatags) {
    const url = $(selector).attr('content');
    if (url && url.includes('pdf')) {
      return url;
    }
  }

  return null;
}

// Palavras que indicam documento que não é o edital (resultado, notícia, comunicado, recurso...)
const TERMOS_NAO_EDITAL = /\b(resultado|noticias?|comunicado|retifica\w*|recurso|impugna\w*|homologa\w*|convoca\w*|gabarito|classificad\w*|deferid\w*|ata)\b/;
const TERMOS_DE_EDITAL = /\b(edital|chamada|chamamento|selecao|credenciamento)\b/;

function normalizarTexto(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * Pontua um link de PDF pelo quanto ele parece ser o edital do título.
 * Retorna -1 quando o link tem termo de documento que não é edital (resultado, notícia...).
 */
export function pontuarLinkPdf(textoAncora: string, href: string, titulo = ''): number {
  const alvo = normalizarTexto(`${textoAncora} ${href}`);
  if (TERMOS_NAO_EDITAL.test(alvo)) return -1;

  let pontos = TERMOS_DE_EDITAL.test(alvo) ? 2 : 0;
  const palavrasDoTitulo = normalizarTexto(titulo).split(/[^a-z0-9]+/).filter(p => p.length >= 3 || /\d/.test(p));
  for (const palavra of Array.from(new Set(palavrasDoTitulo))) {
    if (alvo.includes(palavra)) pontos += 1;
  }
  return pontos;
}

function resolverAbsoluta(href: string, baseUrl: string): string {
  return new URL(href, baseUrl).href;
}

/**
 * Escolhe o melhor PDF entre os candidatos. Descarta documentos que não são edital;
 * em empate, mantém o primeiro da página.
 */
function escolherMelhorPdf(
  candidatos: { href: string; texto: string }[],
  baseUrl: string,
  ctx: ContextoPadroes = {}
): EscolhaPdf {
  const padroes = ctx.padroes ?? [];
  const url = escolherComDecisores(candidatos, baseUrl, ctx, padroes.filter(padraoDecide));
  if (padroes.length === 0) return { url };

  // Observar: a escolha como se os padrões em observar também decidissem. Só registra a diferença.
  const observados = padroes.filter((p) => p.origem !== 'semente');
  const urlObservada = escolherComDecisores(candidatos, baseUrl, ctx, observados);
  if (urlObservada === url) return { url };

  const alvo = { url: urlObservada ?? '', orgao: ctx.orgao ?? '', dominio: dominioDeUrl(urlObservada ?? '') };
  const padraoCitado = casarPadroes(alvo, observados.filter((p) => p.modo === 'observar'))[0];
  return {
    url,
    observacao: `[observar] padrão #${padraoCitado?.id ?? '?'} escolheria ${urlObservada ?? 'nenhum PDF'} em vez de ${url ?? 'nenhum PDF'} (só registro)`,
  };
}

function dominioDeUrl(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/**
 * Pontuação do texto (título e âncora) mais o ajuste do padrão. Sem padrão do órgão e domínio, o ajuste é zero.
 * Um candidato que casa um padrão que decide ganha bônus; o que não casa, num domínio com padrão, perde pontos.
 */
function ajustePorPadrao(url: string, orgao: string, decisores: PadraoAtivo[]): number {
  const alvo = { url, orgao, dominio: dominioDeUrl(url) };
  if (casarPadroes(alvo, decisores).length > 0) return BONUS_PADRAO_DECIDE;
  if (decisores.some((p) => doMesmoOrgaoEDominio(p, alvo))) return PENALIDADE_FORA_DO_PADRAO;
  return 0;
}

function escolherComDecisores(
  candidatos: { href: string; texto: string }[],
  baseUrl: string,
  ctx: ContextoPadroes,
  decisores: PadraoAtivo[]
): string | null {
  let melhor: { url: string; pontos: number } | null = null;
  for (const candidato of candidatos) {
    if (!candidato.href) continue;
    const pontosTexto = pontuarLinkPdf(candidato.texto, candidato.href, ctx.titulo);
    if (pontosTexto < 0) continue;
    const absoluta = resolverAbsoluta(candidato.href, baseUrl);
    const pontos = pontosTexto + ajustePorPadrao(absoluta, ctx.orgao ?? '', decisores);
    if (!melhor || pontos > melhor.pontos) {
      melhor = { url: absoluta, pontos };
    }
  }
  return melhor ? melhor.url : null;
}

/**
 * Estratégia 2: Procura links com terminação .pdf e escolhe o que mais parece o edital
 */
function extrairDosLinksDiretos(html: string, baseUrl: string, ctx: ContextoPadroes = {}): EscolhaPdf {
  const $ = cheerio.load(html);
  const candidatos = $('a[href*=".pdf"]').toArray().map(el => ({
    href: $(el).attr('href') || '',
    texto: $(el).text(),
  }));
  return escolherMelhorPdf(candidatos, baseUrl, ctx);
}

/**
 * Estratégia 3: Parse estruturado - procura por botões/links com contexto
 */
function extrairDoHTMLParse(html: string, baseUrl: string): string | null {
  const $ = cheerio.load(html);

  // Procura por elementos com textos comuns de download
  const textosDownload = ['download', 'baixar', 'pdf', 'documento', 'edital', 'arquivo', 'anexo'];

  for (const texto of textosDownload) {
    const elementos = $(`a:contains("${texto}"), button:contains("${texto}")`).toArray();

    for (const elemento of elementos) {
      const $el = $(elemento);
      const href = $el.attr('href') || $el.attr('data-url') || $el.attr('data-href');

      if (href && (href.includes('pdf') || href.includes('download')) && pontuarLinkPdf($el.text(), href) >= 0) {
        // Converter URL relativa em absoluta
        if (href.startsWith('/')) {
          const dominio = new URL(baseUrl).origin;
          return dominio + href;
        } else if (!href.startsWith('http')) {
          return new URL(href, baseUrl).href;
        }
        return href;
      }
    }
  }

  // Procura por elementos com data attributes
  const dataElements = $('[data-pdf], [data-document], [data-download-url]').toArray();
  for (const el of dataElements) {
    const $el = $(el);
    const url = $el.attr('data-pdf') || $el.attr('data-document') || $el.attr('data-download-url');
    if (url) {
      if (url.startsWith('/')) {
        const dominio = new URL(baseUrl).origin;
        return dominio + url;
      } else if (!url.startsWith('http')) {
        return new URL(url, baseUrl).href;
      }
      return url;
    }
  }

  return null;
}

/**
 * Estratégia 4: Busca final por links de PDF usando Cheerio
 * Último recurso quando outras estratégias falham
 */
function extrairComIA(
  html: string,
  url: string,
  metadata?: ContextoPadroes
): { url: string | null; confianca?: number; observacao?: string } | null {
  const $ = cheerio.load(html);

  // Passo 1: Buscar <a> onde href termina em .pdf, escolhendo o que mais parece o edital
  const links = $('a').toArray().map(el => ({ href: $(el).attr('href') || '', texto: $(el).text() }));
  const pdfs = links.filter(l => l.href.toLowerCase().endsWith('.pdf'));
  const escolhidoPdf = escolherMelhorPdf(pdfs, url, metadata);
  if (escolhidoPdf.url) {
    return { url: escolhidoPdf.url, confianca: 80, observacao: escolhidoPdf.observacao };
  }

  // Passo 2 (fallback): Buscar <a> cujo texto contém palavras-chave
  const palavrasChave = ['baixar', 'edital', 'anexo', 'documento'];
  const comPalavraChave = links.filter(l => palavrasChave.some(p => l.texto.toLowerCase().includes(p)));
  const escolhidoPorTexto = escolherMelhorPdf(comPalavraChave, url, metadata);
  if (escolhidoPorTexto.url) {
    return { url: escolhidoPorTexto.url, confianca: 60, observacao: escolhidoPorTexto.observacao };
  }

  return null;
}

/**
 * Resolve URL relativa/absoluta para URL completa
 */
function resolverHref(href: string, baseUrl: string): string {
  if (href.startsWith('/')) {
    return new URL(href, baseUrl).origin + href;
  }
  if (!href.startsWith('http')) {
    return new URL(href, baseUrl).href;
  }
  return href;
}

/**
 * Valida se uma URL é acessível e aponta para um PDF válido
 */
export async function validarURLPDF(url: string, timeout = 5000): Promise<boolean> {
  try {
    const response = await axios.head(url, {
      timeout,
      maxRedirects: 5,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; EditialBot/1.0)'
      }
    });

    // Verificar se é PDF
    const contentType = String(response.headers['content-type'] || '');
    return response.status === 200 && (contentType.includes('pdf') || contentType.includes('application/octet-stream'));
  } catch (erro) {
    console.warn(`⚠️ URL inválida ou inacessível: ${url}`);
    return false;
  }
}

/**
 * Resolve URLs que podem ter sido redirecionadas ou encurtadas
 */
export async function resolverURLPDF(url: string): Promise<string | null> {
  try {
    const response = await axios.get(url, {
      timeout: 5000,
      maxRedirects: 10,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; EditialBot/1.0)'
      },
      validateStatus: () => true // Aceitar todos os status codes
    });

    // Retornar a URL final após redirecionamentos
    return response.request.res.responseUrl || response.config.url || url;
  } catch (erro) {
    console.warn(`⚠️ Erro ao resolver URL: ${url}`);
    return url;
  }
}
