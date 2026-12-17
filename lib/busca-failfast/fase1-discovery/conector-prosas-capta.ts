import axios, { type AxiosInstance } from 'axios';
import * as cheerio from 'cheerio';
import { prazoVarreduraEsgotado } from '../../ai/orcamento-ia';
import { restritoAOutraRegiao } from '../../triagem/regiao';
import { gerarIdEditalDeterministico, normalizarUrlCanonica } from '../fase2-frontier/normalizador-url';
import { normalizarDataParaIso } from '../fase6-evaluation/validador-temporal';
import type { CandidatoDescoberto } from '../tipos';
import { passaPreFiltroBooleanoLocal } from './motor-booleano';
import { obterSessaoProsas } from '../../scraper/prosas-sessao';

/**
 * Conectores Fase 1 para Prosas (API V2 estruturada OAuth2) e Capta/ISPN,
 * sem acionar Jev ou OpenAI durante a descoberta (100% Fail-Fast).
 */

const CODIGOS_REDE_TRANSITORIOS = /ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ECONNABORTED/;

/**
 * Token OAuth2 (client credentials). Repete em falhas de rede transitórias
 * (DNS, reset, timeout) — o motor Padrão já tratava esse caso como "retry".
 */
async function obterTokenProsas(client: Pick<AxiosInstance, 'post'>): Promise<string> {
  const TENTATIVAS = 3;
  let ultimoErro: unknown;
  for (let tentativa = 1; tentativa <= TENTATIVAS; tentativa++) {
    try {
      const tokenRes = await client.post(
        'https://prosas.com.br/auth/oauth2/token',
        {
          grant_type: 'client_credentials',
          client_id: 'lsf6jeu7-Wk04P2iSYMdcMhPZUNZqabK8CG6mAfRQ6M',
          scope: 'public',
        },
        { timeout: 12000 },
      );
      const token = tokenRes.data?.access_token;
      if (!token) throw new Error('Token OAuth2 ausente na resposta do Prosas');
      return token;
    } catch (erro: any) {
      ultimoErro = erro;
      const transitorio = !erro?.response && CODIGOS_REDE_TRANSITORIOS.test(`${erro?.code ?? ''} ${erro?.message ?? ''}`);
      if (!transitorio || tentativa === TENTATIVAS) break;
      await new Promise((resolve) => setTimeout(resolve, 1000 * tentativa));
    }
  }
  throw ultimoErro instanceof Error ? ultimoErro : new Error('Falha ao obter token OAuth2 do Prosas');
}

