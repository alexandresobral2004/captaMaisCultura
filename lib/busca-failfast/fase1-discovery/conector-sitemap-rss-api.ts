import axios, { type AxiosInstance } from 'axios';
import * as cheerio from 'cheerio';
import type { PortalConfig } from '../../scraper/config';
import { avaliarUrlHeuristica } from '../fase2-frontier/filtro-url';
import { gerarIdEditalDeterministico, normalizarUrlCanonica } from '../fase2-frontier/normalizador-url';
import { normalizarDataParaIso } from '../fase6-evaluation/validador-temporal';
import type { CandidatoDescoberto } from '../tipos';
import { passaPreFiltroBooleanoLocal } from './motor-booleano';

/**
 * Fase 1 - Regra 1: Conectores Estruturados e Incrementais
 * - Sitemap XML com filtro incremental `<lastmod>`
 * - Feeds RSS 2.0 / Atom (`portal.tipo === 'rss'`)
 * - APIs Abertas JSON / OCDS / PNCP / Mapas Culturais (`portal.tipo === 'api'`)
 */

function eixoDoPortal(portal: PortalConfig & { eixo?: string }): 'auto' | 'Cultura' | 'Pesquisa' {
  if (portal.eixo === 'Cultura' || portal.eixo === 'Pesquisa') return portal.eixo;
  const cat = (portal.categoria || '').toLowerCase();
  if (cat.includes('cultura')) return 'Cultura';
  if (cat.includes('pesquisa') || cat.includes('ciencia') || cat.includes('tecnologia')) return 'Pesquisa';
  return 'auto';
}

export function parsearFeedRssOuAtom(
  xml: string,
  portal: PortalConfig & { eixo?: string },
): CandidatoDescoberto[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  const candidatos: CandidatoDescoberto[] = [];
  const vistos = new Set<string>();
  const eixo = eixoDoPortal(portal);
  const ultimoScanMs = portal.ultimoScan ? new Date(portal.ultimoScan).getTime() : 0;

  // RSS 2.0 (<item>) e Atom (<entry>)
  $('item, entry').each((_, el) => {
    const titulo = $(el).find('title').first().text().replace(/\s+/g, ' ').trim();
    const linkTexto =
      $(el).find('link[href]').first().attr('href')?.trim() ||
      $(el).find('link').first().text().trim() ||
      $(el).find('guid').first().text().trim();
    const resumo =
      $(el).find('description, summary, content').first().text().replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const dataPub =
      $(el).find('pubDate, updated, published, dc\\:date').first().text().trim();

    if (!linkTexto || !titulo) return;

    if (ultimoScanMs > 0 && dataPub) {
      const pubMs = new Date(dataPub).getTime();
      if (Number.isFinite(pubMs) && pubMs < ultimoScanMs) return;
    }

    if (!passaPreFiltroBooleanoLocal({ titulo, contexto: resumo })) return;

    const urlCanonica = normalizarUrlCanonica(linkTexto, portal.urlBusca);
    if (!urlCanonica || vistos.has(urlCanonica)) return;
    vistos.add(urlCanonica);

    const heur = avaliarUrlHeuristica(urlCanonica);
    if (!heur.decisao.aprovado) return;

    candidatos.push({
      url: urlCanonica,
      urlCanonica,
      fonteTipo: 'rss',
      portalId: portal.id,
      portalNome: portal.nome,
      orgao: portal.nome,
      eixoPortal: eixo,
      tituloInferido: titulo.slice(0, 220),
      trechoContexto: resumo.slice(0, 450),
      lastmod: dataPub || undefined,
      pdfUrlDireta: heur.apontaParaPdf ? urlCanonica : undefined,
      scorePreFetch: Math.min(95, heur.bonusScoreUrl + 20),
      idSugerido: gerarIdEditalDeterministico(portal.id, urlCanonica),
    });
  });

  return candidatos;
}

export function parsearSitemapXml(
  xml: string,
  portal: PortalConfig & { eixo?: string },
  hojeIso: string,
): CandidatoDescoberto[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  const candidatos: CandidatoDescoberto[] = [];
  const vistos = new Set<string>();
  const eixo = eixoDoPortal(portal);

  // Horizonte incremental: ultimoScan do portal ou últimos 180 dias
  const dataCortePadrao = new Date(new Date(`${hojeIso}T00:00:00Z`).getTime() - 180 * 24 * 3600 * 1000)
    .toISOString()
    .slice(0, 10);
  const corteIso = portal.ultimoScan ? portal.ultimoScan.slice(0, 10) : dataCortePadrao;

  $('url').each((_, el) => {
    const loc = $(el).find('loc').first().text().trim();
    const lastmod = $(el).find('lastmod').first().text().trim();
    if (!loc) return;

    if (lastmod) {
      const lastmodIso = lastmod.slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(lastmodIso) && lastmodIso < corteIso) {
        return;
      }
    }

    // No sitemap só interessam URLs que expressam caminho documental ou de edital/chamada
    if (!/(?:edital|editais|chamada|chamamento|fomento|selecao|oportunidade|\.pdf$)/i.test(loc)) {
      return;
    }

    const urlCanonica = normalizarUrlCanonica(loc, portal.urlBusca);
    if (!urlCanonica || vistos.has(urlCanonica)) return;

    const heur = avaliarUrlHeuristica(urlCanonica);
    if (!heur.decisao.aprovado) return;
    vistos.add(urlCanonica);

    // Deriva título legível a partir do último segmento do slug
    const slug = urlCanonica.split('/').filter(Boolean).pop() ?? portal.nome;
    const tituloSlug = decodeURIComponent(slug)
      .replace(/\.pdf$/i, '')
      .replace(/[-_]+/g, ' ')
      .trim();

    if (!passaPreFiltroBooleanoLocal({ titulo: tituloSlug })) return;

    candidatos.push({
      url: urlCanonica,
      urlCanonica,
      fonteTipo: 'sitemap',
      portalId: portal.id,
      portalNome: portal.nome,
      orgao: portal.nome,
      eixoPortal: eixo,
      tituloInferido: tituloSlug.length >= 8 ? tituloSlug : `Documento ${portal.nome}`,
      trechoContexto: `Descoberto via Sitemap XML (${lastmod || 'sem lastmod'})`,
      lastmod: lastmod || undefined,
      pdfUrlDireta: heur.apontaParaPdf ? urlCanonica : undefined,
      scorePreFetch: Math.min(90, heur.bonusScoreUrl + 15),
      idSugerido: gerarIdEditalDeterministico(portal.id, urlCanonica),
    });
  });

  return candidatos;
}

