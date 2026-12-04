import { describe, it, expect } from 'vitest';
import { extrairUrlPDF } from '../lib/scraper/pdf-extractor';
import type { PadraoAtivo } from '../lib/scraper/padroes/casar';

const PAGINA = 'https://exemplo.gov.br/chamadas/edital-02-2026';
const TITULO = 'Edital 02/2026 - Programa de Fomento à Cultura';

const pagina = (links: string) => `<html><body>${links}</body></html>`;

describe('escolha do PDF dentro da página do edital', () => {
  it('escolhe o PDF do edital, e não o de resultado que aparece antes na página', async () => {
    const html = pagina(`
      <a href="/docs/resultado-final.pdf">Resultado final</a>
      <a href="/docs/edital-02-2026.pdf">Edital 02/2026</a>`);

    const r = await extrairUrlPDF(html, PAGINA, { titulo: TITULO });

    expect(r.url).toBe('https://exemplo.gov.br/docs/edital-02-2026.pdf');
  });

  it('não devolve PDF de notícia ou comunicado, mesmo quando é o único link', async () => {
    const html = pagina(`<a href="/noticias/comunicado-resultado.pdf">Comunicado</a>`);

    const r = await extrairUrlPDF(html, PAGINA, { titulo: TITULO });

    expect(r.url).toBeNull();
  });

  it('aceita o único PDF da página quando o nome não traz sinal negativo', async () => {
    const html = pagina(`<a href="/arquivos/doc123.pdf">Baixar</a>`);

    const r = await extrairUrlPDF(html, PAGINA, { titulo: TITULO });

    expect(r.url).toBe('https://exemplo.gov.br/arquivos/doc123.pdf');
  });
});

const ORGAO = 'secult';
const padraoSelecao = (over: Partial<PadraoAtivo> = {}): PadraoAtivo => ({
  id: 7,
  origem: 'gerado',
  modo: 'aplicar',
  acertos: 30,
  orgao: ORGAO,
  dominio: 'exemplo.gov.br',
  regras: {
    orgao: ORGAO,
    dominio: 'exemplo.gov.br',
    regexUrl: '/editais/',
    regexCabecalho: null,
    palavrasObrigatorias: [],
    palavrasProibidas: [],
  },
  ...over,
});
const comPadroes = (padroes: PadraoAtivo[]) => ({ titulo: TITULO, padroes, orgao: ORGAO });

// Mesmo texto nos dois links: a diferença de pontos vem só do padrão de URL
const DOIS_EDITAIS = pagina(`
  <a href="/docs/edital-02-2026.pdf">Edital 02/2026</a>
  <a href="/editais/edital-02-2026.pdf">Edital 02/2026</a>`);

describe('bônus e penalidade de padrão na escolha do PDF', () => {
  it('padrão aplicar escolhe o PDF que casa, mesmo que outro tenha mais pontos de título', async () => {
    const html = pagina(`
      <a href="/docs/programa-fomento-cultura.pdf">Programa de Fomento à Cultura</a>
      <a href="/editais/anexo.pdf">Anexo</a>`);

    const r = await extrairUrlPDF(html, PAGINA, comPadroes([padraoSelecao()]));

    expect(r.url).toBe('https://exemplo.gov.br/editais/anexo.pdf');
  });

  it('candidato fora do padrão em aplicar perde para o que casa, com o mesmo texto', async () => {
    const r = await extrairUrlPDF(DOIS_EDITAIS, PAGINA, comPadroes([padraoSelecao()]));

    expect(r.url).toBe('https://exemplo.gov.br/editais/edital-02-2026.pdf');
  });

  it('em observar, a URL escolhida é a de sem padrão e a observação cita o padrão', async () => {
    const semPadrao = await extrairUrlPDF(DOIS_EDITAIS, PAGINA, { titulo: TITULO });
    const r = await extrairUrlPDF(DOIS_EDITAIS, PAGINA, comPadroes([padraoSelecao({ id: 9, modo: 'observar' })]));

    expect(r.url).toBe(semPadrao.url);
    expect(r.url).toBe('https://exemplo.gov.br/docs/edital-02-2026.pdf');
    expect(r.observacao).toContain('padrão #9');
  });

  it('em observar, sem diferença entre a escolha observada e a real, não há observação', async () => {
    const r = await extrairUrlPDF(
      pagina(`<a href="/editais/edital-02-2026.pdf">Edital 02/2026</a>`),
      PAGINA,
      comPadroes([padraoSelecao({ id: 9, modo: 'observar' })]),
    );

    expect(r.url).toBe('https://exemplo.gov.br/editais/edital-02-2026.pdf');
    expect(r.observacao).toBeUndefined();
  });

  it('padrão de outro domínio ou semente não muda a escolha', async () => {
    const outroDominio = padraoSelecao({ dominio: 'outro.gov.br', regras: { ...padraoSelecao().regras, dominio: 'outro.gov.br' } });
    const semente = padraoSelecao({ origem: 'semente' });

    const r1 = await extrairUrlPDF(DOIS_EDITAIS, PAGINA, comPadroes([outroDominio]));
    const r2 = await extrairUrlPDF(DOIS_EDITAIS, PAGINA, comPadroes([semente]));

    expect(r1.url).toBe('https://exemplo.gov.br/docs/edital-02-2026.pdf');
    expect(r2.url).toBe('https://exemplo.gov.br/docs/edital-02-2026.pdf');
    expect(r1.observacao).toBeUndefined();
    expect(r2.observacao).toBeUndefined();
  });

  it('PDF de resultado que casa o padrão continua descartado', async () => {
    const html = pagina(`<a href="/editais/resultado-final.pdf">Resultado final</a>`);

    const r = await extrairUrlPDF(html, PAGINA, comPadroes([padraoSelecao()]));

    expect(r.url).toBeNull();
  });
});
