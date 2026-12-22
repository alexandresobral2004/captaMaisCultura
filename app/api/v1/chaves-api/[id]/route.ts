import { NextRequest, NextResponse } from 'next/server';
import { successResponse, errorResponse, handleApiError } from '@/lib/api/responses';
import { AtualizarChaveApiSchema } from '@/lib/api/validators';
import { gerarSegredoWebhook, paraChaveApiPublica } from '@/lib/api/chave-api';
import { atualizarChaveApi, buscarChaveApiPorId } from '@/lib/database/repositories/chave-api.repository';

export const dynamic = 'force-dynamic';

const naoEncontrada = () =>
  NextResponse.json(errorResponse('NOT_FOUND', 'Chave de API não encontrada'), { status: 404 });

/** Liberar ou bloquear (ativa) e editar o webhook. Trocar a URL gera um novo segredo, mostrado uma vez. */
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const atual = await buscarChaveApiPorId(params.id);
    if (!atual) return naoEncontrada();
    if (atual.revogadaEm) {
      return NextResponse.json(errorResponse('CONFLICT', 'Chave revogada não pode ser alterada'), { status: 409 });
    }

    const body = AtualizarChaveApiSchema.parse(await request.json());
    const valores: Partial<{ ativa: boolean; webhookUrl: string | null; webhookSegredo: string | null }> = {};
    let webhookSegredo: string | undefined;

    if (body.ativa !== undefined) valores.ativa = body.ativa;
    if (body.webhookUrl !== undefined) {
      const url = body.webhookUrl || null;
      valores.webhookUrl = url;
      if (!url) {
        valores.webhookSegredo = null;
      } else if (url !== atual.webhookUrl) {
        webhookSegredo = gerarSegredoWebhook();
        valores.webhookSegredo = webhookSegredo;
      }
    }

    const linha = await atualizarChaveApi(params.id, valores);
    if (!linha) return naoEncontrada();
    return NextResponse.json(successResponse({ ...paraChaveApiPublica(linha), webhookSegredo }));
  } catch (error) {
    return handleApiError(error, undefined, 400);
  }
}

/** Revoga a chave: deixa de funcionar de vez. */
export async function DELETE(_request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const linha = await atualizarChaveApi(params.id, { ativa: false, revogadaEm: new Date().toISOString() });
    if (!linha) return naoEncontrada();
    return NextResponse.json(successResponse(paraChaveApiPublica(linha)));
  } catch (error) {
    return handleApiError(error);
  }
}
