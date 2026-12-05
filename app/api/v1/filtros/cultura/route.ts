import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { loadCultura, clearLoadersCache, gravarFiltro, sincronizarFiltros } from '@/lib/scraper/filtros/loaders';
import { CulturaSchema, CulturaData } from '@/lib/scraper/filtros/types';

const ListaEnum = z.enum(['termos', 'excluir']);

const BodySchema = z.object({
  lista: ListaEnum,
  termo: z.string().min(1, 'Termo não pode ser vazio').max(200),
});

// Grava no banco (configuracoes), não em arquivo: o arquivo some a cada deploy
async function salvarCultura(data: CulturaData): Promise<void> {
  await gravarFiltro('cultura', data);
}

/** GET — devolve as duas listas de cultura */
export async function GET() {
  try {
    await sincronizarFiltros();
    clearLoadersCache();
    return NextResponse.json({ cultura: loadCultura() });
  } catch (error: any) {
    return NextResponse.json(
      { error: `Falha ao carregar a lista de cultura: ${error.message}` },
      { status: 500 }
    );
  }
}

/** PUT — adiciona um termo a uma das listas */
export async function PUT(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = BodySchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues.map((e) => e.message).join(', ') },
        { status: 400 }
      );
    }

    const { lista, termo } = parsed.data;
    const termoNorm = termo.trim().toLowerCase();

    await sincronizarFiltros();
    clearLoadersCache();
    const cultura = loadCultura();

    if (cultura[lista].map((t) => t.toLowerCase()).includes(termoNorm)) {
      return NextResponse.json(
        { error: `Termo "${termo}" já existe em ${lista}` },
        { status: 409 }
      );
    }

    const novaLista = [...cultura[lista], termoNorm].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const novaCultura = { ...cultura, [lista]: novaLista };

    const validacao = CulturaSchema.safeParse(novaCultura);
    if (!validacao.success) {
      return NextResponse.json({ error: 'Dados inválidos após modificação' }, { status: 500 });
    }

    await salvarCultura(novaCultura);
    clearLoadersCache();

    return NextResponse.json({
      success: true,
      total: novaLista.length,
      message: `Termo "${termoNorm}" adicionado em ${lista}`,
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: `Erro interno: ${error.message}` },
      { status: 500 }
    );
  }
}

/** DELETE — remove um termo de uma das listas */
export async function DELETE(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = BodySchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues.map((e) => e.message).join(', ') },
        { status: 400 }
      );
    }

    const { lista, termo } = parsed.data;
    const termoNorm = termo.trim().toLowerCase();

    await sincronizarFiltros();
    clearLoadersCache();
    const cultura = loadCultura();

    const listaAnterior = cultura[lista];
    const novaLista = listaAnterior.filter((t) => t.toLowerCase() !== termoNorm);

    if (novaLista.length === listaAnterior.length) {
      return NextResponse.json(
        { error: `Termo "${termo}" não encontrado em ${lista}` },
        { status: 404 }
      );
    }

    const novaCultura = { ...cultura, [lista]: novaLista };
    await salvarCultura(novaCultura);
    clearLoadersCache();

    return NextResponse.json({
      success: true,
      total: novaLista.length,
      message: `Termo "${termoNorm}" removido de ${lista}`,
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: `Erro interno: ${error.message}` },
      { status: 500 }
    );
  }
}
