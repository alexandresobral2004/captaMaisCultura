import axios, { type AxiosInstance } from 'axios';
import * as cheerio from 'cheerio';
import { prazoVarreduraEsgotado } from '../../ai/orcamento-ia';
import { getPortal } from '../../scraper/config';
import {
  linkEhChamadaDaListagem,
  linkEhListagemDeChamadas,
  linkEhPaginaDeNoticia,
  linkEhPaginaNaoEdital,
} from '../../scraper/filtro-link-edital';
import { extrairCandidatosDeHtmlIndice } from '../fase2-frontier/contexto-ancora';
import { gerarIdEditalDeterministico, normalizarUrlCanonica } from '../fase2-frontier/normalizador-url';
import type { CandidatoDescoberto } from '../tipos';
import { passaPreFiltroBooleanoLocal } from './motor-booleano';

/**
 * Conector Fase 1 para os portais próprios científicos/federais habilitados:
 * FINEP, CNPq (incluindo expansão de listagens de chamadas), CAPES e Min. Ciência (MCTI).
 */

export type IdPortalProprioHtml = 'finep' | 'cnpq' | 'capes' | 'mcti';

const DEFAULT_PORTAIS_PROPRIOS: Record<
  IdPortalProprioHtml,
  { nome: string; orgao: string; urls: string[]; eixo: 'Pesquisa' | 'auto' }
> = {
  finep: {
    nome: 'FINEP',
    orgao: 'FINEP',
    eixo: 'Pesquisa',
    urls: [
      'https://www.finep.gov.br/chamadas-publicas',
      'https://finep.gov.br/chamadas-publicas',
    ],
  },
  cnpq: {
    nome: 'CNPq',
    orgao: 'CNPq',
    eixo: 'Pesquisa',
    urls: [
      'https://www.gov.br/cnpq/pt-br/financiamento/chamadas-abertas',
      'https://cnpq.br/chamadas-publicas',
    ],
  },
  capes: {
    nome: 'CAPES',
    orgao: 'CAPES',
    eixo: 'Pesquisa',
    urls: [
      'https://www.gov.br/capes/pt-br/acesso-a-informacao/editais',
      'https://www.capes.gov.br/editais',
    ],
  },
  mcti: {
    nome: 'Min. Ciência',
    orgao: 'MCTI',
    eixo: 'Pesquisa',
    urls: [
      'https://antigo.mctic.gov.br/mctic/opencms/ciencia/SEPED/ciencias_humanas/EDITAIS_PUBLICACOES/Editais.html',
      'https://www.gov.br/mcti/pt-br/acompanhe-o-mcti/chamadas-publicas',
    ],
  },
};

export async function portalProprioEstaAtivo(id: string): Promise<boolean> {
  try {
    const cfg = await getPortal(id);
    // Se cadastrado no banco e marcado como inativo, respeita a desativação do admin
    if (cfg && cfg.ativo === false) return false;
  } catch {
    // Fallback ativo
  }
  return true;
}

export async function descobrirCandidatosPortalProprioHtml(params: {
  id: IdPortalProprioHtml;
  hojeIso: string;
  httpClient?: Pick<AxiosInstance, 'get'>;
}): Promise<CandidatoDescoberto[]> {
  if (prazoVarreduraEsgotado()) return [];
  const client = params.httpClient ?? axios;
  const meta = DEFAULT_PORTAIS_PROPRIOS[params.id];

  let urls = meta.urls;
  let eixo: 'auto' | 'Cultura' | 'Pesquisa' = meta.eixo;
  try {
    const cfg = await getPortal(params.id);
    if (cfg) {
      if (cfg.ativo === false) return [];
      if (cfg.urlBusca) urls = [cfg.urlBusca, ...(cfg.urlsFallback ?? [])];
      const eixoCfg = (cfg as unknown as { eixo?: string }).eixo;
      if (eixoCfg === 'Cultura' || eixoCfg === 'Pesquisa' || eixoCfg === 'auto') {
        eixo = eixoCfg;
      }
    }
  } catch {
    // mantém URLs padrão
  }

  let htmlPrincipal = '';
  let urlAcessada = '';
  for (const url of urls) {
    if (prazoVarreduraEsgotado()) break;
    try {
      const res = await client.get(url, {
        timeout: 12000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; CaptaMaisFailFast/1.0)',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });
      if (typeof res.data === 'string' && res.data.length > 100) {
        htmlPrincipal = res.data;
        urlAcessada = url;
        break;
      }
    } catch {
      continue;
    }
  }

  // Nenhuma URL respondeu: é falha do portal (ou da rede), não "0 editais". Sem isso o painel mostra "ok, 0 itens".
  if (!htmlPrincipal || !urlAcessada) {
    if (prazoVarreduraEsgotado()) return [];
    throw new Error(`Nenhuma URL acessível para ${params.id} (${urls.length} tentativas)`);
  }

  const candidatos = extrairCandidatosDeHtmlIndice({
    html: htmlPrincipal,
    urlBase: urlAcessada,
    portalId: params.id,
    portalNome: meta.nome,
    orgao: meta.orgao,
    eixoPortal: eixo,
    fonteTipo: 'portal_proprio_html',
    hojeIso: params.hojeIso,
  }).filter(
    (c) =>
      !linkEhPaginaDeNoticia(c.urlCanonica) &&
      !linkEhPaginaNaoEdital(c.urlCanonica) &&
      passaPreFiltroBooleanoLocal({ titulo: c.tituloInferido, contexto: c.trechoContexto }),
  );

  // Expansão específica de sub-listagens de chamadas (ex.: CNPq /chamadas-abertas)
  if (params.id === 'cnpq') {
    const $ = cheerio.load(htmlPrincipal);
    const subListagens: string[] = [];
    $('a[href]').each((_, el) => {
      const href = ($(el).attr('href') || '').trim();
      const abs = normalizarUrlCanonica(href, urlAcessada);
      if (abs && linkEhListagemDeChamadas(abs) && !subListagens.includes(abs)) {
        subListagens.push(abs);
      }
    });

    for (const urlLista of subListagens.slice(0, 3)) {
      if (prazoVarreduraEsgotado()) break;
      try {
        const subRes = await client.get(urlLista, {
          timeout: 10000,
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CaptaMaisFailFast/1.0)' },
        });
        if (typeof subRes.data !== 'string') continue;
        const $sub = cheerio.load(subRes.data);
        $sub('a[href]').each((_, el) => {
          const href = ($sub(el).attr('href') || '').trim();
          const abs = normalizarUrlCanonica(href, urlLista);
          const titulo = $sub(el).text().replace(/\s+/g, ' ').trim();
          if (!abs || !titulo || titulo.length < 10) return;
          if (!linkEhChamadaDaListagem(abs, titulo) && !/\.pdf(?:$|[?#])/i.test(abs)) return;
          if (!passaPreFiltroBooleanoLocal({ titulo })) return;

          candidatos.push({
            url: abs,
            urlCanonica: abs,
            fonteTipo: 'portal_proprio_html',
            portalId: 'cnpq',
            portalNome: 'CNPq',
            orgao: 'CNPq',
            eixoPortal: eixo,
            tituloInferido: titulo.slice(0, 220),
            trechoContexto: titulo,
            pdfUrlDireta: /\.pdf(?:$|[?#])/i.test(abs) ? abs : undefined,
            scorePreFetch: /\.pdf(?:$|[?#])/i.test(abs) ? 85 : 65,
            idSugerido: gerarIdEditalDeterministico('cnpq', abs),
          });
        });
      } catch {
        // sub-listagem indisponível não derruba o portal
      }
    }
  }

  return candidatos;
}
