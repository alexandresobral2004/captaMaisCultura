import * as cheerio from 'cheerio';

/**
 * Fase 4 - Regra 6: Remoção de Boilerplate HTML inspirada no algoritmo jusText / Trafilatura.
 * Segmenta o DOM em blocos textuais, mede densidade de links (linkDensity) e densidade
 * de stopwords PT-BR (stopwordDensity), aplica suavização contextual e descarta menus,
 * rodapés, sidebars e caixas "Leia também" / "Notícias relacionadas".
 *
 * Também extrai links internos para PDFs de edital presentes no corpo principal (1-hop),
 * permitindo ao pipeline baixar o PDF oficial quando a página HTML é uma landing page do edital.
 */

const STOPWORDS_PT_BR = new Set([
  'a', 'ao', 'aos', 'as', 'ate', 'com', 'como', 'da', 'das', 'de', 'do', 'dos',
  'e', 'em', 'entre', 'era', 'essa', 'esse', 'esta', 'este', 'foi', 'foram',
  'ha', 'isso', 'isto', 'ja', 'mais', 'mas', 'na', 'nas', 'nao', 'no', 'nos',
  'o', 'os', 'ou', 'para', 'pela', 'pelas', 'pelo', 'pelos', 'por', 'qual',
  'quando', 'que', 'quem', 'se', 'sem', 'ser', 'sera', 'serao', 'seu', 'seus',
  'so', 'sobre', 'sua', 'suas', 'sao', 'tambem', 'tem', 'ter', 'todo', 'todos',
  'um', 'uma', 'umas', 'uns',
]);

const SELETORES_BOILERPLATE = [
  'script',
  'style',
  'noscript',
  'svg',
  'iframe',
  'nav',
  'header',
  'footer',
  'aside',
  'form',
  'button',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[role="complementary"]',
  '[aria-hidden="true"]',
  '.breadcrumb',
  '.breadcrumbs',
  '.menu',
  '.navbar',
  '.sidebar',
  '.share',
  '.social',
  '.comments',
  '.related',
  '.related-posts',
  '.leia-tambem',
  '.veja-tambem',
  '.cookie',
  '.cookies',
].join(', ');

type ClasseBloco = 'good' | 'neargood' | 'heading' | 'bad';

interface BlocoAnalisado {
  texto: string;
  ehHeading: boolean;
  classe: ClasseBloco;
}

