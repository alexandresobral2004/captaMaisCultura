/**
 * Gera padrões candidatos (URL, cabeçalho, palavras) a partir dos itens validados e mostra as métricas
 * de cada candidato. Os candidatos nascem em modo 'observar' e inativos.
 *
 * Uso:
 *   npx tsx scripts/gerar-padroes.ts            # só mostra o relatório (padrão, não grava)
 *   npx tsx scripts/gerar-padroes.ts --aplicar  # grava os candidatos em padroes_edital
 *
 * Nunca sobrescreve padrão de origem 'manual'. Rodar de novo atualiza o candidato, não duplica.
 */
import { gerarPadroes } from '../lib/scraper/padroes/gerador';
import { avaliarPadrao, podeAplicar } from '../lib/scraper/padroes/avaliador';
import { lerAmostrasValidadas, salvarCandidato } from '../lib/scraper/padroes/repositorio';

export interface OpcoesGerar {
  aplicar: boolean;
}

export interface ResultadoGerar {
  linhas: string[];
  gravados: number;
}

export async function executar({ aplicar }: OpcoesGerar): Promise<ResultadoGerar> {
  const linhas: string[] = [];
  const { amostras, ignoradas } = await lerAmostrasValidadas();
  const { candidatos, ignorados } = gerarPadroes(amostras);

  linhas.push(`Modo: ${aplicar ? 'APLICAR (grava candidatos)' : 'dry-run (não grava)'}`);
  linhas.push(`Amostras validadas: ${amostras.length}; itens ignorados: ${ignoradas.length}`);
  for (const i of ignoradas) linhas.push(`  ignorado item #${i.id}: ${i.motivo}`);

  for (const c of candidatos) {
    const m = avaliarPadrao(c, amostras);
    linhas.push(`Candidato ${c.dominio} / ${c.tipoItem}`);
    linhas.push(`  regex_url: ${c.regexUrl}`);
    linhas.push(`  regex_cabecalho: ${c.regexCabecalho ?? '(nenhuma)'}`);
    linhas.push(`  obrigatórias: ${c.palavrasObrigatorias.join(', ') || '(nenhuma)'}; proibidas: ${c.palavrasProibidas.join(', ') || '(nenhuma)'}`);
    linhas.push(`  métricas: amostras ${m.amostras}, acertos ${m.acertos}, falsos positivos ${m.falsosPositivos}, precisão ${m.precisao ?? '-'}, recall ${m.recall ?? '-'}`);
    linhas.push(`  pode aplicar: ${podeAplicar(m) ? 'sim' : 'não'}`);
  }

  for (const g of ignorados) {
    linhas.push(`Grupo sem padrão ${g.dominio} / ${g.tipoItem} (válidos ${g.validos}, inválidos ${g.invalidos}): ${g.motivo}`);
  }

  let gravados = 0;
  if (aplicar) {
    const agora = new Date().toISOString();
    for (const c of candidatos) {
      await salvarCandidato(c, agora);
      gravados++;
    }
  }
  linhas.push(`Candidatos ${aplicar ? 'gravados' : 'encontrados (não gravados)'}: ${candidatos.length}`);
  return { linhas, gravados };
}

if (process.argv[1]?.endsWith('gerar-padroes.ts')) {
  executar({ aplicar: process.argv.includes('--aplicar') })
    .then((r) => console.log(r.linhas.join('\n')))
    .catch((erro) => {
      console.error(erro);
      process.exitCode = 1;
    });
}
