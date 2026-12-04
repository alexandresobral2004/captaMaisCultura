import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { ehLinkExterno } from '../components/itens-baixados/tipos';
import type { DetalhesTipoItem } from '../lib/scraper/pipeline-logger';

// Banco SQLite temporário, como em itens-baixados.test.ts.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'itens-baixados-api-'));
process.env.DATABASE_PATH = path.join(dir, 'teste.db');
delete process.env.DATABASE_URL;

type Papel = 'admin' | 'editor' | 'leitor';

interface ItemResposta {
  id: number;
  statusValidacao: string;
  motivoValidacao: string | null;
  validadoPor: string | null;
}

interface RespostaLista {
  success: boolean;
  data: ItemResposta[];
  pagination: { total: number; page: number; limit: number; pages: number };
}

interface RespostaErro {
  success: boolean;
  error: string;
}

const base: DetalhesTipoItem = {
  editalId: 'ed-1',
  portal: 'FUNCULTURA',
  titulo: 'Edital 12/2026',
  urlOrigem: 'https://portal.gov/edital-12',
  urlDocumento: 'https://portal.gov/edital-12.pdf',
  dominio: 'portal.gov',
  fonte: 'pdf_link',
  formato: 'pdf',
  formatoSuspeito: false,
  tipoItem: 'edital_pdf',
  tipoConfianca: 0.9,
  tipoMotivo: 'edital "edital 12/2026" (cabecalho)',
  tamanhoBytes: 1234,
  hashSha256: 'hash-a',
};

async function cookieDe(role: Papel): Promise<string> {
  const { assinarToken } = await import('../lib/api/auth');
  const token = await assinarToken(
    JSON.stringify({ id: 'admin-1', nome: 'Teste', email: 't@t.com', role, status: 'ativo', exp: Math.floor(Date.now() / 1000) + 3600 })
  );
  return `usuario_logado=${token}`;
}

