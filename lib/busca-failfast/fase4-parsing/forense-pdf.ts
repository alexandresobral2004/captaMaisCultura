import type { MetadadosForensePdf } from '../tipos';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const pdfParseMod = require('pdf-parse');

/**
 * Fase 4 - Regra 7: Forense de Metadados e Camada de Texto de PDF.
 * Usa `pdf-parse` v2 localmente (custo R$ 0,00) para extrair número de páginas,
 * metadados XMP/Info (`Creator`, `Producer`, `Title`), detectar PDFs impressos de
 * páginas web (Chrome / wkhtmltopdf) e identificar PDFs escaneados sem camada de texto
 * (`charsAlfanumPorPagina < 120`) para encaminhamento controlado ao OCR.
 */

const PRODUTORES_NAVEGADOR_WEB =
  /\b(chrome|chromium|headlesschrome|wkhtmltopdf|weasyprint|mozilla|firefox|safari|skia\/pdf|print to pdf|microsoft:\s*print to pdf)\b/i;

const SINAIS_IMPRESSAO_NOTICIA =
  /\b(leia tamb[eé]m|compartilhe|publicado em\s+\d{1,2}\/\d{1,2}\/\d{4}\s+\d{1,2}h|not[ií]cias relacionadas|coment[aá]rios|todos os direitos reservados)\b/i;

export const LIMIAR_CHARS_ALFANUM_POR_PAGINA_OCR = 120;

export function temMagicBytesPdf(buffer: Buffer): boolean {
  if (!buffer || buffer.length < 5) return false;
  // Permite até 16 bytes iniciais de whitespace antes de %PDF-
  const cabecalho = buffer.subarray(0, Math.min(buffer.length, 24)).toString('latin1');
  return cabecalho.includes('%PDF-');
}

export function contarAlfanumericos(texto: string): number {
  const m = texto.match(/[A-Za-zÀ-ÖØ-öø-ÿ0-9]/g);
  return m ? m.length : 0;
}

export interface ResultadoForensePdfLocal {
  texto: string;
  forense: MetadadosForensePdf;
}

export async function extrairForensePdfLocal(buffer: Buffer): Promise<ResultadoForensePdfLocal> {
  if (!temMagicBytesPdf(buffer)) {
    throw new Error('Buffer não possui assinatura mágica %PDF-');
  }

  const PDFParseClass = pdfParseMod.PDFParse || pdfParseMod.default?.PDFParse;
  if (!PDFParseClass) {
    throw new Error('Classe PDFParse não encontrada no módulo pdf-parse');
  }

  const parser = new PDFParseClass({ data: new Uint8Array(buffer) });
  try {
    const resTexto = await parser.getText();
    let creator: string | undefined;
    let producer: string | undefined;
    let title: string | undefined;
    let totalInfoPages: number | undefined;

    if (typeof parser.getInfo === 'function') {
      try {
        const resInfo = await parser.getInfo();
        totalInfoPages = typeof resInfo?.total === 'number' ? resInfo.total : undefined;
        const info = resInfo?.info ?? {};
        if (typeof info.Creator === 'string') creator = info.Creator.trim();
        if (typeof info.Producer === 'string') producer = info.Producer.trim();
        if (typeof info.Title === 'string') title = info.Title.trim();
      } catch {
        // Metadados opcionais corrompidos não derrubam a extração de texto
      }
    }

    const texto = String(resTexto?.text ?? '').trim();
    const numPaginas =
      (typeof resTexto?.total === 'number' && resTexto.total > 0
        ? resTexto.total
        : Array.isArray(resTexto?.pages) && resTexto.pages.length > 0
          ? resTexto.pages.length
          : totalInfoPages) ?? 1;

    const charsAlfanum = contarAlfanumericos(texto);
    const charsAlfanumPorPagina = numPaginas > 0 ? charsAlfanum / numPaginas : 0;
    const escaneadoSemTexto = charsAlfanumPorPagina < LIMIAR_CHARS_ALFANUM_POR_PAGINA_OCR;

    const fonteProdutor = `${creator ?? ''} ${producer ?? ''}`;
    const geradoPorBrowser = PRODUTORES_NAVEGADOR_WEB.test(fonteProdutor);
    const impressoDeNavegador =
      geradoPorBrowser && SINAIS_IMPRESSAO_NOTICIA.test(texto.slice(0, 4000));

    return {
      texto,
      forense: {
        numPaginas,
        creator,
        producer,
        title,
        charsAlfanumPorPagina,
        impressoDeNavegador,
        escaneadoSemTexto,
        ocrUtilizado: false,
        ocrIndisponivel: false,
      },
    };
  } finally {
    await parser.destroy?.();
  }
}
