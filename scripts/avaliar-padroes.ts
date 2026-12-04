/**
 * Mede os padrões de padroes_edital contra os itens validados. Mostra precisão, recall e se podem aplicar.
 *
 * Uso:
 *   npx tsx scripts/avaliar-padroes.ts            # só mostra o relatório (padrão, não grava)
 *   npx tsx scripts/avaliar-padroes.ts --aplicar  # grava métricas e avaliado_em
 *
 * Nunca muda modo nem ativo: promover um padrão é decisão separada.
 */
import { avaliarPadrao, podeAplicar } from '../lib/scraper/padroes/avaliador';
import { atualizarMetricas, lerAmostrasValidadas, listarPadroes, paraRegras } from '../lib/scraper/padroes/repositorio';

export interface OpcoesAvaliar {
  aplicar: boolean;
}

export interface ResultadoAvaliar {
  linhas: string[];
  gravados: number;
}

export async function executar({ aplicar }: OpcoesAvaliar): Promise<ResultadoAvaliar> {
  const linhas: string[] = [];
  const { amostras } = await lerAmostrasValidadas();
  const padroes = await listarPadroes();

  linhas.push(`Modo: ${aplicar ? 'APLICAR (grava métricas)' : 'dry-run (não grava)'}`);
  linhas.push(`Padrões: ${padroes.length}; amostras validadas: ${amostras.length}`);

  const agora = new Date().toISOString();
  let gravados = 0;
  for (const linha of padroes) {
    const m = avaliarPadrao(paraRegras(linha), amostras);
    linhas.push(`Padrão #${linha.id} ${linha.dominio} / ${linha.tipoItem} (${linha.origem}, ${linha.modo}, ativo=${linha.ativo ? 1 : 0})`);
    linhas.push(`  métricas: amostras ${m.amostras}, acertos ${m.acertos}, falsos positivos ${m.falsosPositivos}, precisão ${m.precisao ?? '-'}, recall ${m.recall ?? '-'}`);
    linhas.push(`  pode aplicar: ${podeAplicar(m) ? 'sim' : 'não'}`);
    if (aplicar) {
      await atualizarMetricas(linha.id, m, agora);
      gravados++;
    }
  }
  return { linhas, gravados };
}

if (process.argv[1]?.endsWith('avaliar-padroes.ts')) {
  executar({ aplicar: process.argv.includes('--aplicar') })
    .then((r) => console.log(r.linhas.join('\n')))
    .catch((erro) => {
      console.error(erro);
      process.exitCode = 1;
    });
}