export async function descobrirCandidatosProsas(params: {
  hojeIso: string;
  eixoPortal?: 'auto' | 'Cultura' | 'Pesquisa';
  maxPaginas?: number;
  verificarCancelamento?: () => Promise<void>;
  httpClient?: Pick<AxiosInstance, 'get' | 'post'>;
}): Promise<CandidatoDescoberto[]> {
  if (prazoVarreduraEsgotado()) return [];
  const client = params.httpClient ?? axios;
  const eixo = params.eixoPortal ?? 'auto';
  const maxPaginas = params.maxPaginas ?? 4;

  // Login por formulário (mesmas credenciais do motor Padrão). Não bloqueia a busca:
  // se falhar, segue só com o token OAuth2.
  const cookiesSessao = await obterSessaoProsas();
  console.log(
    cookiesSessao
      ? `🔑 [PROSAS-FF] Sessão de login ativa (${cookiesSessao.length} cookies)`
      : '🔑 [PROSAS-FF] Login indisponível — seguindo só com OAuth2',
  );

  const token = await obterTokenProsas(client);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  };
  if (cookiesSessao?.length) {
    headers.Cookie = cookiesSessao.map((c) => c.split(';')[0]).join('; ');
  }

  const primeira = await client.get(
    'https://prosas.com.br/selecao/api/v2/third_party/oportunidades/inscricoes_abertas',
    {
      headers,
      params: { include: 'area_interesses,incentivador', 'page[page]': 1, 'page[size]': 50 },
      timeout: 20000,
    },
  );

  let itensLista: any[] = Array.isArray(primeira.data?.data) ? primeira.data.data : [];

  if (primeira.data?.links?.last) {
    try {
      const ultimaStr = new URL(String(primeira.data.links.last)).searchParams.get('page[page]');
      const totalDetectado = ultimaStr ? parseInt(ultimaStr, 10) : 1;
      const total = Math.min(Number.isFinite(totalDetectado) ? totalDetectado : 1, maxPaginas);

      for (let p = 2; p <= total; p++) {
        if (prazoVarreduraEsgotado()) break;
        if (params.verificarCancelamento) await params.verificarCancelamento();
        const prox = await client.get(
          'https://prosas.com.br/selecao/api/v2/third_party/oportunidades/inscricoes_abertas',
          {
            headers,
            params: { include: 'area_interesses,incentivador', 'page[page]': p, 'page[size]': 50 },
            timeout: 20000,
          },
        );
        if (Array.isArray(prox.data?.data)) {
          itensLista = itensLista.concat(prox.data.data);
        }
      }
    } catch {
      // Segue com a primeira página se a paginação falhar
    }
  }

  const candidatos: CandidatoDescoberto[] = [];

  for (const item of itensLista) {
    if (prazoVarreduraEsgotado()) break;
    if (params.verificarCancelamento) await params.verificarCancelamento();

    const itemId = String(item?.id ?? item?.attributes?.id ?? '').trim();
    if (!itemId) continue;

    // Pré-triagem O(1) antes de buscar o endpoint de detalhe!
    const attrsResumo = item?.attributes ?? {};
    const tituloResumo = String(attrsResumo.nome ?? '').trim();
    const orgaoResumo = String(attrsResumo.nome_empresa ?? 'Prosas').trim();
    if (tituloResumo) {
      if (!passaPreFiltroBooleanoLocal({ titulo: tituloResumo })) continue;
      if (restritoAOutraRegiao({ titulo: tituloResumo, orgao: orgaoResumo }).restrito) continue;
    }
    const prazoResumo = normalizarDataParaIso(
      attrsResumo.data_limite_inscricao_sem_rascunho || attrsResumo.encerramento_das_inscricoes,
    );
    if (prazoResumo && prazoResumo < params.hojeIso) continue;

    try {
      const detRes = await client.get(
        `https://prosas.com.br/selecao/api/v2/third_party/oportunidades/${itemId}`,
        {
          headers,
          params: { include: 'arquivos,sites' },
          timeout: 20000,
        },
      );
      const det = detRes.data?.data;
      if (!det?.attributes) continue;
      const proc = det.attributes;

      const titulo = String(proc.nome ?? tituloResumo ?? '').trim();
      const orgao = String(proc.nome_empresa ?? orgaoResumo ?? 'Prosas').trim();
      if (!titulo) continue;
      if (!passaPreFiltroBooleanoLocal({ titulo, contexto: proc.descricao })) continue;
      if (restritoAOutraRegiao({ titulo, orgao, descricao: proc.descricao }).restrito) continue;

      const prazoBruto =
        proc.data_limite_inscricao_sem_rascunho || proc.encerramento_das_inscricoes || '';
      const prazoIso = normalizarDataParaIso(prazoBruto);
      if (prazoIso && prazoIso < params.hojeIso) continue;

      let pdfUrlS3: string | undefined;
      const arquivosAnexos: Array<{ descricao: string; url: string; tipo: string }> = [];
      if (Array.isArray(detRes.data?.included)) {
        for (const inc of detRes.data.included) {
          if (inc?.type !== 'arquivo') continue;
          const fileUrl = String(inc.attributes?.url ?? '').trim();
          const fileNome = String(inc.attributes?.nome || inc.attributes?.nome_arquivo || 'Arquivo').trim();
          const ext = fileNome.split('.').pop()?.toLowerCase() || 'pdf';
          if (fileUrl) {
            arquivosAnexos.push({ descricao: fileNome, url: fileUrl, tipo: ext });
            if (ext === 'pdf' && !pdfUrlS3) pdfUrlS3 = fileUrl;
          }
        }
      }

      const linkOriginal =
        typeof proc.link === 'string' && proc.link.trim()
          ? proc.link.trim()
          : `https://prosas.com.br/editais/${itemId}`;
      const urlCanonica =
        normalizarUrlCanonica(linkOriginal) ?? `https://prosas.com.br/editais/${itemId}`;

      const valorTexto = proc.valor_limite
        ? `Até R$ ${Number(proc.valor_limite).toLocaleString('pt-BR')}`
        : proc.valor_total_disponivel
          ? `R$ ${Number(proc.valor_total_disponivel).toLocaleString('pt-BR')}`
          : undefined;

      candidatos.push({
        url: linkOriginal,
        urlCanonica,
        fonteTipo: 'prosas_api',
        portalId: 'prosas',
        portalNome: 'Prosas',
        orgao,
        eixoPortal: eixo,
        tituloInferido: titulo,
        trechoContexto: String(proc.descricao ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500),
        descricaoOriginal: String(proc.descricao ?? ''),
        valorTexto,
        valorMax: typeof proc.valor_limite === 'number' ? proc.valor_limite : undefined,
        dataLimiteExplicita: prazoIso ?? undefined,
        pdfUrlDireta: pdfUrlS3,
        arquivosAnexos: arquivosAnexos.length > 0 ? arquivosAnexos : undefined,
        scorePreFetch: pdfUrlS3 ? 95 : 85,
        idSugerido: `prosas-${itemId}`,
      });
    } catch {
      // Falha pontual em um item não derruba os demais
    }
  }

  return candidatos;
}

