import { describe, expect, it } from 'vitest';
import { aplicarPadroesAprendidos } from '../../lib/busca-failfast/fase5-filtering/padroes-aprendidos';
import type { PadraoAtivo } from '../../lib/scraper/padroes/casar';

const padrao = (o: Partial<PadraoAtivo> = {}): PadraoAtivo => ({
  id: 7,
  origem: 'gerado',
  modo: 'aplicar',
  acertos: 0,
  orgao: 'secretaria x',
  dominio: 'x.gov.br',
  regras: { orgao: 'secretaria x', dominio: 'x.gov.br', regexUrl: null, regexCabecalho: null, palavrasObrigatorias: [], palavrasProibidas: ['extrato de contrato'] },
  ...o,
});
const base = { url: 'https://www.x.gov.br/doc.pdf', orgao: 'Secretaria X', texto: 'EXTRATO DE CONTRATO nº 5' };

describe('padrões aprendidos no motor Fail-Fast', () => {
  it('sem padrões aprova', () => {
    expect(aplicarPadroesAprendidos({ ...base, padroes: [] }).decisao.aprovado).toBe(true);
  });
  it('padrão em aplicar com palavra proibida descarta com R17', () => {
    const r = aplicarPadroesAprendidos({ ...base, padroes: [padrao()] });
    expect(r.decisao.aprovado).toBe(false);
    expect(r.decisao.regra).toBe('R17_PADRAO_PALAVRA_PROIBIDA');
  });
  it('padrão em observar só informa', () => {
    const r = aplicarPadroesAprendidos({ ...base, padroes: [padrao({ modo: 'observar' })] });
    expect(r.decisao.aprovado).toBe(true);
    expect(r.observacao).toContain('seria descartado em aplicar');
  });
  it('semente nunca decide', () => {
    expect(aplicarPadroesAprendidos({ ...base, padroes: [padrao({ origem: 'semente' })] }).decisao.aprovado).toBe(true);
  });
  it('padrão de outro órgão ou domínio é ignorado', () => {
    expect(aplicarPadroesAprendidos({ ...base, padroes: [padrao({ orgao: 'outro' })] }).decisao.aprovado).toBe(true);
    expect(aplicarPadroesAprendidos({ ...base, padroes: [padrao({ dominio: 'y.gov.br' })] }).decisao.aprovado).toBe(true);
  });
});