export function parsearEndpointApiJson(
  payload: unknown,
  portal: PortalConfig & { eixo?: string },
  hojeIso: string,
): CandidatoDescoberto[] {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;
  const eixo = eixoDoPortal(portal);

  // Suporta formatos comuns: OCDS (releases), PNCP/REST (data/items/results) ou array na raiz
  const listaBruta: unknown[] = Array.isArray(payload)
    ? payload
    : Array.isArray(obj.releases)
      ? obj.releases
      : Array.isArray(obj.data)
        ? obj.data
        : Array.isArray(obj.items)
          ? obj.items
          : Array.isArray(obj.results)
            ? obj.results
            : [];

  const candidatos: CandidatoDescoberto[] = [];
  const vistos = new Set<string>();

  for (const raw of listaBruta) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, any>;

    // Suporte OCDS (`item.tender`)
    const tender = item.tender && typeof item.tender === 'object' ? item.tender : null;
    if (tender && tender.status && String(tender.status).toLowerCase() !== 'active') {
      continue;
    }

    const titulo = String(
      tender?.title ??
        item.titulo ??
        item.nome ??
        item.name ??
        item.objetoCompra ??
        item.title ??
        '',
    ).trim();

    const descricao = String(
      tender?.description ??
        item.descricao ??
        item.shortDescription ??
        item.resumo ??
        item.description ??
        '',
    ).trim();

    const linkBruto = String(
      item.url ??
        item.link ??
        item.singleUrl ??
        item.linkSistemaOrigem ??
        tender?.documents?.[0]?.url ??
        '',
    ).trim();

    if (!titulo || !linkBruto) continue;
    if (!passaPreFiltroBooleanoLocal({ titulo, contexto: descricao })) continue;

    const prazoBruto = String(
      tender?.tenderPeriod?.endDate ??
        item.dataEncerramentoProposta ??
        item.registrationTo?.date ??
        item.registrationTo ??
        item.dataLimite ??
        item.prazo ??
        '',
    ).trim();

    const prazoIso = normalizarDataParaIso(prazoBruto);
    if (prazoIso && prazoIso < hojeIso) continue;

    const urlCanonica = normalizarUrlCanonica(linkBruto, portal.urlBusca);
    if (!urlCanonica || vistos.has(urlCanonica)) continue;
    vistos.add(urlCanonica);

    const pdfDocUrl =
      tender?.documents?.find((d: any) => /\.pdf$/i.test(String(d?.url ?? '')) || d?.format === 'application/pdf')
        ?.url ?? (/\.pdf(?:$|[?#])/i.test(urlCanonica) ? urlCanonica : undefined);

    candidatos.push({
      url: urlCanonica,
      urlCanonica,
      fonteTipo: 'api_json',
      portalId: portal.id,
      portalNome: portal.nome,
      orgao: String(item.orgaoEntidade?.razaoSocial ?? item.orgao ?? portal.nome),
      eixoPortal: eixo,
      tituloInferido: titulo.slice(0, 220),
      trechoContexto: descricao.slice(0, 450),
      descricaoOriginal: descricao || undefined,
      dataLimiteExplicita: prazoIso ?? undefined,
      pdfUrlDireta: pdfDocUrl ? normalizarUrlCanonica(String(pdfDocUrl), urlCanonica) ?? undefined : undefined,
      scorePreFetch: 85,
      idSugerido: gerarIdEditalDeterministico(portal.id, urlCanonica),
    });
  }

  return candidatos;
}

export async function tentarDescobrirViaSitemapPortal(params: {
  portal: PortalConfig & { eixo?: string };
  hojeIso: string;
  httpClient?: Pick<AxiosInstance, 'get'>;
}): Promise<CandidatoDescoberto[]> {
  const client = params.httpClient ?? axios;
  let origem: string;
  try {
    const u = new URL(params.portal.urlBusca);
    origem = `${u.protocol}//${u.host}`;
  } catch {
    return [];
  }

  try {
    const res = await client.get(`${origem}/sitemap.xml`, {
      timeout: 5000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CaptaMaisFailFast/1.0)',
        Accept: 'application/xml,text/xml;q=0.9,*/*;q=0.5',
      },
      validateStatus: (s) => s >= 200 && s < 300,
    });
    const texto = typeof res.data === 'string' ? res.data : '';
    if (!texto.includes('<urlset')) return [];
    return parsearSitemapXml(texto, params.portal, params.hojeIso);
  } catch {
    return [];
  }
}
