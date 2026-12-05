import { NextRequest, NextResponse } from 'next/server';
import { pedirCancelamentoBuscaAsync } from '@/lib/scraper/controle-busca';
import { verificarAdmin } from '@/lib/api/auth';

/**
 * Pede a parada de uma busca manual. Busca pendente é encerrada na hora; busca em execução para
 * no próximo portal ou item (o worker confere o pedido).
 * 200: pedido aceito, com `encerrada` (true se já foi encerrada). 400: sem jobId. 404: job não existe.
 * 409: a busca já terminou.
 */
export async function POST(request: NextRequest) {
  const auth = await verificarAdmin(request);
  if (!auth.ok) {
    return auth.response;
  }

  const corpo: unknown = await request.json().catch(() => null);
  const jobId = typeof corpo === 'object' && corpo !== null && 'jobId' in corpo && typeof corpo.jobId === 'string'
    ? corpo.jobId
    : null;
  if (!jobId) {
    return NextResponse.json({ error: 'Informe o jobId da busca.' }, { status: 400 });
  }

  const resultado = await pedirCancelamentoBuscaAsync(jobId);
  if (!resultado.ok) {
    if (resultado.motivo === 'nao_encontrada') {
      return NextResponse.json({ error: 'Busca não encontrada.' }, { status: 404 });
    }
    return NextResponse.json({ error: 'Esta busca já terminou; não há o que parar.' }, { status: 409 });
  }

  return NextResponse.json({ encerrada: resultado.encerrada });
}
