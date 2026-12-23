import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { carregarAmostrasValidacao } from '../../lib/busca-failfast/fase7-governance/amostras-validacao';
import { normalizarUrlCanonica } from '../../lib/busca-failfast/fase2-frontier/normalizador-url';
import { normalizarUrlBloqueio } from '../../lib/scraper/url-bloqueio';

describe('bloqueio x canônica', () => {
  it('chave de bloqueio com parâmetro efêmero vira a mesma canônica do link descoberto', () => {
    const chave = normalizarUrlBloqueio('https://x.gov.br/edital?id=1&ref=home#topo')!;
    expect(chave).toContain('ref=home');
    expect(normalizarUrlCanonica(chave)).toBe(normalizarUrlCanonica('https://x.gov.br/edital?id=1'));
  });
});

describe('amostras de validação', () => {
  it('a última validação do mesmo edital vence e linha quebrada é ignorada', async () => {
    const arq = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'amv-')), 'a.jsonl');
    const a = (valido: boolean) => JSON.stringify({ id: 'e1', esperadoEditalValido: valido });
    fs.writeFileSync(arq, `${a(false)}\n{quebrada\n${a(true)}\n`);
    const r = await carregarAmostrasValidacao(arq);
    expect(r).toHaveLength(1);
    expect(r[0].esperadoEditalValido).toBe(true);
  });
});

describe('modelo do scorer', () => {
  it('sem arquivo usa o modelo padrão', async () => {
    const { obterModeloScorer } = await import('../../lib/busca-failfast/fase7-governance/modelo-scorer');
    expect(obterModeloScorer('/nao/existe.json').versao).toBe('1.0');
  });
});

describe('retreino do scorer', () => {
  it('grava o modelo quando passa na trava e o carrega de volta', async () => {
    const { retreinarScorer } = await import('../../lib/busca-failfast/fase7-governance/retreino-scorer');
    const { obterModeloScorer } = await import('../../lib/busca-failfast/fase7-governance/modelo-scorer');
    const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-'));
    const dir = path.join(raiz, '__tests__/fixtures/golden-dataset');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.join(process.cwd(), '__tests__/fixtures/golden-dataset/manifest.json'), path.join(dir, 'manifest.json'));
    const r = await retreinarScorer(raiz);
    expect(r.aplicado).toBe(true);
    expect(obterModeloScorer(path.join(raiz, 'data/treinamento/modelo-regressao.json')).versao).toBe('2.0');
  });
});
