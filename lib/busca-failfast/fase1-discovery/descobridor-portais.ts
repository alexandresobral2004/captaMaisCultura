import axios, { type AxiosInstance } from 'axios';
import * as cheerio from 'cheerio';
import {
  atualizarUltimoScan,
  getPortaisAtivos,
  getPortal,
  type PortalConfig,
} from '../../scraper/config';
import type { ObservadorPortais } from '../../scraper/fetcher';
import { sincronizarFiltros } from '../../scraper/filtros/loaders';
import { PORTAIS_COM_COLETOR_PROPRIO } from '../../scraper/portal-generico';
import type { ContextoExecucaoFailFast } from '../contexto';
import { extrairCandidatosDeHtmlIndice } from '../fase2-frontier/contexto-ancora';
import type { CandidatoDescoberto } from '../tipos';
import {
  descobrirCandidatosPortalProprioHtml,
  portalProprioEstaAtivo,
} from './conector-portais-proprios-html';
import {
  descobrirCandidatosCapta,
  descobrirCandidatosProsas,
} from './conector-prosas-capta';
import {
  parsearEndpointApiJson,
  parsearFeedRssOuAtom,
  tentarDescobrirViaSitemapPortal,
} from './conector-sitemap-rss-api';
import { buscarCandidatosBooleanosTavily } from './motor-booleano';

/**
 * Fase 1 - Orquestrador de Descoberta dos Portais Ativos (Discovery & Seeding).
 * Consulta todos os portais atualmente habilitados no CaptaMais (6 coletores próprios +
 * portais ativos HTML/RSS/API do banco + Sitemaps XML + Tavily Booleano opcional),
 * emitindo eventos compatíveis com `ObservadorPortais` para a barra de progresso da UI.
 */

interface AlvoDiscovery {
  id: string;
  nome: string;
  descobrir: () => Promise<CandidatoDescoberto[]>;
}

function eixoDePortal(portal: (PortalConfig & { eixo?: string }) | null, padrao: 'auto' | 'Cultura' | 'Pesquisa'): 'auto' | 'Cultura' | 'Pesquisa' {
  const eixo = portal?.eixo;
  if (eixo === 'Cultura' || eixo === 'Pesquisa' || eixo === 'auto') return eixo;
  return padrao;
}

async function descobrirPortalGenericoFailFast(params: {
  portal: PortalConfig & { eixo?: string };
  hojeIso: string;
  httpClient: Pick<AxiosInstance, 'get'>;
  verificarSitemap?: boolean;
}): Promise<CandidatoDescoberto[]> {
  const { portal, hojeIso, httpClient } = params;
  const eixo = eixoDePortal(portal, 'auto');

  if (portal.tipo === 'rss') {
    const res = await httpClient.get(portal.urlBusca, {
      timeout: 12000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CaptaMaisFailFast/1.0)',
        Accept: 'application/rss+xml,application/atom+xml,application/xml,text/xml;q=0.9,*/*;q=0.8',
      },
    });
    const xml = typeof res.data === 'string' ? res.data : String(res.data ?? '');
    const itens = parsearFeedRssOuAtom(xml, portal);
    await atualizarUltimoScan(portal.id).catch(() => {});
    return itens;
  }

  if (portal.tipo === 'api') {
    const res = await httpClient.get(portal.urlBusca, {
      timeout: 15000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CaptaMaisFailFast/1.0)',
        Accept: 'application/json',
      },
    });
    const itens = parsearEndpointApiJson(res.data, portal, hojeIso);
    await atualizarUltimoScan(portal.id).catch(() => {});
    return itens;
  }

  // Portal HTML: tenta urls configuradas + descoberta oportunista de RSS/Sitemap
  const urlsTentativa = [portal.urlBusca, ...(portal.urlsFallback ?? [])].filter(Boolean);
  let html = '';
  let urlUsada = '';

  for (const u of urlsTentativa) {
    try {
      const res = await httpClient.get(u, {
        timeout: 12000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; CaptaMaisFailFast/1.0)',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });
      if (typeof res.data === 'string' && res.data.length > 50) {
        html = res.data;
        urlUsada = u;
        break;
      }
    } catch {
      continue;
    }
  }

  if (!html || !urlUsada) {
    throw new Error(`Nenhuma URL acessível para ${portal.nome}`);
  }

  const coletados = extrairCandidatosDeHtmlIndice({
    html,
    urlBase: urlUsada,
    portalId: portal.id,
    portalNome: portal.nome,
    orgao: portal.nome,
    eixoPortal: eixo,
    fonteTipo: 'html_index',
    hojeIso,
  });

  // Se a página HTML declara feed RSS/Atom alternativo no <head>, aproveita
  try {
    const $ = cheerio.load(html);
    const feedHref = $(
      'link[rel="alternate"][type="application/rss+xml"], link[rel="alternate"][type="application/atom+xml"]',
    )
      .first()
      .attr('href');
    if (feedHref) {
      const feedUrl = new URL(feedHref, urlUsada).toString();
      const feedRes = await httpClient.get(feedUrl, { timeout: 6000 });
      if (typeof feedRes.data === 'string') {
        coletados.push(...parsearFeedRssOuAtom(feedRes.data, portal));
      }
    }
  } catch {
    // Oportunista
  }

  // Se o HTML index retornou poucos candidatos, tenta sitemap incremental <lastmod>
  if (params.verificarSitemap !== false && coletados.length < 3) {
    const viaSitemap = await tentarDescobrirViaSitemapPortal({
      portal,
      hojeIso,
      httpClient,
    });
    coletados.push(...viaSitemap);
  }

  await atualizarUltimoScan(portal.id).catch(() => {});
  return coletados;
}

