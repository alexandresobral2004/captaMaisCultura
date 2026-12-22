/**
 * Carrega o modelo treinado (data/treinamento/modelo-regressao.json, gerado por scripts/retreinar-scorer.ts).
 * Sem arquivo ou com arquivo inválido, usa o modelo padrão. Lê a cada chamada (arquivo pequeno): o projeto proíbe cache em nível de módulo.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { criarModeloPadraoRegressaoLogistica, type ModeloRegressaoLogistica } from './scorer-regressao-logistica';

const ARQUIVO_MODELO = path.join(process.cwd(), 'data', 'treinamento', 'modelo-regressao.json');

export function obterModeloScorer(arquivo = ARQUIVO_MODELO): ModeloRegressaoLogistica {
  try {
    const m = JSON.parse(readFileSync(arquivo, 'utf8')) as ModeloRegressaoLogistica;
    if (typeof m.intercepto !== 'number' || typeof m.pesos !== 'object' || m.pesos === null) throw new Error('modelo inválido');
    return m;
  } catch {
    return criarModeloPadraoRegressaoLogistica();
  }
}
