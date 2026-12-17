import { createHash } from 'crypto';
import { normalizarUrlBloqueio } from '../../scraper/url-bloqueio';

/**
 * Normalização canônica de URLs para a URL Frontier O(1) e para o cache HTTP.
 * Compatível com `normalizarUrlBloqueio()` de `lib/scraper/url-bloqueio.ts`,
 * acrescentando remoção de parâmetros de sessão efêmeros (PHPSESSID, JSESSIONID, etc.).
 */

const PARAMS_EFEMEROS = /^(phpsessid|jsessionid|aspsessionid[a-z]*|sid|session_id|ref|source|_ga|_gl|mc_cid|mc_eid)$/i;

export function normalizarUrlCanonica(url: string, base?: string): string | null {
  let resolvida = url.trim();
  if (!resolvida) return null;

  if (base && !/^https?:\/\//i.test(resolvida)) {
    try {
      resolvida = new URL(resolvida, base).toString();
    } catch {
      return null;
    }
  }

  const baseBloqueio = normalizarUrlBloqueio(resolvida);
  if (!baseBloqueio) return null;

  try {
    const parsed = new URL(baseBloqueio);
    const filtrados = Array.from(parsed.searchParams.entries()).filter(
      ([chave]) => !PARAMS_EFEMEROS.test(chave),
    );
    parsed.search = filtrados.length > 0 ? '?' + new URLSearchParams(filtrados).toString() : '';
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return baseBloqueio;
  }
}

export function hashUrlCanonica(urlCanonica: string): string {
  return createHash('sha256').update(urlCanonica).digest('hex');
}

export function gerarIdEditalDeterministico(prefixoPortal: string, urlCanonica: string): string {
  const slug = prefixoPortal
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'ff';
  return `${slug}-${hashUrlCanonica(urlCanonica).slice(0, 16)}`;
}
