import { describe, it, expect } from 'vitest';
import { casarPadroes, padraoDecide, type PadraoAtivo } from '../lib/scraper/padroes/casar';

const semente: PadraoAtivo = {
  id: 7,
  origem: 'semente',
  modo: 'observar',
  acertos: 0,
  orgao: 'fundacao nacional das artes',
  dominio: 'cultura.gov.br',
  regras: {
    orgao: 'fundacao nacional das artes',
    dominio: 'cultura.gov.br',
    regexUrl: '^https?://(www\\.)?cultura\\.gov\\.br/editais/20\\d\\d/edital-\\d+\\.pdf$',
    regexCabecalho: null,
    palavrasObrigatorias: [],
    palavrasProibidas: [],
  },
};

describe('casarPadroes (reconhecimento, só registro)', () => {
  it('casa a semente com outro edital do mesmo formato, do mesmo órgão e domínio', () => {
    const achados = casarPadroes(
      { url: 'https://cultura.gov.br/editais/2026/edital-41.pdf', orgao: 'fundacao nacional das artes', dominio: 'cultura.gov.br' },
      [semente],
    );
    expect(achados.map((p) => p.id)).toEqual([7]);
  });

  it('não casa outro órgão no mesmo domínio', () => {
    const achados = casarPadroes(
      { url: 'https://cultura.gov.br/editais/2026/edital-41.pdf', orgao: 'secretaria de cultura', dominio: 'cultura.gov.br' },
      [semente],
    );
    expect(achados).toEqual([]);
  });

  it('não casa URL de outro formato', () => {
    const achados = casarPadroes(
      { url: 'https://cultura.gov.br/noticias/2026/nota-41.pdf', orgao: 'fundacao nacional das artes', dominio: 'cultura.gov.br' },
      [semente],
    );
    expect(achados).toEqual([]);
  });
});

describe('padraoDecide (quem muda a decisão)', () => {
  const base = { id: 1, acertos: 0, orgao: 'o', dominio: 'd.gov.br', regras: semente.regras };

  it('gerado em aplicar decide', () => {
    expect(padraoDecide({ ...base, origem: 'gerado', modo: 'aplicar' })).toBe(true);
  });

  it('gerado em observar não decide', () => {
    expect(padraoDecide({ ...base, origem: 'gerado', modo: 'observar' })).toBe(false);
  });

  it('semente nunca decide, mesmo em aplicar', () => {
    expect(padraoDecide({ ...base, origem: 'semente', modo: 'aplicar' })).toBe(false);
  });
});

describe('casarPadroes ignora www. no domínio', () => {
  it('casa www.x.gov.br com um padrão de x.gov.br', () => {
    const achados = casarPadroes(
      { url: 'https://www.cultura.gov.br/editais/2026/edital-41.pdf', orgao: 'fundacao nacional das artes', dominio: 'www.cultura.gov.br' },
      [semente],
    );
    expect(achados.map((p) => p.id)).toEqual([7]);
  });
});
