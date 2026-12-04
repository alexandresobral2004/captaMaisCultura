import { describe, it, expect } from 'vitest';
import { gerarPadroes } from '../lib/scraper/padroes/gerador';
import { normalizarOrgao } from '../lib/scraper/padroes/orgao';
import { LIMIARES_PADRAO, type AmostraPadrao } from '../lib/scraper/padroes/tipos';

const DOM = 'cultura.gov.br';

function amostra(over: Partial<AmostraPadrao> & { url: string }): AmostraPadrao {
  return {
    cabecalho: 'edital de chamada publica',
    palavrasChave: [],
    status: 'valido',
    orgao: 'secretaria de cultura',
    dominio: DOM,
    tipoItem: 'edital_pdf',
    ...over,
  };
}

function regexDe(fonte: string | null): RegExp {
  if (!fonte) throw new Error('regex esperada');
  return new RegExp(fonte);
}

describe('gerarPadroes: URL', () => {
  const validas = [
    'https://cultura.gov.br/editais/2025/edital-12.pdf',
    'https://cultura.gov.br/editais/2026/edital-3.pdf',
    'https://cultura.gov.br/editais/2026/edital-41.pdf',
  ].map((url) => amostra({ url }));

  it('gera regex com ano 20\\d\\d e número \\d+ que casa as três válidas', () => {
    const { candidatos } = gerarPadroes(validas);
    expect(candidatos).toHaveLength(1);
    const url = candidatos[0].regexUrl!;
    expect(url).toContain('20\\d\\d');
    expect(url).toContain('\\d+');
    const re = regexDe(url);
    for (const v of validas) expect(re.test(v.url)).toBe(true);
  });

  it('não casa uma notícia do mesmo domínio', () => {
    const { candidatos } = gerarPadroes(validas);
    expect(regexDe(candidatos[0].regexUrl).test('https://cultura.gov.br/noticias/x.html')).toBe(false);
  });
});

describe('gerarPadroes: grupos e limiares', () => {
  it('2 válidos não geram padrão e saem com o motivo "amostras insuficientes"', () => {
    const amostras = [
      amostra({ url: 'https://cultura.gov.br/editais/2025/edital-1.pdf' }),
      amostra({ url: 'https://cultura.gov.br/editais/2025/edital-2.pdf' }),
    ];
    const { candidatos, ignorados } = gerarPadroes(amostras);
    expect(candidatos).toHaveLength(0);
    expect(ignorados).toHaveLength(1);
    expect(ignorados[0].motivo).toBe('amostras insuficientes');
  });

  it('domínios diferentes geram padrões separados', () => {
    const amostras = [
      ...[1, 2, 3].map((n) => amostra({ url: `https://cultura.gov.br/editais/edital-${n}.pdf` })),
      ...[1, 2, 3].map((n) => amostra({ url: `https://fomento.gov.br/chamadas/${n}.pdf`, dominio: 'fomento.gov.br' })),
    ];
    const { candidatos } = gerarPadroes(amostras);
    expect(candidatos.map((c) => c.dominio).sort()).toEqual(['cultura.gov.br', 'fomento.gov.br']);
  });
});

describe('gerarPadroes: cabeçalho', () => {
  const urls = [1, 2, 3, 4, 5].map((n) => `https://cultura.gov.br/editais/edital-${n}.pdf`);

  it('n-grama presente em 80% dos cabeçalhos entra na regex', () => {
    const cabecalhos = ['chamada publica alfa', 'chamada publica beta', 'chamada publica gama', 'chamada publica delta', 'zebra sem relacao'];
    const { candidatos } = gerarPadroes(urls.map((url, i) => amostra({ url, cabecalho: cabecalhos[i] })));
    expect(candidatos[0].regexCabecalho).toContain('chamada publica');
  });

  it('n-grama presente em 40% dos cabeçalhos não entra na regex', () => {
    const cabecalhos = ['chamada publica alfa', 'chamada publica beta', 'chamada publica gama', 'zebra sem relacao', 'zebra outra vez'];
    const { candidatos } = gerarPadroes(urls.map((url, i) => amostra({ url, cabecalho: cabecalhos[i] })));
    expect(candidatos[0].regexCabecalho ?? '').not.toContain('zebra');
  });
});