describe('API de documentos baixados (SQLite)', () => {
  let listar: typeof import('../app/api/v1/itens-baixados/route');
  let validar: typeof import('../app/api/v1/itens-baixados/[id]/validacao/route');
  let registrarItemBaixado: typeof import('../lib/scraper/itens-baixados').registrarItemBaixado;
  let getRawDb: typeof import('../lib/database/db').getRawDb;

  beforeAll(async () => {
    listar = await import('../app/api/v1/itens-baixados/route');
    validar = await import('../app/api/v1/itens-baixados/[id]/validacao/route');
    ({ registrarItemBaixado } = await import('../lib/scraper/itens-baixados'));
    ({ getRawDb } = await import('../lib/database/db'));
  });

  beforeEach(() => {
    getRawDb().exec('DELETE FROM itens_baixados');
  });

  const pedirLista = (query: string, cookie?: string) =>
    listar.GET(new NextRequest(`http://localhost:3000/api/v1/itens-baixados${query}`, {
      headers: cookie ? { cookie } : {},
    }));

  const idDo = (hash: string): number => {
    return z.object({ id: z.number() }).parse(
      getRawDb().prepare('SELECT id FROM itens_baixados WHERE hash_sha256 = ?').get(hash)
    ).id;
  };

  const marcar = (id: number, corpo: unknown, cookie?: string) =>
    validar.PATCH(
      new NextRequest(`http://localhost:3000/api/v1/itens-baixados/${id}/validacao`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(corpo),
      }),
      { params: { id: String(id) } }
    );

  async function criarTresItens() {
    await registrarItemBaixado({ ...base, hashSha256: 'h1' }, 'job-1');
    await registrarItemBaixado({ ...base, hashSha256: 'h2' }, 'job-1');
    await registrarItemBaixado({ ...base, hashSha256: 'h3' }, 'job-1');
    getRawDb().prepare("UPDATE itens_baixados SET status_validacao = 'valido' WHERE hash_sha256 = 'h3'").run();
  }

  describe('GET /api/v1/itens-baixados', () => {
    it('admin recebe a lista de pendentes com o total correto', async () => {
      await criarTresItens();
      const res = await pedirLista('', await cookieDe('admin'));
      expect(res.status).toBe(200);
      const corpo: RespostaLista = await res.json();
      expect(corpo.data).toHaveLength(2);
      expect(corpo.data.every((i) => i.statusValidacao === 'pendente')).toBe(true);
      expect(corpo.pagination.total).toBe(2);
    });

    it('?status=valido traz só os válidos', async () => {
      await criarTresItens();
      const res = await pedirLista('?status=valido', await cookieDe('admin'));
      const corpo: RespostaLista = await res.json();
      expect(corpo.data).toHaveLength(1);
      expect(corpo.data[0]?.statusValidacao).toBe('valido');
      expect(corpo.pagination.total).toBe(1);
    });

    it('editor e leitor recebem 403', async () => {
      expect((await pedirLista('', await cookieDe('editor'))).status).toBe(403);
      expect((await pedirLista('', await cookieDe('leitor'))).status).toBe(403);
    });

    it('sem sessão recebe 401', async () => {
      expect((await pedirLista('')).status).toBe(401);
    });

    it('status, limit ou tipo inválidos dão 400 com mensagem', async () => {
      const cookie = await cookieDe('admin');
      const comStatusInvalido = await pedirLista('?status=xyz', cookie);
      expect(comStatusInvalido.status).toBe(400);
      const corpo: RespostaErro = await comStatusInvalido.json();
      expect(corpo.error).toBeTruthy();
      expect((await pedirLista('?limit=500', cookie)).status).toBe(400);
      expect((await pedirLista('?tipoItem=qualquer', cookie)).status).toBe(400);
    });
  });

  it('só http e https viram link clicável', () => {
    expect(ehLinkExterno('https://portal.gov/edital.pdf')).toBe(true);
    expect(ehLinkExterno('http://portal.gov/edital')).toBe(true);
    expect(ehLinkExterno('javascript:alert(1)')).toBe(false);
    expect(ehLinkExterno('data:text/html,x')).toBe(false);
    expect(ehLinkExterno(null)).toBe(false);
  });

  describe('middleware', () => {
    it('editor é barrado em /api/v1/itens-baixados mesmo sem a rota checar', async () => {
      const { middleware } = await import('../middleware');
      const res = await middleware(
        new NextRequest('http://localhost:3000/api/v1/itens-baixados', {
          headers: { cookie: await cookieDe('editor') },
        })
      );
      expect(res.status).toBe(403);
    });
  });

  describe('PATCH /api/v1/itens-baixados/[id]/validacao', () => {
    it('admin marca Inválido com motivo e grava o id da sessão', async () => {
      await registrarItemBaixado({ ...base, hashSha256: 'h1' }, 'job-1');
      const res = await marcar(idDo('h1'), { status: 'invalido', motivo: 'notícia' }, await cookieDe('admin'));
      expect(res.status).toBe(200);
      const corpo: { data: ItemResposta } = await res.json();
      expect(corpo.data.statusValidacao).toBe('invalido');
      expect(corpo.data.validadoPor).toBe('admin-1');
      expect(corpo.data.motivoValidacao).toBe('notícia');
    });

    it('repetir a mesma marcação dá 200, mesmo estado e nenhuma linha nova', async () => {
      await registrarItemBaixado({ ...base, hashSha256: 'h1' }, 'job-1');
      const id = idDo('h1');
      const cookie = await cookieDe('admin');
      expect((await marcar(id, { status: 'invalido', motivo: 'notícia' }, cookie)).status).toBe(200);
      const segunda = await marcar(id, { status: 'invalido', motivo: 'notícia' }, cookie);
      expect(segunda.status).toBe(200);
      const linhas = z.array(z.object({ status_validacao: z.string(), motivo_validacao: z.string().nullable() })).parse(
        getRawDb().prepare('SELECT status_validacao, motivo_validacao FROM itens_baixados').all()
      );
      expect(linhas).toEqual([{ status_validacao: 'invalido', motivo_validacao: 'notícia' }]);
    });

    it('marcar Válido depois de Inválido zera o motivo', async () => {
      await registrarItemBaixado({ ...base, hashSha256: 'h1' }, 'job-1');
      const id = idDo('h1');
      const cookie = await cookieDe('admin');
      await marcar(id, { status: 'invalido', motivo: 'notícia' }, cookie);
      const res = await marcar(id, { status: 'valido' }, cookie);
      const corpo: { data: ItemResposta } = await res.json();
      expect(corpo.data.statusValidacao).toBe('valido');
      expect(corpo.data.motivoValidacao).toBeNull();
    });

    it('editor e leitor recebem 403', async () => {
      await registrarItemBaixado({ ...base, hashSha256: 'h1' }, 'job-1');
      const id = idDo('h1');
      expect((await marcar(id, { status: 'valido' }, await cookieDe('editor'))).status).toBe(403);
      expect((await marcar(id, { status: 'valido' }, await cookieDe('leitor'))).status).toBe(403);
    });

    it('status fora da lista dá 400', async () => {
      await registrarItemBaixado({ ...base, hashSha256: 'h1' }, 'job-1');
      const res = await marcar(idDo('h1'), { status: 'talvez' }, await cookieDe('admin'));
      expect(res.status).toBe(400);
      const corpo: RespostaErro = await res.json();
      expect(corpo.error).toBeTruthy();
    });

    it('id inexistente dá 404 e id inválido dá 400', async () => {
      const cookie = await cookieDe('admin');
      expect((await marcar(999999, { status: 'valido' }, cookie)).status).toBe(404);
      const idInvalido = await validar.PATCH(
        new NextRequest('http://localhost:3000/api/v1/itens-baixados/abc/validacao', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify({ status: 'valido' }),
        }),
        { params: { id: 'abc' } }
      );
      expect(idInvalido.status).toBe(400);
    });
  });
});
