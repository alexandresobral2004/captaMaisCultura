/**
 * Única camada com I/O do núcleo de padrões. A entrada (linhas do banco) é validada aqui, na borda:
 * tipo_item conhecido, domínio presente, listas JSON lidas com parse seguro.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../database/db';
import { editais, itensBaixados, padroesEdital } from '../../database/schema';
import { lerPalavrasChave } from '../itens-baixados';
import type { TipoItem } from '../tipo-item';
import type { RegrasAvaliadas } from './avaliador';
import { normalizarOrgao } from './orgao';
import type { AmostraPadrao, MetricasPadrao, PadraoCandidato } from './tipos';

export type LinhaPadrao = typeof padroesEdital.$inferSelect;
type LinhaItemBaixado = typeof itensBaixados.$inferSelect;

/** Mapa tipado: se um tipo novo entrar em TipoItem, o compilador exige a entrada aqui. */
const TIPOS_ITEM: Record<TipoItem, true> = {
  edital_pdf: true,
  edital_html: true,
  chamada_publica: true,
  chamada_submissao: true,
  indefinido: true,
};

export function ehTipoItem(valor: string): valor is TipoItem {
  return Object.hasOwn(TIPOS_ITEM, valor);
}

export interface MotivoIgnorado {
  id: number;
  motivo: string;
}

export interface AmostrasValidadas {
  amostras: AmostraPadrao[];
  ignoradas: MotivoIgnorado[];
}

/**
 * Itens com status valido ou invalido. O órgão vem do edital (itens_baixados não tem órgão).
 * Ignora (com motivo) os que não têm órgão, domínio, URL ou tipo conhecido.
 */
export async function lerAmostrasValidadas(): Promise<AmostrasValidadas> {
  const linhas: { item: LinhaItemBaixado; orgao: string | null }[] = await db
    .select({ item: itensBaixados, orgao: editais.orgao })
    .from(itensBaixados)
    .leftJoin(editais, eq(editais.id, itensBaixados.editalId))
    .where(inArray(itensBaixados.statusValidacao, ['valido', 'invalido']));

  const amostras: AmostraPadrao[] = [];
  const ignoradas: MotivoIgnorado[] = [];
  for (const { item: linha, orgao } of linhas) {
    if (!orgao || !orgao.trim()) {
      ignoradas.push({ id: linha.id, motivo: 'sem órgão no edital' });
      continue;
    }
    if (!linha.dominio) {
      ignoradas.push({ id: linha.id, motivo: 'sem domínio' });
      continue;
    }
    if (!linha.urlDocumento) {
      ignoradas.push({ id: linha.id, motivo: 'sem URL do documento' });
      continue;
    }
    if (!ehTipoItem(linha.tipoItem)) {
      ignoradas.push({ id: linha.id, motivo: `tipo de item desconhecido: ${linha.tipoItem}` });
      continue;
    }
    // A consulta já filtrou valido/invalido; o que não é 'valido' é 'invalido'.
    amostras.push({
      url: linha.urlDocumento,
      cabecalho: linha.cabecalho ?? '',
      palavrasChave: lerPalavrasChave(linha.palavrasChave),
      status: linha.statusValidacao === 'valido' ? 'valido' : 'invalido',
      orgao: normalizarOrgao(orgao),
      dominio: linha.dominio,
      tipoItem: linha.tipoItem,
    });
  }
  return { amostras, ignoradas };
}

export async function listarPadroes(): Promise<LinhaPadrao[]> {
  const linhas: LinhaPadrao[] = await db.select().from(padroesEdital);
  return linhas;
}

/** Regras de uma linha, com as listas JSON já lidas. */
export function paraRegras(linha: LinhaPadrao): RegrasAvaliadas {
  return {
    orgao: linha.orgao,
    dominio: linha.dominio,
    regexUrl: linha.regexUrl,
    regexCabecalho: linha.regexCabecalho,
    palavrasObrigatorias: lerPalavrasChave(linha.palavrasObrigatorias),
    palavrasProibidas: lerPalavrasChave(linha.palavrasProibidas),
  };
}

export type ResultadoSalvar = 'criado' | 'atualizado';

/**
 * Grava um candidato. A chave é (orgao, dominio, tipo_item, origem): nunca toca em padrão 'manual'.
 * Sai sempre em 'observar'. Gerado sai inativo (precisa de avaliação e ativação pelo admin); a semente
 * sai ativa, porque só registra e mostra selo. Zera as métricas ao atualizar.
 */
export async function salvarCandidato(candidato: PadraoCandidato, agoraIso: string): Promise<ResultadoSalvar> {
  const ativo = candidato.origem === 'semente';
  const regras = {
    regexUrl: candidato.regexUrl,
    regexCabecalho: candidato.regexCabecalho,
    palavrasObrigatorias: JSON.stringify(candidato.palavrasObrigatorias),
    palavrasProibidas: JSON.stringify(candidato.palavrasProibidas),
  };

  const existente: Pick<LinhaPadrao, 'id'>[] = await db
    .select({ id: padroesEdital.id })
    .from(padroesEdital)
    .where(and(
      eq(padroesEdital.orgao, candidato.orgao),
      eq(padroesEdital.dominio, candidato.dominio),
      eq(padroesEdital.tipoItem, candidato.tipoItem),
      eq(padroesEdital.origem, candidato.origem),
    ));

  // Semente existente não muda: nem modo, nem ativo, nem regex. Promoção/desativação é ação do admin.
  const atualizarExistente = ativo
    ? { atualizadoEm: agoraIso }
    : {
        ...regras,
        modo: 'observar' as const,
        ativo,
        amostras: 0,
        acertos: 0,
        falsosPositivos: 0,
        recall: null,
        avaliadoEm: null,
        atualizadoEm: agoraIso,
      };

  await db
    .insert(padroesEdital)
    .values({
      orgao: candidato.orgao,
      dominio: candidato.dominio,
      tipoItem: candidato.tipoItem,
      origem: candidato.origem,
      modo: 'observar',
      ativo,
      ...regras,
      criadoEm: agoraIso,
      atualizadoEm: agoraIso,
    })
    .onConflictDoUpdate({
      target: [padroesEdital.orgao, padroesEdital.dominio, padroesEdital.tipoItem, padroesEdital.origem],
      set: atualizarExistente,
    });

  return existente.length > 0 ? 'atualizado' : 'criado';
}

/** Grava as métricas de um padrão. Não mexe em modo nem em ativo. */
export async function atualizarMetricas(id: number, metricas: MetricasPadrao, agoraIso: string): Promise<void> {
  await db
    .update(padroesEdital)
    .set({
      amostras: metricas.amostras,
      acertos: metricas.acertos,
      falsosPositivos: metricas.falsosPositivos,
      recall: metricas.recall,
      avaliadoEm: agoraIso,
      atualizadoEm: agoraIso,
    })
    .where(eq(padroesEdital.id, id));
}
