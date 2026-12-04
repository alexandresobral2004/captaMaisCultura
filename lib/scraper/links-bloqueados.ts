/**
 * Bloqueio exato de links marcados como Inválido. Chave = URL normalizada (ver url-bloqueio.ts).
 * Sem FK: o edital pode ser apagado e o bloqueio fica.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../database/db';
import { linksBloqueados } from '../database/schema';
import type { BloqueioPlanejado } from './validacao-edital';
import { normalizarUrlBloqueio } from './url-bloqueio';

/** Grava (ou reativa) os bloqueios. Repetir o mesmo link não duplica: a chave é única. */
export async function bloquearLinks(
  bloqueios: BloqueioPlanejado[],
  criadoPor: string | null,
  agoraIso: string,
): Promise<void> {
  for (const b of bloqueios) {
    const campos = {
      motivo: b.motivo,
      etapaLiberou: b.etapaLiberou,
      diagnostico: JSON.stringify(b.diagnostico),
      sugestao: JSON.stringify(b.sugestao),
      ativo: true,
      atualizadoEm: agoraIso,
    };
    await db
      .insert(linksBloqueados)
      .values({
        chave: b.chave,
        urlOriginal: b.urlOriginal,
        dominio: b.dominio,
        editalId: b.editalId,
        titulo: b.titulo,
        criadoPor,
        criadoEm: agoraIso,
        ...campos,
      })
      .onConflictDoUpdate({ target: linksBloqueados.chave, set: campos });
  }
}

/** Desativa os bloqueios das chaves (usado quando o edital volta a Válido). Mantém a linha para auditoria. */
export async function desbloquearLinks(chaves: string[], agoraIso: string): Promise<void> {
  if (chaves.length === 0) return;
  await db
    .update(linksBloqueados)
    .set({ ativo: false, atualizadoEm: agoraIso })
    .where(inArray(linksBloqueados.chave, chaves));
}

/**
 * Diz se a URL está bloqueada. Nunca lança: se a consulta falhar (ex.: tabela ainda não existe),
 * avisa no log e devolve false, para não derrubar o job.
 */
export async function linkBloqueado(url: string): Promise<boolean> {
  const chave = normalizarUrlBloqueio(url);
  if (chave === null) return false;
  try {
    const linhas = await db
      .select({ id: linksBloqueados.id })
      .from(linksBloqueados)
      .where(and(eq(linksBloqueados.chave, chave), eq(linksBloqueados.ativo, true)))
      .limit(1);
    return linhas.length > 0;
  } catch (erro) {
    console.warn('[links-bloqueados] consulta falhou; seguindo sem bloqueio:', erro);
    return false;
  }
}