export async function descobrirCandidatosPortaisAtivos(params: {
  ctx: ContextoExecucaoFailFast;
  observador?: ObservadorPortais;
  httpClient?: Pick<AxiosInstance, 'get' | 'post'>;
  incluirProprios?: boolean;
}): Promise<CandidatoDescoberto[]> {
  const { ctx, observador } = params;
  const client = params.httpClient ?? axios;

  await sincronizarFiltros().catch(() => {});

  const alvos: AlvoDiscovery[] = [];

  if (params.incluirProprios !== false) {
    if (await portalProprioEstaAtivo('prosas')) {
      const cfg = (await getPortal('prosas').catch(() => null)) as (PortalConfig & { eixo?: string }) | null;
      alvos.push({
        id: 'prosas',
        nome: 'Prosas',
        descobrir: () =>
          descobrirCandidatosProsas({
            hojeIso: ctx.config.hojeIso,
            eixoPortal: eixoDePortal(cfg, 'auto'),
            verificarCancelamento: () => ctx.verificarCancelamento(),
            httpClient: client,
          }),
      });
    }

    if (await portalProprioEstaAtivo('capta')) {
      const cfg = (await getPortal('capta').catch(() => null)) as (PortalConfig & { eixo?: string }) | null;
      alvos.push({
        id: 'capta',
        nome: 'Capta',
        descobrir: () =>
          descobrirCandidatosCapta({
            hojeIso: ctx.config.hojeIso,
            eixoPortal: eixoDePortal(cfg, 'auto'),
            httpClient: client,
          }),
      });
    }

    for (const proprio of [
      { id: 'finep' as const, nome: 'FINEP' },
      { id: 'cnpq' as const, nome: 'CNPq' },
      { id: 'capes' as const, nome: 'CAPES' },
      { id: 'mcti' as const, nome: 'Min. Ciência' },
    ]) {
      if (await portalProprioEstaAtivo(proprio.id)) {
        alvos.push({
          id: proprio.id,
          nome: proprio.nome,
          descobrir: () =>
            descobrirCandidatosPortalProprioHtml({
              id: proprio.id,
              hojeIso: ctx.config.hojeIso,
              httpClient: client,
            }),
        });
      }
    }
  }

  // Todos os demais portais ativos cadastrados (HTML, RSS e API!)
  let portaisBanco: Array<PortalConfig & { eixo?: string }> = [];
  try {
    portaisBanco = ((await getPortaisAtivos()) as Array<PortalConfig & { eixo?: string }>).filter(
      (p) => !PORTAIS_COM_COLETOR_PROPRIO.includes(p.id),
    );
  } catch {
    portaisBanco = [];
  }

  for (const portal of portaisBanco) {
    alvos.push({
      id: portal.id,
      nome: portal.nome,
      descobrir: () =>
        descobrirPortalGenericoFailFast({
          portal,
          hojeIso: ctx.config.hojeIso,
          httpClient: client,
        }),
    });
  }

  // Motor Booleano Tavily (Regra 2) quando habilitado e com TAVILY_API_KEY presente
  if (ctx.config.usarTavily && process.env.TAVILY_API_KEY) {
    alvos.push({
      id: 'tavily-booleano',
      nome: 'Busca Booleana (Tavily)',
      descobrir: async () => {
        const res = await buscarCandidatosBooleanosTavily({
          hojeIso: ctx.config.hojeIso,
          httpClient: client,
        });
        if (res.length > 0) ctx.telemetria.marcarTavilyUsado();
        return res;
      },
    });
  }

  await observador?.aoDefinirPortais?.(alvos.map((a) => a.nome));

  const todosCandidatos: CandidatoDescoberto[] = [];
  let portaisQueResponderam = 0;
  let primeiroErro: string | undefined;

  for (const alvo of alvos) {
    // Permite cancelamento cooperativo antes de cada portal (propaga BuscaCancelada)
    await ctx.verificarCancelamento();
    await observador?.aoIniciarPortal?.(alvo.nome);

    const t0 = Date.now();
    try {
      const encontrados = await alvo.descobrir();
      const segundos = (Date.now() - t0) / 1000;
      ctx.telemetria.registrarEntrada('fase1_discovery', encontrados.length);
      ctx.telemetria.registrarAprovacao('fase1_discovery', encontrados.length);

      portaisQueResponderam++;
      todosCandidatos.push(...encontrados);
      await observador?.aoConcluirPortal?.(alvo.nome, {
        encontrados: encontrados.length,
        segundos,
        idsEditais: encontrados.map((c) => c.idSugerido ?? c.urlCanonica),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      primeiroErro ??= `${alvo.nome}: ${msg}`;
      const segundos = (Date.now() - t0) / 1000;
      await observador?.aoFalharPortal?.(alvo.nome, msg, segundos);
    }
  }

  // Todos os portais falharam (ex.: sem DNS/rede): é falha da busca, não "0 editais"
  if (alvos.length > 0 && portaisQueResponderam === 0) {
    throw new Error(
      `Nenhum portal respondeu (${alvos.length}/${alvos.length} falharam). Primeiro erro: ${primeiroErro}`,
    );
  }

  return todosCandidatos;
}
