import * as cheerio from 'cheerio';
import { tituloInstitucional } from '../../scraper/validacao-documento';
import { normalizarDataParaIso } from '../fase6-evaluation/validador-temporal';
import type { CandidatoDescoberto, DecisaoCurtoCircuito, TipoFonteDiscovery } from '../tipos';
import { avaliarUrlHeuristica } from './filtro-url';
import { gerarIdEditalDeterministico, normalizarUrlCanonica } from './normalizador-url';

/**
 * Fase 2 - Regra 4: Contexto do Hiperlink (Focused Crawling).
 * Inspeciona o texto âncora de `<a>` e o bloco DOM pai (`<tr>`, `<li>`, `<article>`, `.card`)
 * para barrar resultados finais, homologações, erratas, links de navegação e editais já encerrados
 * antes de gastar qualquer requisição HTTP no link de destino.
 */

const NAVEGACAO_GENERICA =
  /^(?:saiba mais|leia mais|clique aqui|acesse|ver mais|voltar|in[ií]cio|home|menu|pr[oó]xima|anterior|login|entrar|cadastre-se|\d+)$/i;

const VETO_ANCORA_POS_CERTAME =
  /\b(?:resultado\s+final|resultado\s+preliminar|resultado\s+parcial|resultado\s+dos?\s+recursos?|homologa[cç][aã]o|adjudica[cç][aã]o|ata\s+d[aeo]\s+julgamento|ata\s+de\s+registro|extrato\s+de\s+contrato|lista\s+de\s+(?:aprovados|inscritos|classificados)|errata\s*n?[º°o.\d]*|retifica[cç][aã]o|gabarito|manual\s+do\s+usu[aá]rio|perguntas\s+frequentes|faq)\b/i;

const SINAL_POSITIVO_EDITAL =
  /\b(?:edital|chamada\s+p[uú]blica|chamamento\s+p[uú]blico|sele[cç][aã]o\s+p[uú]blica|fomento|pr[eê]mio|bolsas?|subven[cç][aã]o|inscri[cç][oõ]es\s+abertas|oportunidade)\b/i;

const SINAL_ENCERRADO_NO_BLOCO =
  /\b(?:inscri[cç][oõ]es\s+encerradas|prazo\s+encerrado|edital\s+encerrado|status:\s*encerrad[oa]|situa[cç][aã]o:\s*encerrad[oa])\b/i;

export interface EntradaContextoAncora {
  textoAncora: string;
  contextoPai?: string;
  url?: string;
  hojeIso: string;
}

export function avaliarContextoAncora(
  entrada: EntradaContextoAncora,
): { decisao: DecisaoCurtoCircuito; bonusContexto: number; dataDetectada?: string } {
  const ancora = entrada.textoAncora.replace(/\s+/g, ' ').trim();
  const pai = (entrada.contextoPai ?? '').replace(/\s+/g, ' ').trim();
  const combinado = `${ancora} ${pai}`.trim();

  if (!combinado || combinado.length < 4) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase2_frontier',
        regra: 'R4_ANCORA_VAZIA',
        motivo: 'Link sem texto âncora ou contexto descritivo suficiente',
      },
      bonusContexto: 0,
    };
  }

  if (ancora && tituloInstitucional(ancora, entrada.url ?? '')) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase2_frontier',
        regra: 'R4_MENU_INSTITUCIONAL',
        motivo: `Título/âncora é item de menu institucional ou notícia ("${ancora.slice(0, 70)}")`,
      },
      bonusContexto: 0,
    };
  }

  if (NAVEGACAO_GENERICA.test(ancora) && !SINAL_POSITIVO_EDITAL.test(pai)) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase2_frontier',
        regra: 'R4_ANCORA_NAVEGACAO',
        motivo: `Âncora genérica de navegação sem contexto de edital ("${ancora}")`,
      },
      bonusContexto: 0,
    };
  }

  // Se a própria âncora é explicitamente um documento pós-certame/errata, corta na hora
  if (VETO_ANCORA_POS_CERTAME.test(ancora)) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase2_frontier',
        regra: 'R4_ANCORA_POS_CERTAME',
        motivo: `Texto âncora indica documento pós-certame/acessório ("${ancora.slice(0, 70)}")`,
      },
      bonusContexto: 0,
    };
  }

  if (SINAL_ENCERRADO_NO_BLOCO.test(combinado) && !/\bprorrogad[oa]\b/i.test(combinado)) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase2_frontier',
        regra: 'R4_CONTEXTO_ENCERRADO',
        motivo: 'Bloco pai informa explicitamente que as inscrições estão encerradas',
      },
      bonusContexto: 0,
    };
  }

  // Verifica se há prazo explícito no bloco pai ("até DD/MM/AAAA" ou "encerramento: DD/MM/AAAA")
  let dataDetectada: string | undefined;
  const matchPrazo = combinado.match(
    /(?:inscri[cç][oõ]es\s+at[eé]|prazo(?:\s+final)?|encerramento|data\s+limite|submiss[aã]o\s+at[eé])[:\s-]*(\d{1,2}[/. -]\d{1,2}[/. -]20\d{2}|20\d{2}-\d{2}-\d{2})/i,
  );
  if (matchPrazo) {
    const iso = normalizarDataParaIso(matchPrazo[1]);
    if (iso) {
      dataDetectada = iso;
      if (iso < entrada.hojeIso && !/\bprorrogad[oa]\b/i.test(combinado)) {
        return {
          decisao: {
            aprovado: false,
            faseCorte: 'fase2_frontier',
            regra: 'R4_PRAZO_BLOCO_EXPIRADO',
            motivo: `Prazo informado no card/bloco pai já expirou (${iso} < ${entrada.hojeIso})`,
          },
          bonusContexto: 0,
          dataDetectada: iso,
        };
      }
    }
  }

  let bonusContexto = 0;
  if (SINAL_POSITIVO_EDITAL.test(ancora)) bonusContexto += 25;
  else if (SINAL_POSITIVO_EDITAL.test(pai)) bonusContexto += 15;

  if (/\bn[º°o.]?\s*\d{1,4}\s*\/\s*202\d\b/i.test(combinado)) {
    bonusContexto += 15;
  }

  return {
    decisao: { aprovado: true, motivo: 'Contexto âncora/bloco pai compatível com edital aberto' },
    bonusContexto,
    dataDetectada,
  };
}

