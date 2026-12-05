import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../database/db';
import { itensBaixados } from '../database/schema';
import type { DetalhesTipoItem } from './pipeline-logger';
import type { TipoItem } from './tipo-item';

export type StatusValidacaoItem = 'pendente' | 'valido' | 'invalido';
export type FiltroStatusItem = StatusValidacaoItem | 'todos';

type LinhaItemBaixado = typeof itensBaixados.$inferSelect;

/** Item como a API devolve: palavras_chave já é lista. */
export type ItemBaixado = Omit<LinhaItemBaixado, 'palavrasChave'> & { palavrasChave: string[] };

export interface FiltroItensBaixados {
  status: FiltroStatusItem;
  tipoItem?: TipoItem;
  dominio?: string;
  page: number;
  limit: number;
}

export interface EntradaValidacaoItem {
  status: 'valido' | 'invalido';
  motivo?: string;
  usuarioId: string;
}

/** Lê palavras_chave (texto JSON). Valor ausente ou inválido vira lista vazia. */
export function lerPalavrasChave(valor: string | null): string[] {
  if (!valor) return [];
  try {
    const dados: unknown = JSON.parse(valor);
    return Array.isArray(dados) && dados.every((p): p is string => typeof p === 'string') ? dados : [];
  } catch {
    return [];
  }
}

/** Regra pura da validação: válido zera o motivo; inválido guarda o motivo aparado (ou null). */
export function montarValidacao(entrada: EntradaValidacaoItem, agoraIso: string) {
  const motivoValidacao = entrada.status === 'invalido' ? (entrada.motivo?.trim() || null) : null;
  return {
    statusValidacao: entrada.status,
    motivoValidacao,
    validadoPor: entrada.usuarioId,
    validadoEm: agoraIso,
    atualizadoEm: agoraIso,
  };
}

function paraItem(linha: LinhaItemBaixado): ItemBaixado {
  return { ...linha, palavrasChave: lerPalavrasChave(linha.palavrasChave) };
}

/** Lista paginada, mais recente primeiro. Lança erro em falha de banco (a rota responde 500). */
export async function listarItensBaixados(filtro: FiltroItensBaixados): Promise<{ data: ItemBaixado[]; total: number }> {
  const condicoes = [];
  if (filtro.status !== 'todos') condicoes.push(eq(itensBaixados.statusValidacao, filtro.status));
  if (filtro.tipoItem) condicoes.push(eq(itensBaixados.tipoItem, filtro.tipoItem));
  if (filtro.dominio) condicoes.push(eq(itensBaixados.dominio, filtro.dominio));
  const where = condicoes.length > 0 ? and(...condicoes) : undefined;

  const linhas: LinhaItemBaixado[] = await db
    .select()
    .from(itensBaixados)
    .where(where)
    .orderBy(desc(itensBaixados.criadoEm), desc(itensBaixados.id))
    .limit(filtro.limit)
    .offset((filtro.page - 1) * filtro.limit);

  const [contagem]: { total: number }[] = await db
    .select({ total: sql`count(*)`.mapWith(Number) })
    .from(itensBaixados)
    .where(where);

  return { data: linhas.map(paraItem), total: contagem?.total ?? 0 };
}

/** Busca um item pelo id. Lança erro em falha de banco. */
export async function buscarItemBaixado(id: number): Promise<ItemBaixado | null> {
  const linhas: LinhaItemBaixado[] = await db
    .select()
    .from(itensBaixados)
    .where(eq(itensBaixados.id, id))
    .limit(1);
  const linha = linhas[0];
  return linha ? paraItem(linha) : null;
}

/**
 * Grava a validação do admin com valores absolutos: repetir a mesma marcação dá o mesmo estado.
 * Devolve o item atualizado ou null se o id não existir.
 */
export async function validarItemBaixado(id: number, entrada: EntradaValidacaoItem): Promise<ItemBaixado | null> {
  await db
    .update(itensBaixados)
    .set(montarValidacao(entrada, new Date().toISOString()))
    .where(eq(itensBaixados.id, id));
  return buscarItemBaixado(id);
}

/** Texto do documento que vai para o banco. Fica fora de DetalhesTipoItem porque esse objeto vai para o log. */
export interface TextoDoItem {
  cabecalho: string | null;
  /** Palavras-chave de edital achadas no texto; gravadas como JSON. */
  palavrasChave: string[];
}

/**
 * Grava ou atualiza o item baixado. Nunca lança erro: falha vira aviso no console, para não derrubar a varredura.
 * Mesmo edital e mesmo arquivo não duplicam: atualizam a classificação e preservam a validação do admin.
 * shortcut: sem hash o conflito não ocorre (NULL não colide), então cada rodada cria uma linha; exigir hash quando todo download tiver um.
 */
export async function registrarItemBaixado(item: DetalhesTipoItem, jobId: string | null, texto?: TextoDoItem): Promise<void> {
  try {
    const agora = new Date().toISOString();
    const classificacao = {
      jobId,
      portal: item.portal,
      titulo: item.titulo,
      urlOrigem: item.urlOrigem,
      urlDocumento: item.urlDocumento,
      dominio: item.dominio,
      fonte: item.fonte,
      formato: item.formato,
      tipoItem: item.tipoItem,
      tipoConfianca: item.tipoConfianca,
      tipoMotivo: item.tipoMotivo,
      tamanhoBytes: item.tamanhoBytes,
      cabecalho: texto?.cabecalho ?? null,
      palavrasChave: texto && texto.palavrasChave.length > 0 ? JSON.stringify(texto.palavrasChave) : null,
      atualizadoEm: agora,
    };
    await db
      .insert(itensBaixados)
      .values({ editalId: item.editalId, hashSha256: item.hashSha256, criadoEm: agora, ...classificacao })
      .onConflictDoUpdate({
        target: [itensBaixados.editalId, itensBaixados.hashSha256],
        set: classificacao,
      });
  } catch (erro) {
    console.warn('[ItensBaixados] Falha ao gravar o item:', erro instanceof Error ? erro.name : 'desconhecido');
  }
}

/**
 * Edital diferente de `editalId` que já gravou este hash de arquivo. Null se não houver,
 * se o hash for vazio ou se a consulta falhar (nesse caso não descarta nada).
 */
export async function editalComMesmoArquivo(hashSha256: string, editalId: string): Promise<string | null> {
  if (!hashSha256) return null;
  try {
    const linhas = await db
      .select({ editalId: itensBaixados.editalId })
      .from(itensBaixados)
      .where(and(eq(itensBaixados.hashSha256, hashSha256), sql`${itensBaixados.editalId} <> ${editalId}`))
      .limit(1);
    return linhas[0]?.editalId ?? null;
  } catch (erro) {
    console.warn('[ItensBaixados] Falha ao checar arquivo repetido:', erro instanceof Error ? erro.name : 'desconhecido');
    return null;
  }
}
