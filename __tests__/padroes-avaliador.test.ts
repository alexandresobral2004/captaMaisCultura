import { describe, it, expect } from 'vitest';
import { avaliarPadrao, podeAplicar } from '../lib/scraper/padroes/avaliador';
import type { AmostraPadrao, MetricasPadrao } from '../lib/scraper/padroes/tipos';

const DOM = 'cultura.gov.br';
const ORGAO = 'secretaria de cultura';

function amostra(status: 'valido' | 'invalido', n: number, cabecalho: string, dominio = DOM): AmostraPadrao {
  const pasta = status === 'valido' ? 'editais' : 'noticias';
  return {
    url: `https://${dominio}/${pasta}/item-${status}-${n}.pdf`,
    cabecalho,
    palavrasChave: [],
    status,
    orgao: ORGAO,
    dominio,
    tipoItem: 'edital_pdf',
  };
}

// Padrão: URL dentro de /editais/ e cabeçalho com "chamada publica".
const padrao = {
  orgao: ORGAO,
  dominio: DOM,
  regexUrl: '/editais/',
  regexCabecalho: 'chamada publica',
  palavrasObrigatorias: [] as string[],
  palavrasProibidas: [] as string[],
};

const VALIDA_COM = 'edital de chamada publica';
const VALIDA_SEM = 'edital de outra coisa';
const INVALIDA_COM = 'chamada publica sem edital';
const INVALIDA_SEM = 'nota de imprensa';

describe('avaliarPadrao', () => {
  it('5 válidos e 3 inválidos com resultado conhecido: precisão 1 e recall 0,8', () => {
    const amostras = [
      ...[1, 2, 3, 4].map((n) => amostra('valido', n, VALIDA_COM)),
      amostra('valido', 5, VALIDA_SEM),
      ...[1, 2, 3].map((n) => amostra('invalido', n, INVALIDA_SEM)),
    ];
    const m: MetricasPadrao = avaliarPadrao(padrao, amostras);
    expect(m.amostras).toBe(8);
    expect(m.acertos).toBe(4);
    expect(m.falsosPositivos).toBe(0);
    expect(m.precisao).toBe(1);
    expect(m.recall).toBe(0.8);
    expect(podeAplicar(m)).toBe(false);
  });

  it('usa só as amostras do domínio do padrão', () => {
    const amostras = [
      ...[1, 2, 3, 4].map((n) => amostra('valido', n, VALIDA_COM)),
      amostra('valido', 5, VALIDA_SEM),
      ...[1, 2, 3].map((n) => amostra('invalido', n, INVALIDA_SEM)),
      amostra('valido', 9, VALIDA_COM, 'outro.gov.br'),
    ];
    const m = avaliarPadrao(padrao, amostras);
    expect(m.amostras).toBe(8);
    expect(m.recall).toBe(0.8);
  });

  it('sem nenhuma amostra que casa, precisão é null', () => {
    const m = avaliarPadrao(padrao, [amostra('invalido', 1, INVALIDA_SEM)]);
    expect(m.precisao).toBeNull();
    expect(m.acertos).toBe(0);
  });
});

describe('podeAplicar', () => {
  const dez = Array.from({ length: 10 }, (_, n) => amostra('valido', n, VALIDA_COM));

  it('com 1 falso positivo é falso, mesmo com recall 1', () => {
    // Inválido que casa com URL e cabeçalho: é o falso positivo.
    const falsoPositivo = { ...amostra('invalido', 1, INVALIDA_COM), url: `https://${DOM}/editais/nota-1.pdf` };
    const m = avaliarPadrao(padrao, [...dez, falsoPositivo]);
    expect(m.falsosPositivos).toBe(1);
    expect(m.recall).toBe(1);
    expect(podeAplicar(m)).toBe(false);
  });

  it('com N abaixo do mínimo é falso', () => {
    const m = avaliarPadrao(padrao, [
      ...[1, 2, 3].map((n) => amostra('valido', n, VALIDA_COM)),
      amostra('invalido', 1, INVALIDA_SEM),
    ]);
    expect(m.amostras).toBe(4);
    expect(podeAplicar(m)).toBe(false);
  });

  it('sem nenhum inválido é falso, mesmo com N acima do mínimo', () => {
    const m = avaliarPadrao(padrao, dez.slice(0, 6));
    expect(m.invalidas).toBe(0);
    expect(podeAplicar(m)).toBe(false);
  });

  it('com N suficiente, zero falso positivo e recall 1 é verdadeiro', () => {
    const m = avaliarPadrao(padrao, [...dez.slice(0, 5), amostra('invalido', 1, INVALIDA_SEM)]);
    expect(podeAplicar(m)).toBe(true);
  });
});
