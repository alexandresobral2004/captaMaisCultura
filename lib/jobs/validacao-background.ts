/**
 * Phase 5: Validação automática com Jev em background pós-pipeline.
 * Detecta não-editais que escaparam dos filtros iniciais.
 */

import { validarSeEhEditalComJev } from '../filtros-ti/validador-edital-jev';
import { getEditalsPendentes, saveEdital, type Edital } from '../db/editais-store';
import { temOrcamentoValidacao, reservarChamadaValidacao } from '../filtros-ti/validador-edital-jev';

export async function executarValidacaoAutomatica(
  onProgresso?: (validados: number, total: number) => Promise<void>
): Promise<{ validados: number; invalidos: number }> {
  const resultado = { validados: 0, invalidos: 0 };

  // Busca editais que passaram pelo pipeline mas ainda não foram validados automaticamente
  const candidatos = await getEditalsPendentes();

  for (const edital of candidatos) {
    // Para se não houver orçamento
    if (!temOrcamentoValidacao()) break;
    if (!reservarChamadaValidacao()) break;

    try {
      // Valida com Jev se é realmente um edital
      const validacao = await validarSeEhEditalComJev(edital, edital.conteudoCompleto || '');

      // Atualiza com resultado da validação automática
      edital.validacaoEdital = validacao.ehEdital ? 'valido' : 'invalido';
      edital.validacaoEditalMotivo = `[AUTO-JEV] ${validacao.motivo}`;
      edital.validacaoEditalPor = 'jev-auto';
      edital.validacaoEditalEm = new Date().toISOString();

      if (!validacao.ehEdital) {
        resultado.invalidos++;
      }
      resultado.validados++;

      await saveEdital(edital);

      if (onProgresso) {
        await onProgresso(resultado.validados, candidatos.length);
      }
    } catch (erro) {
      console.warn(`[VALIDAÇÃO AUTOMÁTICA] Erro ao validar ${edital.id}:`, erro instanceof Error ? erro.message : String(erro));
    }
  }

  return resultado;
}
