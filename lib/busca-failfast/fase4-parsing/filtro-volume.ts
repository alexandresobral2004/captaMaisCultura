import type { ConfigExecucaoFailFast, DecisaoCurtoCircuito } from '../tipos';

/**
 * Fase 4 - Regra 8: Filtro O(1) de Volume e Estrutura Física.
 * Descarta panfletos/avisos curtos de 1 página ou relatórios anuais/livros (>150 páginas),
 * bem como páginas HTML sem corpo normativo suficiente (<500 palavras) ou dumps gigantes (>80k palavras).
 */

const PALAVRAS_CHAVE_EDITAL = new Set([
  'edital', 'chamada', 'seleção', 'inscrição', 'candidato', 'edital',
  'requisito', 'critério', 'prazo', 'resultado', 'proponente',
]);

export function validarVolumePdf(
  numPaginas: number,
  config: Pick<ConfigExecucaoFailFast, 'minPaginasPdf' | 'maxPaginasPdf'>,
  textoAmostra?: string,
): DecisaoCurtoCircuito {
  // Permite 1 página se contiver palavras-chave de edital (exceção para editais enxutos)
  const minPermitido = textoAmostra ? (temPalavrasChaveEdital(textoAmostra) ? 1 : config.minPaginasPdf) : config.minPaginasPdf;

  if (numPaginas < minPermitido) {
    return {
      aprovado: false,
      faseCorte: 'fase4_parsing',
      regra: 'R8_PDF_MUITO_CURTO',
      motivo: `PDF com apenas ${numPaginas} página(s) (mínimo: ${minPermitido})`,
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

function temPalavrasChaveEdital(texto: string): boolean {
  const normalizado = texto.toLowerCase().split(/\s+/);
  const hitCount = normalizado.filter(p => PALAVRAS_CHAVE_EDITAL.has(p)).length;
  return hitCount >= 2; // Requer pelo menos 2 palavras-chave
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
