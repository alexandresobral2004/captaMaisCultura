import { describe, it, expect } from 'vitest';
import { validarRegexSegura } from '../lib/scraper/padroes/regex-segura';

describe('validarRegexSegura', () => {
  it.each([
    ['(a+)+', 'quantificador aninhado'],
    ['(.*)*', 'quantificador aninhado'],
    ['(\\d+)*', 'quantificador aninhado'],
    ['(a+)*', 'quantificador aninhado'],
    ['(a{2,})+', 'quantificador aninhado'],
  ])('recusa %s (%s)', (fonte) => {
    const r = validarRegexSegura(fonte);
    expect(r.ok).toBe(false);
  });

  it('recusa retrovisor', () => {
    expect(validarRegexSegura('(ab)\\1').ok).toBe(false);
  });

  it('aceita barra escapada seguida de dígito (não é retrovisor)', () => {
    expect(validarRegexSegura('^a\\\\1$').ok).toBe(true);
  });

  it('recusa retrovisor nomeado \\k<nome>', () => {
    expect(validarRegexSegura('(?<x>a)\\k<x>').ok).toBe(false);
  });

  it('recusa regex acima de 500 caracteres', () => {
    expect(validarRegexSegura('a'.repeat(501)).ok).toBe(false);
  });

  it('recusa regex que não compila sem lançar erro', () => {
    expect(() => validarRegexSegura('(')).not.toThrow();
    const r = validarRegexSegura('(');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.motivo.length).toBeGreaterThan(0);
  });

  it('aceita regex segura e devolve o objeto compilado', () => {
    const r = validarRegexSegura('^https://x\\.gov/edital-\\d+\\.pdf$');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.regex.test('https://x.gov/edital-12.pdf')).toBe(true);
  });
});
