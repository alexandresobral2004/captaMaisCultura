/**
 * Lê os padrões ativos para o reconhecimento, com cache curto. Nunca lança: sem padrões ou com erro, devolve [].
 */
import { eq } from 'drizzle-orm';
import { db } from '../../database/db';
import { padroesEdital } from '../../database/schema';
import { paraRegras } from './repositorio';
import type { PadraoAtivo } from './casar';

const TTL_MS = 5 * 60 * 1000;

let cache: { em: number; padroes: PadraoAtivo[] } | null = null;

export async function carregarPadroesAtivos(agora: number = Date.now()): Promise<PadraoAtivo[]> {
  if (cache && agora - cache.em < TTL_MS) return cache.padroes;
  try {
    const linhas = await db.select().from(padroesEdital).where(eq(padroesEdital.ativo, true));
    const padroes: PadraoAtivo[] = linhas.map((linha: typeof padroesEdital.$inferSelect) => ({
      id: linha.id,
      origem: linha.origem === 'semente' ? 'semente' : linha.origem === 'manual' ? 'manual' : 'gerado',
      // Modo desconhecido vindo do banco vira observar: nunca aplica por engano
      modo: linha.modo === 'aplicar' ? 'aplicar' : 'observar',
      acertos: linha.acertos,
      orgao: linha.orgao,
      dominio: linha.dominio,
      regras: paraRegras(linha),
    }));
    cache = { em: agora, padroes };
    return padroes;
  } catch (erro) {
    console.warn('[padroes] não foi possível carregar os padrões ativos; reconhecimento desligado nesta busca:', erro);
    return [];
  }
}
