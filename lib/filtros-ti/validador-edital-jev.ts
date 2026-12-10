/**
 * Valida se um edital que passou pelos filtros é realmente um edital.
 * Detecta casos onde informações genéricas (listas, públicos, chamadas sem conteúdo)
 * escaparam do filtro inicial.
 *
 * Roda em background, fora do pipeline de Phase 1/Phase 2, com orçamento separado.
 */

import type { Edital } from '../db/editais-store';
import { consultarJev, type PerguntaNoul, JevError, jevDisponivel } from '../ai/jev';
import { MAX_CHAMADAS_VALIDACAO_AUTOMATICA } from '../ai/orcamento-ia';

const CONFIANCA_MINIMA = 0.75;

interface EstadoValidacao extends Record<string, unknown> {
  titulo: string;
  descricao: string;
  texto_pdf?: string;
  link: string;
  orgao: string;
}

export interface ResultadoValidacaoJev {
  ehEdital: boolean;
  confianca: number;
  motivo: string;
}

/**
 * Usa Jev para julgar se é realmente um edital (Noul: sim/não).
 * Retorna resultado com confiança e motivo.
 * Se Jev indisponível, retorna positivo (assume válido como fallback).
 */
export async function validarSeEhEditalComJev(edital: Edital, textoExtraido: string): Promise<ResultadoValidacaoJev> {
  if (!jevDisponivel()) {
    return { ehEdital: true, confianca: 1.0, motivo: 'Jev indisponível (fallback: válido)' };
  }

  try {
    const estado: EstadoValidacao = {
      titulo: edital.titulo,
      descricao: edital.descricao || '',
      texto_pdf: textoExtraido?.substring(0, 2000) || '', // primeiros 2k chars do PDF para economizar tokens
      link: edital.link,
      orgao: edital.orgao,
    };

    const pergunta: Record<string, PerguntaNoul> = {
      validacao: {
        type: 'noul',
        instructions: `Avalie se este documento é realmente um EDITAL (chamada pública, licitação, bolsa, prêmio, financiamento ou processo de seleção).

Rejeite (responda NÃO) se for:
- Uma listagem genérica ou página de índice de chamadas
- Conteúdo institucional ou informativo sem chamada específica
- Descrição vaga ou repetida ("clique aqui", "ver mais", "acesso restrito")
- Documento público ou anúncio sem prazos, requisitos ou critérios de seleção
- PDF que é anexo, logo ou página de erro

Aceite (responda SIM) se tiver:
- Prazos de inscrição, encerramento ou limite
- Requisitos, critérios de elegibilidade, termos de participação
- Áreas, tecnologias, perfis ou modalidades específicas
- Instruções de como se inscrever, documentos necessários, como será avaliado
- Orçamento, dotação, recursos ou valor de investimento

Use o título, descrição, PDF e URL para decidir. Texto muito curto ou genérico = mais probabilidade de NÃO.`,
        criteria: {
          true: 'É um edital legítimo com conteúdo específico e critérios claros',
          false: 'Não é um edital; é informação genérica ou fora de escopo',
        },
      },
    };

    const resultado = await consultarJev(estado, pergunta);
    const resposta = resultado.answers.validacao;

    if (resposta.type !== 'noul') {
      return { ehEdital: true, confianca: 1.0, motivo: 'Resposta Jev inesperada (fallback: válido)' };
    }

    // Noul: 0 = não, 1 = sim. Se < 0.75, marca como inválido
    const ehEdital = resposta.noul >= CONFIANCA_MINIMA;
    const motivo = ehEdital
      ? `Validado por Jev (confiança: ${(resposta.noul * 100).toFixed(0)}%)`
      : `Rejeitado por Jev como não-edital (probabilidade não-edital: ${((1 - resposta.noul) * 100).toFixed(0)}%)`;

    return {
      ehEdital,
      confianca: resposta.noul,
      motivo,
    };
  } catch (erro) {
    if (erro instanceof JevError) {
      console.warn(`[VALIDAÇÃO JEV] ${erro.message}; assumindo válido como fallback`);
    } else {
      console.error('[VALIDAÇÃO JEV] Erro inesperado:', erro);
    }
    return { ehEdital: true, confianca: 1.0, motivo: 'Erro ao consultar Jev (fallback: válido)' };
  }
}

// Estado de validação automática em background (orçamento separado)
let validacaoAutoEm: { chamadas: number; limite: number } | null = null;

export function iniciarValidacaoAutomatica(limite: number = MAX_CHAMADAS_VALIDACAO_AUTOMATICA): void {
  validacaoAutoEm = { chamadas: 0, limite };
}

export function encerrarValidacaoAutomatica(): void {
  validacaoAutoEm = null;
}

export function temOrcamentoValidacao(): boolean {
  return validacaoAutoEm ? validacaoAutoEm.chamadas < validacaoAutoEm.limite : false;
}

/** Consome uma chamada do orçamento de validação. Retorna false se limite atingido. */
export function reservarChamadaValidacao(): boolean {
  if (!validacaoAutoEm || validacaoAutoEm.chamadas >= validacaoAutoEm.limite) return false;
  validacaoAutoEm.chamadas++;
  return true;
}