export function extrairCandidatosDeHtmlIndice(params: {
  html: string;
  urlBase: string;
  portalId: string;
  portalNome: string;
  orgao: string;
  eixoPortal: 'auto' | 'Cultura' | 'Pesquisa';
  fonteTipo?: TipoFonteDiscovery;
  hojeIso: string;
}): CandidatoDescoberto[] {
  const $ = cheerio.load(params.html);
  $('script, style, nav, footer, header, noscript').remove();

  const candidatos: CandidatoDescoberto[] = [];
  const vistos = new Set<string>();

  $('a[href]').each((_, el) => {
    const href = ($(el).attr('href') || '').trim();
    if (!href || href.startsWith('#') || href.startsWith('javascript:') || href.startsWith('mailto:')) {
      return;
    }

    const urlCanonica = normalizarUrlCanonica(href, params.urlBase);
    if (!urlCanonica || vistos.has(urlCanonica)) return;

    // Ignora auto-referência à própria página de índice
    const baseCanonica = normalizarUrlCanonica(params.urlBase);
    if (baseCanonica && urlCanonica === baseCanonica) return;

    const textoAncora =
      $(el).text().replace(/\s+/g, ' ').trim() ||
      ($(el).attr('title') || '').trim() ||
      ($(el).attr('aria-label') || '').trim();

    const blocoPaiEl = $(el).closest('tr, li, article, .card, .views-row, .item, section, p, div');
    const contextoPai = (blocoPaiEl.length > 0 ? blocoPaiEl.text() : textoAncora)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 450);

    // Só coleta da página-índice se URL ou texto/contexto tiver algum indício documental/edital
    const urlHeur = avaliarUrlHeuristica(urlCanonica);
    const temSinal =
      urlHeur.apontaParaPdf ||
      urlHeur.bonusScoreUrl >= 35 ||
      SINAL_POSITIVO_EDITAL.test(textoAncora) ||
      (textoAncora.length >= 15 && SINAL_POSITIVO_EDITAL.test(contextoPai));

    if (!temSinal) return;

    vistos.add(urlCanonica);
    const tituloInferido =
      !NAVEGACAO_GENERICA.test(textoAncora) && textoAncora.length >= 10
        ? textoAncora.slice(0, 220)
        : contextoPai.slice(0, 180);

    candidatos.push({
      url: urlCanonica,
      urlCanonica,
      fonteTipo: params.fonteTipo ?? 'html_index',
      portalId: params.portalId,
      portalNome: params.portalNome,
      orgao: params.orgao,
      eixoPortal: params.eixoPortal,
      tituloInferido,
      trechoContexto: contextoPai,
      pdfUrlDireta: urlHeur.apontaParaPdf ? urlCanonica : undefined,
      scorePreFetch: Math.min(95, urlHeur.bonusScoreUrl),
      idSugerido: gerarIdEditalDeterministico(params.portalId, urlCanonica),
    });
  });

  return candidatos;
}