const CAPTA_URL = 'https://capta.org.br/fontes-de-financiamento/oportunidades/';

export async function descobrirCandidatosCapta(params: {
  hojeIso: string;
  eixoPortal?: 'auto' | 'Cultura' | 'Pesquisa';
  httpClient?: Pick<AxiosInstance, 'get'>;
}): Promise<CandidatoDescoberto[]> {
  if (prazoVarreduraEsgotado()) return [];
  const client = params.httpClient ?? axios;

  const response = await client.get(CAPTA_URL, {
    timeout: 15000,
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; CaptaMaisFailFast/1.0)',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
  });

  const $ = cheerio.load(response.data);
  const candidatos: CandidatoDescoberto[] = [];
  const vistos = new Set<string>();

  $('h3.arquivos').each((_, el) => {
    const $h3 = $(el);
    const $a = $h3.find('a');
    const titulo = $a.text().replace(/\s+/g, ' ').trim();
    const link = ($a.attr('href') || '').trim();
    if (!titulo || titulo.length < 5 || !link) return;

    const urlCanonica = normalizarUrlCanonica(link, CAPTA_URL);
    if (!urlCanonica || vistos.has(urlCanonica)) return;

    const $proximo = $h3.parent().nextUntil('h3.arquivos');
    let orgao = 'Capta/ISPN';
    let descricao = '';
    let dataLimite = '';

    $proximo.each((__, pEl) => {
      const texto = $(pEl).text().replace(/\s+/g, ' ').trim();
      const strong = $(pEl).find('strong').first().text().trim();
      if (/inscri[cç][oõ]es?\s*(?:at[eé]|encerramento|final|\d)/i.test(texto)) {
        const m = texto.match(/(\d{1,2}\/\d{2}\/\d{4})/);
        if (m) dataLimite = m[1];
        descricao += ' ' + texto;
      } else if (strong && !/edital|inscri[cç][oõ]es|regi[aã]o/i.test(strong)) {
        orgao = strong;
        descricao += ' ' + texto;
      } else if (texto.length > 30) {
        descricao += ' ' + texto;
      }
    });

    if (!passaPreFiltroBooleanoLocal({ titulo, contexto: descricao })) return;
    if (restritoAOutraRegiao({ titulo, orgao, descricao }).restrito) return;

    const prazoIso = normalizarDataParaIso(dataLimite);
    if (prazoIso && prazoIso < params.hojeIso) return;

    vistos.add(urlCanonica);
    candidatos.push({
      url: urlCanonica,
      urlCanonica,
      fonteTipo: 'capta_html',
      portalId: 'capta',
      portalNome: 'Capta',
      orgao,
      eixoPortal: params.eixoPortal ?? 'auto',
      tituloInferido: titulo,
      trechoContexto: descricao.trim().slice(0, 450),
      descricaoOriginal: descricao.trim().slice(0, 1000),
      dataLimiteExplicita: prazoIso ?? undefined,
      pdfUrlDireta: /\.pdf(?:$|[?#])/i.test(urlCanonica) ? urlCanonica : undefined,
      scorePreFetch: 80,
      idSugerido: gerarIdEditalDeterministico('capta', urlCanonica),
    });
  });

  return candidatos;
}
