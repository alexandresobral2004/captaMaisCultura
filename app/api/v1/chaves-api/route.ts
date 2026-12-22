import { NextRequest, NextResponse } from 'next/server';
import { successResponse, handleApiError } from '@/lib/api/responses';
import { CriarChaveApiSchema } from '@/lib/api/validators';
import { gerarChaveApi, gerarSegredoWebhook, hashChaveApi, paraChaveApiPublica } from '@/lib/api/chave-api';
import { inserirChaveApi, listarChavesApi } from '@/lib/database/repositories/chave-api.repository';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const chaves = await listarChavesApi();
    return NextResponse.json(successResponse(chaves.map(paraChaveApiPublica)));
  } catch (error) {
    return handleApiError(error);
  }
}

/** Devolve a chave e o segredo do webhook em texto. Só esta resposta os mostra: depois fica só o hash. */
export async function POST(request: NextRequest) {
  try {
    const body = CriarChaveApiSchema.parse(await request.json());
    const chave = gerarChaveApi();
    const webhookUrl = body.webhookUrl || null;
    const webhookSegredo = webhookUrl ? gerarSegredoWebhook() : null;

    const linha = await inserirChaveApi({
      id: crypto.randomUUID(),
      nome: body.nome,
      hash: hashChaveApi(chave),
      prefixo: chave.slice(0, 12),
      webhookUrl,
      webhookSegredo,
      ativa: true,
      criadaEm: new Date().toISOString(),
    });

    return NextResponse.json(
      successResponse({ ...paraChaveApiPublica(linha), chave, webhookSegredo }),
      { status: 201 }
    );
  } catch (error) {
    return handleApiError(error, undefined, 400);
  }
}