describe('gerarPadroes: palavras', () => {
  const urls = [1, 2, 3].map((n) => `https://cultura.gov.br/editais/edital-${n}.pdf`);

  it('palavra frequente nos inválidos e ausente nos válidos vira proibida', () => {
    const validas = urls.map((url) => amostra({ url, palavrasChave: ['edital', 'inscricao'] }));
    const invalidas = [1, 2].map((n) =>
      amostra({ url: `https://cultura.gov.br/noticias/nota-${n}.html`, status: 'invalido', palavrasChave: ['gabarito', 'inscricao'] }),
    );
    const { candidatos } = gerarPadroes([...validas, ...invalidas]);
    expect(candidatos[0].palavrasProibidas).toContain('gabarito');
  });

  it('palavra que aparece num válido nunca vira proibida', () => {
    const validas = [
      amostra({ url: urls[0], palavrasChave: ['edital', 'resultado'] }),
      amostra({ url: urls[1], palavrasChave: ['edital'] }),
      amostra({ url: urls[2], palavrasChave: ['edital'] }),
    ];
    const invalidas = [1, 2, 3].map((n) =>
      amostra({ url: `https://cultura.gov.br/noticias/n-${n}.html`, status: 'invalido', palavrasChave: ['resultado'] }),
    );
    const { candidatos } = gerarPadroes([...validas, ...invalidas]);
    expect(candidatos[0].palavrasProibidas).not.toContain('resultado');
  });

  it('palavra presente em todos os válidos vira obrigatória', () => {
    const validas = urls.map((url) => amostra({ url, palavrasChave: ['edital'] }));
    const { candidatos } = gerarPadroes(validas);
    expect(candidatos[0].palavrasObrigatorias).toContain('edital');
  });
});

describe('normalizarOrgao', () => {
  it('minúsculas, sem acento, sem espaços sobrando e com espaço único', () => {
    expect(normalizarOrgao('  Secretaria  de  Cultura ')).toBe('secretaria de cultura');
    expect(normalizarOrgao('Fundação Nacional das Artes')).toBe('fundacao nacional das artes');
  });
});

describe('gerarPadroes: semente (um único válido)', () => {
  const unica = amostra({ url: 'https://cultura.gov.br/editais/2025/edital-12.pdf', cabecalho: 'edital de arte', palavrasChave: ['arte', 'bolsa'] });
  const semente = { ...LIMIARES_PADRAO.gerar, minValidos: 1 };

  it('gera uma semente com origem semente, sem regra de cabeçalho nem de palavras', () => {
    const { candidatos } = gerarPadroes([unica], semente, 'semente');
    expect(candidatos).toHaveLength(1);
    expect(candidatos[0].origem).toBe('semente');
    expect(candidatos[0].regexCabecalho).toBeNull();
    expect(candidatos[0].palavrasObrigatorias).toEqual([]);
  });

  it('a semente casa outra URL do mesmo formato com ano e número diferentes', () => {
    const { candidatos } = gerarPadroes([unica], semente, 'semente');
    const re = regexDe(candidatos[0].regexUrl);
    expect(re.test('https://cultura.gov.br/editais/2026/edital-41.pdf')).toBe(true);
    expect(re.test('https://cultura.gov.br/noticias/2026/nota-41.pdf')).toBe(false);
  });

  it('órgãos diferentes no mesmo domínio geram sementes separadas', () => {
    const outro = amostra({ url: 'https://cultura.gov.br/editais/2025/edital-12.pdf', orgao: 'fundacao nacional das artes' });
    const { candidatos } = gerarPadroes([unica, outro], semente, 'semente');
    expect(candidatos).toHaveLength(2);
    expect(new Set(candidatos.map((c) => c.orgao)).size).toBe(2);
  });
});
