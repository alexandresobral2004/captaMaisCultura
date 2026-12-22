import { NextRequest, NextResponse } from 'next/server';
import { EditalService } from '@/lib/database/services/edital.service';
import { successResponse, errorResponse, handleApiError } from '@/lib/api/responses';
import { bloqueioApiPublica } from '@/lib/api/chave-api';
import { paraEditalPublico } from '@/lib/api/edital-publico';

export const dynamic = 'force-dynamic';

const service = new EditalService();

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const bloqueio = await bloqueioApiPublica(request);
    if (bloqueio) return bloqueio;

    const edital = await service.buscarPublicoPorId(params.id);
    if (!edital) {
      return NextResponse.json(errorResponse('NOT_FOUND', 'Edital não encontrado'), { status: 404 });
    }

    const resposta = NextResponse.json(successResponse(paraEditalPublico(edital)));
    resposta.headers.set('Cache-Control', 'private, max-age=60');
    return resposta;
  } catch (error) {
    return handleApiError(error);
  }
}
