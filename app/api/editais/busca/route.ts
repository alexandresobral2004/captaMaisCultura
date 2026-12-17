import { NextRequest, NextResponse } from 'next/server';
import { iniciarBuscaManualAsync } from '@/lib/scraper/controle-busca';
import { verificarAdmin } from '@/lib/api/auth';
import { validarMotorBusca } from '@/lib/busca-failfast/seletor-motor';
import type { MotorBusca } from '@/lib/busca-failfast/tipos';

/**
 * Enfileira uma busca manual por novos editais. Não executa a busca: quem faz isso é o worker.
 * Aceita opcionalmente `{ motor?: 'legado' | 'failfast' }` para testar o motor Fail-Fast
 * e voltar ao legado a qualquer momento.
 * 202: enfileirada (o andamento é consultado em /progresso?jobId=...).
 * 409: já há busca ou varredura ativa. 429: limite semanal atingido.
 */
export async function POST(request: NextRequest) {
  const auth = await verificarAdmin(request);
  if (!auth.ok) {
    return auth.response;
  }

  let motorEscolhido: MotorBusca | undefined;
  const body = await request.json().catch(() => null);
  if (body && typeof body === 'object' && 'motor' in body && body.motor !== undefined) {
    const validado = validarMotorBusca((body as { motor: unknown }).motor);
    if (!validado) {
      return NextResponse.json(
        { error: "Parâmetro 'motor' inválido. Valores aceitos: 'legado' ou 'failfast'." },
        { status: 400 }
      );
    }
    motorEscolhido = validado;
  }

  const inicio = motorEscolhido
    ? await iniciarBuscaManualAsync(new Date(), { motor: motorEscolhido })
    : await iniciarBuscaManualAsync();
  if (!inicio.ok) {
    if (inicio.motivo === 'em_andamento') {
      const erro = inicio.situacao.parando
        ? 'A busca anterior ainda está sendo interrompida. Tente de novo em alguns instantes.'
        : 'Já existe uma busca em andamento. Aguarde terminar.';
      return NextResponse.json(
        { error: erro, situacao: inicio.situacao },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: 'Limite de 2 buscas por semana atingido.', situacao: inicio.situacao },
      { status: 429 }
    );
  }

  return NextResponse.json({ jobId: inicio.jobId }, { status: 202 });
}
