import axios, { type AxiosInstance } from 'axios';
import { z } from 'zod';
import { gerarIdEditalDeterministico, normalizarUrlCanonica } from '../fase2-frontier/normalizador-url';
import type { CandidatoDescoberto } from '../tipos';

/**
 * Fase 1 - Regra 2: Pré-filtragem Booleana na Consulta (Local O(1) + Tavily Search API).
 */

const VETO_BOOLEANO_LOCAL =
  /\b(?:resultado\s+final|resultado\s+preliminar|termo\s+de\s+homologa[cç][aã]o|aviso\s+de\s+homologa[cç][aã]o|ata\s+de\s+registro\s+de\s+pre[cç]os|ata\s+d[aeo]\s+julgamento|extrato\s+de\s+contrato|extrato\s+de\s+termo\s+aditivo|gabarito\s+oficial|lista\s+de\s+aprovados)\b/i;

const EXCECAO_ABERTURA = /\b(?:edital\s+de\s+abertura|abertura\s+de\s+inscri[cç][oõ]es)\b/i;

export function passaPreFiltroBooleanoLocal(entrada: {
  titulo?: string;
  contexto?: string;
}): boolean {
  const titulo = (entrada.titulo ?? '').trim();
  if (EXCECAO_ABERTURA.test(titulo)) return true;
  if (VETO_BOOLEANO_LOCAL.test(titulo)) return false;
  return true;
}

const DOMINIOS_FOMENTO_PADRAO = [
  'gov.br',
  'ce.gov.br',
  'funcap.ce.gov.br',
  'secult.ce.gov.br',
  'finep.gov.br',
  'cnpq.br',
  'capes.gov.br',
  'prosas.com.br',
  'capta.org.br',
];

export function compilarQueriesBooleanasEditais(anoReferencia: number): Array<{
  eixo: 'Cultura' | 'Pesquisa';
  query: string;
}> {
  return [
    {
      eixo: 'Cultura',
      query: `(edital OR "chamada pública" OR "chamamento público") (cultura OR fomento OR "aldir blanc" OR pnab OR audiovisual OR artes) ${anoReferencia} -resultado -homologação -errata -"ata de" -pregão -"extrato de contrato"`,
    },
    {
      eixo: 'Pesquisa',
      query: `(edital OR "chamada pública") ("pesquisa científica" OR inovação OR subvenção OR software OR "inteligência artificial") ${anoReferencia} -resultado -homologação -errata -"ata de" -pregão`,
    },
  ];
}

const TavilyResponseSchema = z.object({
  results: z
    .array(
      z.object({
        title: z.string().default(''),
        url: z.string(),
        content: z.string().optional().default(''),
      }),
    )
    .default([]),
});

export async function buscarCandidatosBooleanosTavily(params: {
  hojeIso: string;
  apiKey?: string;
  httpClient?: Pick<AxiosInstance, 'post'>;
}): Promise<CandidatoDescoberto[]> {
  const apiKey = params.apiKey ?? process.env.TAVILY_API_KEY;
  if (!apiKey) return [];

  const client = params.httpClient ?? axios;
  const ano = Number(params.hojeIso.slice(0, 4)) || new Date().getFullYear();
  const queries = compilarQueriesBooleanasEditais(ano);
  const candidatos: CandidatoDescoberto[] = [];
  const vistos = new Set<string>();

  for (const q of queries) {
    try {
      const resp = await client.post(
        'https://api.tavily.com/search',
        {
          query: q.query,
          search_depth: 'basic',
          max_results: 8,
          include_domains: DOMINIOS_FOMENTO_PADRAO,
        },
        {
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          timeout: 12000,
        },
      );

      const parsed = TavilyResponseSchema.safeParse(resp.data);
      if (!parsed.success) continue;

      for (const item of parsed.data.results) {
        if (!passaPreFiltroBooleanoLocal({ titulo: item.title, contexto: item.content })) {
          continue;
        }
        const urlCanonica = normalizarUrlCanonica(item.url);
        if (!urlCanonica || vistos.has(urlCanonica)) continue;
        vistos.add(urlCanonica);

        let host = 'Portal Governamental';
        try {
          host = new URL(urlCanonica).hostname.replace(/^www\./, '');
        } catch {
          // mantém fallback
        }

        const ehPdf = /\.pdf(?:$|[?#])/i.test(urlCanonica);
        candidatos.push({
          url: urlCanonica,
          urlCanonica,
          fonteTipo: 'boolean_tavily',
          portalId: 'tavily-booleano',
          portalNome: 'Busca Booleana (Tavily)',
          orgao: host,
          eixoPortal: q.eixo,
          tituloInferido: item.title.trim() || urlCanonica,
          trechoContexto: item.content.trim().slice(0, 450),
          pdfUrlDireta: ehPdf ? urlCanonica : undefined,
          scorePreFetch: ehPdf ? 75 : 55,
          idSugerido: gerarIdEditalDeterministico('tavily', urlCanonica),
        });
      }
    } catch {
      // Degradação silenciosa caso a API falhe ou atinja rate-limit
    }
  }

  return candidatos;
}
