import { NextRequest, NextResponse } from 'next/server';
import { verificarAdminOuEditor } from '@/lib/api/auth';
import { successResponse } from '@/lib/api/responses';
import { IdEditalSchema, ValidacaoEditalSchema } from '@/lib/api/validators';
import { executarValidacaoEdital } from '@/lib/scraper/validacao-edital-store';

export const dynamic = 'force-dynamic';

/** Marca o edital como Válido ou Inválido. Admin e editor; o leitor só vê o selo (o middleware também barra). */
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await verificarAdminOuEditor(request);
    if (!auth.ok) {
      return auth.response;
    }

    const id = IdEditalSchema.safeParse(params.id);
    if (!id.success) {
      return NextResponse.json(
        { success: false, error: id.error.issues[0]?.message ?? 'Identificador inválido' },
        { status: 400 }
      );
    }

    const corpo = ValidacaoEditalSchema.safeParse(await request.json().catch(() => null));
    if (!corpo.success) {
      return NextResponse.json(
        { success: false, error: corpo.error.issues[0]?.message ?? 'Dados inválidos' },
        { status: 400 }
      );
    }

    const resultado = await executarValidacaoEdital(
      id.data,
      corpo.data.status,
      corpo.data.motivo ?? null,
      auth.usuario.id
    );
    if (!resultado) {
      return NextResponse.json(
        { success: false, error: 'Edital não encontrado' },
        { status: 404 }
      );
    }

    return NextResponse.json(successResponse({
      id: id.data,
      validacaoEdital: corpo.data.status,
      sugestao: resultado.plano.bloqueios[0]?.sugestao ?? null,
      etapaLiberou: resultado.plano.bloqueios[0]?.etapaLiberou ?? null,
    }));
  } catch (error) {
    console.error('[Editais API] Erro ao gravar validação:', error);
    return NextResponse.json(
      { success: false, error: 'Erro ao gravar a validação' },
      { status: 500 }
    );
  }
}