function normalizarPalavra(p: string): string {
  return p
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function contarPalavrasTexto(texto: string): number {
  const m = texto.trim().match(/[A-Za-zÀ-ÖØ-öø-ÿ0-9]+/g);
  return m ? m.length : 0;
}

function classificarBloco(
  texto: string,
  charsEmLinks: number,
  ehHeading: boolean,
): ClasseBloco {
  const totalChars = texto.length;
  if (totalChars < 12 && !ehHeading) return 'bad';

  const linkDensity = totalChars > 0 ? charsEmLinks / totalChars : 1;
  if (linkDensity > 0.50) return 'bad';

  const palavras = texto.match(/[A-Za-zÀ-ÖØ-öø-ÿ0-9]+/g) ?? [];
  if (ehHeading) {
    return palavras.length >= 2 && linkDensity <= 0.35 ? 'heading' : 'bad';
  }

  if (palavras.length < 4) return 'bad';

  let stopwords = 0;
  for (const p of palavras) {
    if (STOPWORDS_PT_BR.has(normalizarPalavra(p))) stopwords += 1;
  }
  const stopwordDensity = stopwords / palavras.length;

  if (linkDensity <= 0.30 && stopwordDensity >= 0.18 && palavras.length >= 8) {
    return 'good';
  }
  if (linkDensity <= 0.38 && (stopwordDensity >= 0.12 || palavras.length >= 6)) {
    return 'neargood';
  }
  return 'bad';
}

export interface ResultadoExtracaoHtml {
  tituloPagina: string;
  textoLimpo: string;
  totalPalavras: number;
  linksPdfInternos: Array<{ url: string; textoAncora: string; contextoPai: string }>;
}

export function extrairConteudoPrincipalHtml(
  html: string,
  urlBase: string,
): ResultadoExtracaoHtml {
  const $ = cheerio.load(html);
  const tituloPagina =
    $('meta[property="og:title"]').attr('content')?.trim() ||
    $('h1').first().text().replace(/\s+/g, ' ').trim() ||
    $('title').first().text().replace(/\s+/g, ' ').trim() ||
    '';

  // Remove elementos estruturais de ruído antes de coletar links ou blocos
  $(SELETORES_BOILERPLATE).remove();

  // Coleta links internos para PDFs antes de linearizar os blocos
  const linksPdfInternos: Array<{ url: string; textoAncora: string; contextoPai: string }> = [];
  const vistosPdf = new Set<string>();

  $('a[href]').each((_, el) => {
    const href = ($(el).attr('href') || '').trim();
    if (!href) return;
    const textoAncora = $(el).text().replace(/\s+/g, ' ').trim();
    const parecePdf =
      /\.pdf(?:$|[?#])/i.test(href) ||
      (/\b(edital|chamada|regulamento|documento|anexo|baixar|download)\b/i.test(textoAncora) &&
        /\b(pdf|download|arquivo|anexo|midia|uploads)\b/i.test(href));
    if (!parecePdf) return;

    let urlAbsoluta: string;
    try {
      urlAbsoluta = new URL(href, urlBase).toString();
    } catch {
      return;
    }
    if (!/^https?:\/\//i.test(urlAbsoluta) || vistosPdf.has(urlAbsoluta)) return;
    vistosPdf.add(urlAbsoluta);

    const pai = $(el).closest('tr, li, article, p, div');
    const contextoPai = (pai.length ? pai.text() : textoAncora)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 320);

    linksPdfInternos.push({ url: urlAbsoluta, textoAncora, contextoPai });
  });

  // Escolhe raiz semântica se existir, senão usa body
  const raiz = $('main, article, [role="main"], #content, .content, .entry-content').first();
  const escopo = raiz.length > 0 ? raiz : $('body');

  const blocos: BlocoAnalisado[] = [];
  const seletoresBloco = 'h1, h2, h3, h4, p, li, td, th, blockquote, pre, dd, dt, div';

  escopo.find(seletoresBloco).each((_, el) => {
    const tag = (el.tagName || '').toLowerCase();
    // Para <div>, só considera blocos-folha sem outros parágrafos/listas aninhados
    if (tag === 'div' && $(el).find('p, li, table, h1, h2, h3, h4, div').length > 0) {
      return;
    }

    const texto = $(el).text().replace(/\s+/g, ' ').trim();
    if (!texto) return;

    let charsEmLinks = 0;
    $(el)
      .find('a')
      .each((__, a) => {
        charsEmLinks += $(a).text().replace(/\s+/g, ' ').trim().length;
      });

    const ehHeading = tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4';
    blocos.push({
      texto,
      ehHeading,
      classe: classificarBloco(texto, charsEmLinks, ehHeading),
    });
  });

  // Fallback se o HTML não tinha tags de bloco estruturadas (ex.: texto solto em body)
  if (blocos.length === 0) {
    const textoBruto = escopo.text().replace(/\s+/g, ' ').trim();
    return {
      tituloPagina,
      textoLimpo: textoBruto,
      totalPalavras: contarPalavrasTexto(textoBruto),
      linksPdfInternos,
    };
  }

  // Suavização contextual estilo jusText:
  // - heading seguido de bloco good/neargood vira good
  // - neargood vizinho de pelo menos um good vira good
  const classes = blocos.map((b) => b.classe);
  for (let i = 0; i < classes.length; i++) {
    if (classes[i] === 'heading') {
      const proximoBom = classes[i + 1] === 'good' || classes[i + 1] === 'neargood';
      classes[i] = proximoBom ? 'good' : 'bad';
    }
  }
  for (let i = 0; i < classes.length; i++) {
    if (classes[i] === 'neargood') {
      const antBom = i > 0 && classes[i - 1] === 'good';
      const proxBom = i + 1 < classes.length && classes[i + 1] === 'good';
      classes[i] = antBom || proxBom ? 'good' : 'bad';
    }
  }

  const aprovados: string[] = [];
  const linhasVistas = new Set<string>();
  for (let i = 0; i < blocos.length; i++) {
    if (classes[i] === 'good') {
      const linha = blocos[i].texto;
      if (!linhasVistas.has(linha)) {
        linhasVistas.add(linha);
        aprovados.push(linha);
      }
    }
  }

  const textoLimpo = aprovados.join('\n');
  return {
    tituloPagina,
    textoLimpo,
    totalPalavras: contarPalavrasTexto(textoLimpo),
    linksPdfInternos,
  };
}
