import { desc, eq, isNotNull, and } from 'drizzle-orm';
import { db } from '../db';
import { chavesApi } from '../schema';

export type ChaveApiLinha = typeof chavesApi.$inferSelect;
export type ChaveApiNova = typeof chavesApi.$inferInsert;

export async function inserirChaveApi(valores: ChaveApiNova): Promise<ChaveApiLinha> {
  const [linha] = await db.insert(chavesApi).values(valores).returning();
  return linha;
}

export async function listarChavesApi(): Promise<ChaveApiLinha[]> {
  return db.select().from(chavesApi).orderBy(desc(chavesApi.criadaEm));
}

export async function buscarChaveApiPorId(id: string): Promise<ChaveApiLinha | null> {
  const [linha] = await db.select().from(chavesApi).where(eq(chavesApi.id, id)).limit(1);
  return linha ?? null;
}

export async function buscarChaveApiPorHash(hash: string): Promise<ChaveApiLinha | null> {
  const [linha] = await db.select().from(chavesApi).where(eq(chavesApi.hash, hash)).limit(1);
  return linha ?? null;
}

export async function atualizarChaveApi(id: string, valores: Partial<ChaveApiNova>): Promise<ChaveApiLinha | null> {
  const [linha] = await db.update(chavesApi).set(valores).where(eq(chavesApi.id, id)).returning();
  return linha ?? null;
}

export async function registrarUsoChaveApi(id: string, em: string): Promise<void> {
  await db.update(chavesApi).set({ ultimoUsoEm: em }).where(eq(chavesApi.id, id));
}

/** Chaves que recebem webhook: ativas, não reveladas e com URL cadastrada. */
export async function listarChavesApiComWebhook(): Promise<ChaveApiLinha[]> {
  return db
    .select()
    .from(chavesApi)
    .where(and(eq(chavesApi.ativa, true), isNotNull(chavesApi.webhookUrl), isNotNull(chavesApi.webhookSegredo)));
}
