/**
 * CLI de Calibração Offline do Motor Fail-Fast com Golden Dataset e Métrica F_0.5 (Regra 15).
 * Execução: npx tsx scripts/calibrar-failfast.ts
 */
import fs from 'fs';
import path from 'path';
import { avaliarAmostraOfflineFailFast } from '../lib/busca-failfast';
import {
  calcularMetricasF05,
  calibrarMelhorTau,
  type AmostraAvaliada,
} from '../lib/busca-failfast/fase7-governance/avaliador-f05';

interface ItemGoldenManifest {
  id: string;
  descricao: string;
  esperadoEditalValido: boolean;
  url: string;
  titulo: string;
  orgao: string;
  contextoAncora?: string;
  formato: 'pdf' | 'html';
  numPaginasPdf?: number;
  impressoDeNavegador?: boolean;
  eixoPortal?: 'auto' | 'Cultura' | 'Pesquisa';
  texto: string;
}

function main() {
  const manifestPath = path.join(
    process.cwd(),
    '__tests__',
    'fixtures',
    'golden-dataset',
    'manifest.json',
  );
  const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    hojeReferenciaIso: string;
    amostras: ItemGoldenManifest[];
  };

  const amostrasAvaliadas: AmostraAvaliada[] = [];
  const amostrasParaCurva: Array<{ id: string; esperadoEditalValido: boolean; score: number }> = [];

  for (const item of raw.amostras) {
    const res = avaliarAmostraOfflineFailFast({
      url: item.url,
      titulo: item.titulo,
      orgao: item.orgao,
      contextoAncora: item.contextoAncora,
      formato: item.formato,
      textoOuHtml: item.texto,
      numPaginasPdf: item.numPaginasPdf,
      impressoDeNavegador: item.impressoDeNavegador,
      eixoPortal: item.eixoPortal,
      config: { hojeIso: raw.hojeReferenciaIso, minPalavrasHtml: 80 },
    });

    const preditoAprovado = res.status === 'aprovado';
    const score = preditoAprovado
      ? (res.avaliacao?.scoreTotal ?? 65)
      : res.status === 'duvida'
        ? (res.avaliacao?.scoreTotal ?? 50)
        : 0;

    amostrasAvaliadas.push({
      id: item.id,
      esperadoEditalValido: item.esperadoEditalValido,
      preditoAprovado,
      scoreObtido: score,
      regraCorte: res.decisao.regra,
    });
    amostrasParaCurva.push({
      id: item.id,
      esperadoEditalValido: item.esperadoEditalValido,
      score,
    });
  }

  const m = calcularMetricasF05(amostrasAvaliadas);
  const { melhor, curva } = calibrarMelhorTau(amostrasParaCurva);

  console.log('\n=== CALIBRAÇÃO FAIL-FAST (GOLDEN DATASET - REGRA 15) ===');
  console.log(
    `VP=${m.vp} | FP=${m.fp} | VN=${m.vn} | FN=${m.fn} | Precisão=${(m.precisao * 100).toFixed(1)}% | Revocação=${(m.revocacao * 100).toFixed(1)}% | F0.5=${(m.f05 * 100).toFixed(1)}%`,
  );
  console.log('\nCurva de Limiar τ:');
  for (const p of curva) {
    console.log(
      `  τ=${p.tau} -> Precisão=${(p.metricas.precisao * 100).toFixed(1)}% | Revocação=${(p.metricas.revocacao * 100).toFixed(1)}% | F0.5=${(p.metricas.f05 * 100).toFixed(1)}%`,
    );
  }
  console.log(`\nMelhor τ sugerido pela métrica F_0.5: τ = ${melhor.tau} (F0.5 = ${(melhor.metricas.f05 * 100).toFixed(1)}%)\n`);
}

main();
