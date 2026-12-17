import { eq } from 'drizzle-orm';
import { lerConfiguracao } from '../config/configuracoes';
import type { Consulta } from '../database/consulta';
import { db } from '../database/db';
import { configuracoes } from '../database/schema';
import type { MotorBusca } from './tipos';

/**
 * Seletor Strategy e Feature Flag com Rollback em 1 Passo.
 *
 * Ordem estrita de precedência:
 * 1. Kill-switch `FAILFAST_DESABILITADO=1` (ou `true`) -> sempre `'legado'`
 * 2. Escolha explícita do job (`configuracoes.chave = 'busca.motor.<jobId>'`) -> `'legado' | 'failfast'`
 * 3. Variável de ambiente `MOTOR_BUSCA_EDITAIS=legado` -> `'legado'` (fallback)
 * 4. Padrão -> `'failfast'`
 */

export function failFastEstaDesabilitado(): boolean {
  const v = (process.env.FAILFAST_DESABILITADO ?? '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'sim';
}

export function validarMotorBusca(valor: unknown): MotorBusca | null {
  if (valor === 'legado' || valor === 'failfast') return valor;
  return null;
}

export function resolverMotorBuscaPadrao(): MotorBusca {
  if (failFastEstaDesabilitado()) return 'legado';
  const envMotor = validarMotorBusca((process.env.MOTOR_BUSCA_EDITAIS ?? '').trim().toLowerCase());
  return envMotor ?? 'failfast';
}

export function chaveConfigMotorJob(jobId: string): string {
  return `busca.motor.${jobId}`;
}

export async function gravarMotorBuscaDoJob(
  jobId: string,
  motor: MotorBusca,
  executor: Consulta = db,
): Promise<void> {
  const agora = new Date().toISOString();
  const chave = chaveConfigMotorJob(jobId);
  const valor = JSON.stringify(motor);
  await (executor as any)
    .insert(configuracoes)
    .values({ chave, valor, atualizadoEm: agora })
    .onConflictDoUpdate({
      target: configuracoes.chave,
      set: { valor, atualizadoEm: agora },
    });
}

export async function resolverMotorBuscaParaJob(jobId: string): Promise<MotorBusca> {
  if (failFastEstaDesabilitado()) return 'legado';
  try {
    const salvo = await lerConfiguracao<unknown>(chaveConfigMotorJob(jobId));
    const validado = validarMotorBusca(salvo);
    if (validado) return validado;
  } catch {
    // Se a leitura da configuração falhar, usa o motor padrão do ambiente
  }
  return resolverMotorBuscaPadrao();
}

export async function limparMotorBuscaDoJob(jobId: string): Promise<void> {
  try {
    await db.delete(configuracoes).where(eq(configuracoes.chave, chaveConfigMotorJob(jobId)));
  } catch {
    // Limpeza oportunista
  }
}
