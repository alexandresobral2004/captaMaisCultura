/**
 * Chave de bloqueio de link. Função pura: sem I/O.
 * Duas URLs com a mesma chave são o mesmo documento, por isso o bloqueio é exato (nunca do domínio inteiro).
 */

const PARAMETROS_DE_RASTREAMENTO = /^(utm_[a-z0-9_]+|fbclid|gclid)$/i;

const PORTA_PADRAO: Record<string, string> = { 'http:': '80', 'https:': '443' };

/** Devolve a forma canônica da URL, ou null quando não é uma URL absoluta http(s). */
export function normalizarUrlBloqueio(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const porta = parsed.port && parsed.port !== PORTA_PADRAO[parsed.protocol] ? `:${parsed.port}` : '';

  const caminho = parsed.pathname.replace(/\/+$/, '');

  const parametros = Array.from(parsed.searchParams.entries())
    .filter(([nome]) => !PARAMETROS_DE_RASTREAMENTO.test(nome))
    .sort(([a, va], [b, vb]) => (a === b ? va.localeCompare(vb) : a.localeCompare(b)));
  const query = parametros.length > 0
    ? '?' + new URLSearchParams(parametros).toString()
    : '';

  return `${parsed.protocol}//${host}${porta}${caminho}${query}`;
}
