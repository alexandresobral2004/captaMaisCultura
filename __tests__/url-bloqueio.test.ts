import { describe, it, expect } from 'vitest';
import { normalizarUrlBloqueio } from '../lib/scraper/url-bloqueio';

describe('normalizarUrlBloqueio', () => {
  it('trata www, maiúsculas e barra final como a mesma URL', () => {
    const a = normalizarUrlBloqueio('https://WWW.Exemplo.gov.br/Editais/123/');
    const b = normalizarUrlBloqueio('https://exemplo.gov.br/Editais/123');
    expect(a).not.toBeNull();
    expect(a).toBe(b);
  });

  it('remove fragmento e parâmetros de rastreamento', () => {
    const base = normalizarUrlBloqueio('https://exemplo.gov.br/edital.pdf');
    expect(normalizarUrlBloqueio('https://exemplo.gov.br/edital.pdf#topo')).toBe(base);
    expect(normalizarUrlBloqueio('https://exemplo.gov.br/edital.pdf?utm_source=x&fbclid=abc&gclid=1')).toBe(base);
  });

  it('ordena os demais parâmetros, então a ordem não muda a chave', () => {
    const a = normalizarUrlBloqueio('https://exemplo.gov.br/busca?b=2&a=1');
    const b = normalizarUrlBloqueio('https://exemplo.gov.br/busca?a=1&b=2');
    expect(a).toBe(b);
  });

  it('remove porta padrão', () => {
    expect(normalizarUrlBloqueio('https://exemplo.gov.br:443/x')).toBe(normalizarUrlBloqueio('https://exemplo.gov.br/x'));
  });

  it('URLs diferentes geram chaves diferentes', () => {
    expect(normalizarUrlBloqueio('https://exemplo.gov.br/edital-1.pdf'))
      .not.toBe(normalizarUrlBloqueio('https://exemplo.gov.br/edital-2.pdf'));
    expect(normalizarUrlBloqueio('https://exemplo.gov.br/busca?id=1'))
      .not.toBe(normalizarUrlBloqueio('https://exemplo.gov.br/busca?id=2'));
  });

  it('URL inválida devolve null', () => {
    expect(normalizarUrlBloqueio('não é url')).toBeNull();
    expect(normalizarUrlBloqueio('')).toBeNull();
  });
});
