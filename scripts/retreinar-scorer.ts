/**
 * Recalibra o scorer de regressão logística com o golden dataset + validações manuais.
 * Uso: npx tsx scripts/retreinar-scorer.ts
 * Rótulo: "inválido" (não é edital aberto) conta como encerrado/descartável.
 */
import fs from 'fs';
import path from 'path';
import { carregarAmostrasValidacao } from '../lib/busca-failfast/fase7-governance/amostras-validacao';
import { calibrarNovoModelo, extrairFeatures } from '../lib/busca-failfast/fase7-governance/scorer-regressao-logistica';

async function main() {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), '__tests__/fixtures/golden-dataset/manifest.json'), 'utf8'),
  ) as { hojeReferenciaIso: string; amostras: Array<{ id: string; esperadoEditalValido: boolean; texto: string }> };

  const hojeIso = new Date().toISOString().slice(0, 10);
  const manuais = await carregarAmostrasValidacao();
  const todas = [...manifest.amostras, ...manuais.filter((m) => !manifest.amostras.some((g) => g.id === m.id))];

  const modelo = calibrarNovoModelo(
    todas.map((a) => ({
      id: a.id,
      features: extrairFeatures({ id: a.id, texto: a.texto, hojeIso }),
      esperadoEncerrado: !a.esperadoEditalValido,
      scoreBase: 0,
    })),
  );

  const saida = path.join(process.cwd(), 'data', 'treinamento', 'modelo-regressao.json');
  fs.mkdirSync(path.dirname(saida), { recursive: true });
  fs.writeFileSync(saida, JSON.stringify(modelo, null, 2));
  console.log(`Modelo ${modelo.versao} treinado com ${todas.length} amostras (${manuais.length} manuais) -> ${saida}`);
}

main();
