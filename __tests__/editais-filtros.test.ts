import { describe, it, expect } from 'vitest';
import { filtrarEOrdenarEditais, FILTROS_INICIAIS } from '@/lib/editais/filtros';
import type { Edital } from '@/components/editais/tipos';

const base = { orgao: 'Secretaria', valor: '', dataLimite: '2030-01-01', status: 'aberto', descricao: '', link: '' };
const ed = (o: Partial<Edital> & { id: string; titulo: string }) => ({ ...base, ...o }) as Edital;

const lista = [
  ed({ id: '1', titulo: 'Festival de teatro', categoriaArea: 'Cultura', criadoEm: '2026-01-01' }),
  ed({ id: '2', titulo: 'Bolsa de pesquisa em software', categoriaArea: 'Pesquisa', criadoEm: '2026-03-01' }),
  ed({ id: '3', titulo: 'Edital antigo sem eixo', criadoEm: '2025-01-01' }),
  ed({ id: '4', titulo: 'Descartado', statusAnalise: 'descartado' }),
];

describe('filtrarEOrdenarEditais', () => {
  it('esconde descartados e ordena por mais recentes', () => {
    const r = filtrarEOrdenarEditais(lista, FILTROS_INICIAIS);
    expect(r.map(e => e.id)).toEqual(['2', '1', '3']);
  });

  it('ordena por antigos', () => {
    const r = filtrarEOrdenarEditais(lista, { ...FILTROS_INICIAIS, ordenacao: 'antigos' });
    expect(r.map(e => e.id)).toEqual(['3', '1', '2']);
  });

  it('filtra por eixo e conta edital sem eixo como Cultura', () => {
    const cultura = filtrarEOrdenarEditais(lista, { ...FILTROS_INICIAIS, eixo: 'Cultura' });
    expect(cultura.map(e => e.id).sort()).toEqual(['1', '3']);
    const pesquisa = filtrarEOrdenarEditais(lista, { ...FILTROS_INICIAIS, eixo: 'Pesquisa' });
    expect(pesquisa.map(e => e.id)).toEqual(['2']);
  });

  it('busca por texto no título', () => {
    const r = filtrarEOrdenarEditais(lista, { ...FILTROS_INICIAIS, busca: 'teatro' });
    expect(r.map(e => e.id)).toEqual(['1']);
  });

  it('busca ignora acentos e maiúsculas', () => {
    const comAcento = [ed({ id: 'a', titulo: 'Auxílio à Promoção de Eventos', criadoEm: '2026-01-01' })];
    const r = filtrarEOrdenarEditais(comAcento, { ...FILTROS_INICIAIS, busca: 'auxilio a promocao' });
    expect(r.map(e => e.id)).toEqual(['a']);
  });

  it('busca tolera quebra de linha do PDF no meio da frase', () => {
    const quebrado = [ed({ id: 'q', titulo: 'Chamada ARC 34 2026', conteudoCompleto: 'Eventos Científicos, Tecnológicos e/ou\nde Inovação - ARC' })];
    const r = filtrarEOrdenarEditais(quebrado, { ...FILTROS_INICIAIS, busca: 'tecnologicos e/ou de inovacao' });
    expect(r.map(e => e.id)).toEqual(['q']);
  });

  it('busca encontra termo que só existe no texto completo do PDF', () => {
    const so = [ed({ id: 's', titulo: 'Chamada ARC 34 2026', descricao: 'início', conteudoCompleto: 'ao final do texto aparece Promoção de Eventos' })];
    const r = filtrarEOrdenarEditais(so, { ...FILTROS_INICIAIS, busca: 'promocao de eventos' });
    expect(r.map(e => e.id)).toEqual(['s']);
  });
});

describe('filtrarEOrdenarEditais: validação de edital', () => {
  const comValidacao = [
    ed({ id: 'v1', titulo: 'Válido', validacaoEdital: 'valido' }),
    ed({ id: 'n1', titulo: 'Não avaliado', validacaoEdital: null }),
    ed({ id: 'i1', titulo: 'Inválido', validacaoEdital: 'invalido' }),
  ];

  it('inválido sai da lista padrão; válido e não avaliado continuam', () => {
    const r = filtrarEOrdenarEditais(comValidacao, FILTROS_INICIAIS);
    expect(r.map(e => e.id).sort()).toEqual(['n1', 'v1']);
  });

  it('com "Mostrar inválidos", a lista traz só os inválidos', () => {
    const r = filtrarEOrdenarEditais(comValidacao, { ...FILTROS_INICIAIS, mostrarInvalidos: true });
    expect(r.map(e => e.id)).toEqual(['i1']);
  });
});

describe('filtrarEOrdenarEditais: fora do escopo', () => {
  const comEscopo = [
    ed({ id: 'n1', titulo: 'Normal' }),
    ed({ id: 'f1', titulo: 'Fora do escopo', foraDoEscopo: true }),
    ed({ id: 'i1', titulo: 'Inválido', validacaoEdital: 'invalido' }),
  ];

  it('fora do escopo some da lista padrão', () => {
    const r = filtrarEOrdenarEditais(comEscopo, FILTROS_INICIAIS);
    expect(r.map(e => e.id)).toEqual(['n1']);
  });

  it('fora do escopo gravado como 1 (banco SQLite) também some e aparece com o toggle', () => {
    const comNumero = [
      ed({ id: 'n1', titulo: 'Normal' }),
      ed({ id: 'f1', titulo: 'Fora (1)', foraDoEscopo: 1 as unknown as boolean }),
    ];
    expect(filtrarEOrdenarEditais(comNumero, FILTROS_INICIAIS).map(e => e.id)).toEqual(['n1']);
    expect(filtrarEOrdenarEditais(comNumero, { ...FILTROS_INICIAIS, mostrarInvalidos: true }).map(e => e.id)).toEqual(['f1']);
  });

  it('com "Mostrar inválidos", a lista traz inválidos e fora do escopo, sem os normais', () => {
    const r = filtrarEOrdenarEditais(comEscopo, { ...FILTROS_INICIAIS, mostrarInvalidos: true });
    expect(r.map(e => e.id).sort()).toEqual(['f1', 'i1']);
  });
});
