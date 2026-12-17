import type { ConfigExecucaoFailFast, DecisaoCurtoCircuito } from '../tipos';

/**
 * Fase 4 - Regra 8: Filtro O(1) de Volume e Estrutura Física.
 * Descarta panfletos/avisos curtos de 1 página ou relatórios anuais/livros (>150 páginas),
 * bem como páginas HTML sem corpo normativo suficiente (<500 palavras) ou dumps gigantes (>80k palavras).
 */

export function validarVolumePdf(
  numPaginas: number,
  config: Pick<ConfigExecucaoFailFast, 'minPaginasPdf' | 'maxPaginasPdf'>,
): DecisaoCurtoCircuito {
  if (numPaginas < config.minPaginasPdf) {
    return {
      aprovado: false,
      faseCorte: 'fase4_parsing',
      regra: 'R8_PDF_MUITO_CURTO',
      motivo: `PDF com apenas ${numPaginas} página(s) (mínimo: ${config.minPaginasPdf})`,
    };
  }
  if (numPaginas > config.maxPaginasPdf) {
    return {
      aprovado: false,
      faseCorte: 'fase4_parsing',
      regra: 'R8_PDF_MUITO_EXTENSO',
      motivo: `PDF com ${numPaginas} páginas excede o teto de edital (${config.maxPaginasPdf})`,
    };
  }
  return { aprovado: true, motivo: 'Volume de páginas do PDF dentro da faixa esperada' };
}

export function validarVolumePalavras(
  totalPalavras: number,
  config: Pick<ConfigExecucaoFailFast, 'minPalavrasHtml' | 'maxPalavrasHtml'>,
  rotuloOrigem: 'HTML' | 'PDF' = 'HTML',
): DecisaoCurtoCircuito {
  const min = rotuloOrigem === 'PDF' ? Math.min(200, config.minPalavrasHtml) : config.minPalavrasHtml;
  if (totalPalavras < min) {
    return {
      aprovado: false,
      faseCorte: 'fase4_parsing',
      regra: 'R8_TEXTO_MUITO_CURTO',
      motivo: `${rotuloOrigem} com apenas ${totalPalavras} palavras (mínimo: ${min})`,
    };
  }
  if (totalPalavras > config.maxPalavrasHtml) {
    return {
      aprovado: false,
      faseCorte: 'fase4_parsing',
      regra: 'R8_TEXTO_MUITO_EXTENSO',
      motivo: `${rotuloOrigem} com ${totalPalavras} palavras excede o teto (${config.maxPalavrasHtml})`,
    };
  }
  return { aprovado: true, motivo: 'Volume textual dentro da faixa esperada' };
}
