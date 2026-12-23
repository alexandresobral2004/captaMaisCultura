/** Retreina o scorer sob demanda. Uso: npx tsx scripts/retreinar-scorer.ts (o worker também roda isto aos domingos). */
import { retreinarScorer } from '../lib/busca-failfast/fase7-governance/retreino-scorer';

retreinarScorer().then((r) => {
  console.log(`${r.aplicado ? 'Modelo ' + r.versao + ' aplicado' : 'Modelo mantido'}: ${r.motivo} (${r.amostras} amostras, ${r.manuais} manuais)`);
});
