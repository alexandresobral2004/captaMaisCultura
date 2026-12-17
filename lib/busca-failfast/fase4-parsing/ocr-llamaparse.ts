import { extrairTextoLlamaParse } from '../../scraper/llamaparse-extractor';
import type { ContextoExecucaoFailFast } from '../contexto';
import type { MetadadosForensePdf } from '../tipos';
import { contarAlfanumericos, LIMIAR_CHARS_ALFANUM_POR_PAGINA_OCR } from './forense-pdf';

/**
 * Fase 4 - Regra 7 (Decisão 3): Fila Secundária de OCR via LlamaParse.
 * Acionada exclusivamente quando um PDF válido (2..150 páginas) não possui
 * camada de texto suficiente (`charsAlfanumPorPagina < 120`).
 */

export type ExtratorOcrFn = (buffer: Buffer) => Promise<string>;

export interface ResultadoOcrPdf {
  texto: string;
  forense: MetadadosForensePdf;
}

export async function processarFilaOcrSeNecessario(
  buffer: Buffer,
  textoInicial: string,
  forenseInicial: MetadadosForensePdf,
  ctx: ContextoExecucaoFailFast,
  extratorOcr: ExtratorOcrFn = extrairTextoLlamaParse,
): Promise<ResultadoOcrPdf> {
  if (!forenseInicial.escaneadoSemTexto) {
    return { texto: textoInicial, forense: forenseInicial };
  }

  if (!ctx.reservarCotaOcr()) {
    ctx.telemetria.registrarOcrPendente();
    return {
      texto: textoInicial,
      forense: {
        ...forenseInicial,
        ocrUtilizado: false,
        ocrIndisponivel: true,
      },
    };
  }

  ctx.telemetria.registrarOcrAcionado();
  try {
    const markdown = await extratorOcr(buffer);
    const limpo = markdown.trim();
    const charsPorPag =
      forenseInicial.numPaginas > 0
        ? contarAlfanumericos(limpo) / forenseInicial.numPaginas
        : contarAlfanumericos(limpo);

    if (charsPorPag < LIMIAR_CHARS_ALFANUM_POR_PAGINA_OCR / 2 || limpo.length < 150) {
      ctx.telemetria.registrarOcrPendente();
      return {
        texto: limpo || textoInicial,
        forense: {
          ...forenseInicial,
          charsAlfanumPorPagina: charsPorPag,
          ocrUtilizado: true,
          ocrIndisponivel: true,
        },
      };
    }

    return {
      texto: limpo,
      forense: {
        ...forenseInicial,
        charsAlfanumPorPagina: charsPorPag,
        escaneadoSemTexto: false,
        ocrUtilizado: true,
        ocrIndisponivel: false,
      },
    };
  } catch {
    ctx.telemetria.registrarOcrPendente();
    return {
      texto: textoInicial,
      forense: {
        ...forenseInicial,
        ocrUtilizado: false,
        ocrIndisponivel: true,
      },
    };
  }
}
