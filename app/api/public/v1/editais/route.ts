import { NextRequest, NextResponse } from 'next/server';
import { EditalService } from '@/lib/database/services/edital.service';
import { paginatedResponse, handleApiError } from '@/lib/api/responses';
import { ListEditaisPublicoQuerySchema, validateQuery } from '@/lib/api/validators';
import { bloqueioApiPublica } from '@/lib/api/chave-api';
import { paraEditalPublico } from '@/lib/api/edital-publico';

export const dynamic = 'force-dynamic';

const service = new EditalService();

/** Editais abertos, com campos públicos. Autenticação por X-API-Key ou Authorization: Bearer. */
export async function GET(request: NextRequest) {
  try {
    const bloqueio = await bloqueioApiPublica(request);
    if (bloqueio) return bloqueio;

    const { searchParams } = new URL(request.url);
    const query = validateQuery(ListEditaisPublicoQuerySchema, searchParams);

    const resultado = await service.listar({
      page: query.page,
      limit: query.limit,
      orgao: query.orgao,
      areaTematica: query.areaTematica,
      modalidade: query.modalidade,
      atualizadoDesde: query.atualizadoDesde ? new Date(query.atualizadoDesde).toISOString() : undefined,
      publico: true,
    });

    const resposta = NextResponse.json(
      paginatedResponse(resultado.data.map(paraEditalPublico), resultado.total, query.page, query.limit)
    );
    resposta.headers.set('Cache-Control', 'private, max-age=60');
    return resposta;
  } catch (error) {
    return handleApiError(error, undefined, 400);
  }
}
