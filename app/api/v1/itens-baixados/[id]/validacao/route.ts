import { NextRequest, NextResponse } from 'next/server';
import { verificarAdmin } from '@/lib/api/auth';
import { successResponse } from '@/lib/api/responses';
import { IdItemBaixadoSchema, ValidacaoItemSchema } from '@/lib/api/validators';
import { validarItemBaixado } from '@/lib/scraper/itens-baixados';

export const dynamic = 'force-dynamic';

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await verificarAdmin(request);
    if (!auth.ok) {
      return auth.response;
    }

    const id = IdItemBaixadoSchema.safeParse(params.id);
    if (!id.success) {
      return NextResponse.json(
        { success: false, error: id.error.issues[0]?.message ?? 'Identificador inválido' },
        { status: 400 }
      );
    }

    const corpo = ValidacaoItemSchema.safeParse(await request.json().catch(() => null));
    if (!corpo.success) {
      return NextResponse.json(
        { success: false, error: corpo.error.issues[0]?.message ?? 'Dados inválidos' },
        { status: 400 }
      );
    }

    const item = await validarItemBaixado(id.data, { ...corpo.data, usuarioId: auth.usuario.id });
    if (!item) {
      return NextResponse.json(
        { success: false, error: 'Documento não encontrado' },
        { status: 404 }
      );
    }

    return NextResponse.json(successResponse(item));
  } catch (error) {
    console.error('[ItensBaixados API] Erro ao gravar validação:', error);
    return NextResponse.json(
      { success: false, error: 'Erro ao gravar a validação' },
      { status: 500 }
    );
  }
}
