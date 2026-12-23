/**
 * Retreina o scorer com o golden dataset + validações manuais e grava data/treinamento/modelo-regressao.json.
 * Trava de segurança: o modelo novo só substitui o atual se não descartar nenhum edital aberto do golden
 * dataset e pegar pelo menos tantos encerrados quanto o atual (limiar da R16).
 * Rótulo: "inválido" (não é edital aberto) conta como encerrado/descartável.
 */
import fs from 'fs';
import path from 'path';
import { carregarAmostrasValidacao } from './amostras-validacao';
import { obterModeloScorer } from './modelo-scorer';
import {
  calcularProbabilidadeEncerrado,
  calibrarNovoModelo,
  extrairFeatures,
  type ModeloRegressaoLogistica,
} from './scorer-regressao-logistica';

const LIMIAR = Number(process.env.FAILFAST_LIMIAR_SCORER ?? '0.6');

interface AmostraGolden { id: string; esperadoEditalValido: boolean; texto: string }

export interface ResultadoRetreino {
  aplicado: boolean;
  motivo: string;
  amostras: number;
  manuais: number;
  versao: string;
}

function desempenho(modelo: ModeloRegressaoLogistica, amostras: Array<AmostraGolden>, hojeIso: string) {
  let abertosDescartados = 0;
  let encerradosPegos = 0;
  for (const a of amostras) {
    const p = calcularProbabilidadeEncerrado(extrairFeatures({ id: a.id, texto: a.texto, hojeIso }), modelo);
    if (p < LIMIAR) continue;
    if (a.esperadoEditalValido) abertosDescartados += 1;
    else encerradosPegos += 1;
  }
  return { abertosDescartados, encerradosPegos };
}

export async function retreinarScorer(raiz = process.cwd()): Promise<ResultadoRetreino> {
  const golden = JSON.parse(
    fs.readFileSync(path.join(raiz, '__tests__/fixtures/golden-dataset/manifest.json'), 'utf8'),
  ) as { amostras: AmostraGolden[] };
  const hojeIso = new Date().toISOString().slice(0, 10);
  const manuais = await carregarAmostrasValidacao(path.join(raiz, 'data/treinamento/amostras-validacao.jsonl'));
  const todas: AmostraGolden[] = [
    ...golden.amostras,
    ...manuais.filter((m) => !golden.amostras.some((g) => g.id === m.id)),
  ];

  const novo = calibrarNovoModelo(
    todas.map((a) => ({
      id: a.id,
      features: extrairFeatures({ id: a.id, texto: a.texto, hojeIso }),
      esperadoEncerrado: !a.esperadoEditalValido,
      scoreBase: 0,
    })),
  );
  const base = { amostras: todas.length, manuais: manuais.length, versao: novo.versao };

  const arquivo = path.join(raiz, 'data/treinamento/modelo-regressao.json');
  const atual = desempenho(obterModeloScorer(arquivo), golden.amostras, hojeIso);
  const proposto = desempenho(novo, golden.amostras, hojeIso);
  if (proposto.abertosDescartados > 0) {
    return { ...base, aplicado: false, motivo: `modelo novo descartaria ${proposto.abertosDescartados} edital(is) aberto(s) do golden dataset` };
  }
  if (proposto.encerradosPegos < atual.encerradosPegos) {
    return { ...base, aplicado: false, motivo: `modelo novo pega menos encerrados (${proposto.encerradosPegos} < ${atual.encerradosPegos})` };
  }

  fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  fs.writeFileSync(arquivo, JSON.stringify(novo, null, 2));
  return { ...base, aplicado: true, motivo: `golden dataset: ${proposto.encerradosPegos} encerrados pegos, 0 abertos descartados` };
}
