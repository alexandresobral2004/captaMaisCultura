import { NextRequest, NextResponse } from 'next/server';
import { verificarAdmin } from '@/lib/api/auth';
import { paginatedResponse } from '@/lib/api/responses';
import { ListItensBaixadosQuerySchema } from '@/lib/api/validators';
import { listarItensBaixados } from '@/lib/scraper/itens-baixados';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const auth = await verificarAdmin(request);
    if (!auth.ok) {
      return auth.response;
    }

    const { searchParams } = new URL(request.url);
    const entrada = ListItensBaixadosQuerySchema.safeParse({
      page: searchParams.get('page') || undefined,
      limit: searchParams.get('limit') || undefined,
      status: searchParams.get('status') || undefined,
      tipoItem: searchParams.get('tipoItem') || undefined,
      dominio: searchParams.get('dominio') || undefined,
    });
    if (!entrada.success) {
      return NextResponse.json(
        { success: false, error: entrada.error.issues[0]?.message ?? 'Parâmetros inválidos' },
        { status: 400 }
      );
    }

    const { page, limit } = entrada.data;
    const { data, total } = await listarItensBaixados(entrada.data);
    return NextResponse.json(paginatedResponse(data, total, page, limit));
  } catch (error) {
    console.error('[ItensBaixados API] Erro ao listar documentos baixados:', error);
    return NextResponse.json(
      { success: false, error: 'Erro ao listar documentos baixados' },
      { status: 500 }
    );
  }
}
