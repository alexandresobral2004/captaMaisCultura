import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { NextRequest } from 'next/server';
import { z } from 'zod';

// Banco SQLite temporário, como em itens-baixados-api.test.ts. O cookie é real (assinarToken), sem mock de papel.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editais-validacao-api-'));
process.env.DATABASE_PATH = path.join(dir, 'teste.db');
delete process.env.DATABASE_URL;

type Papel = 'admin' | 'editor' | 'leitor';

const DOM = 'fomento.gov.br';
const URL_EDITAL = `https://${DOM}/chamadas/2026/edital-arte-01.pdf`;

async function cookieDe(role: Papel): Promise<string> {
  const { assinarToken } = await import('../lib/api/auth');
  const token = await assinarToken(
    JSON.stringify({ id: 'usuario-1', nome: 'Teste', email: 't@t.com', role, status: 'ativo', exp: Math.floor(Date.now() / 1000) + 3600 })
  );
  return `usuario_logado=${token}`;
}

describe('API de validação de edital (SQLite)', () => {
  let validar: typeof import('../app/api/v1/editais/[id]/validacao/route');
  let getRawDb: typeof import('../lib/database/db').getRawDb;
  let registrarItemBaixado: typeof import('../lib/scraper/itens-baixados').registrarItemBaixado;

  beforeAll(async () => {
    validar = await import('../app/api/v1/editais/[id]/validacao/route');
    ({ getRawDb } = await import('../lib/database/db'));
    ({ registrarItemBaixado } = await import('../lib/scraper/itens-baixados'));
  });

  beforeEach(() => {
    const db = getRawDb();
    db.exec('DELETE FROM links_bloqueados; DELETE FROM padroes_edital; DELETE FROM itens_baixados; DELETE FROM editais;');
    db.prepare('INSERT INTO editais (id, titulo, orgao, data_limite, link) VALUES (?, ?, ?, ?, ?)')
      .run('ed-val', 'Edital de Arte 01', 'Fundação Nacional das Artes', '2026-12-31', URL_EDITAL);
  });

  const marcar = (id: string, corpo: unknown, cookie?: string) =>
    validar.PATCH(
      new NextRequest(`http://localhost:3000/api/v1/editais/${id}/validacao`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(corpo),
      }),
      { params: { id } }
    );

  const contar = (sql: string): number =>
    z.object({ n: z.number() }).parse(getRawDb().prepare(sql).get()).n;

  async function comItem() {
    await registrarItemBaixado({
      editalId: 'ed-val',
      portal: 'FUNCULTURA',
      titulo: 'Edital de Arte 01',
      urlOrigem: URL_EDITAL,
      urlDocumento: URL_EDITAL,
      dominio: DOM,
      fonte: 'pdf_link',
      formato: 'pdf',
      formatoSuspeito: false,
      tipoItem: 'edital_pdf',
      tipoConfianca: 0.9,
      tipoMotivo: 'teste',
      tamanhoBytes: 100,
      hashSha256: 'hash-val',
    }, 'job-1');
  }

  it('sem sessão responde 401', async () => {
    const res = await marcar('ed-val', { status: 'valido' });
    expect(res.status).toBe(401);
  });

  it('leitor responde 403 e nada é gravado', async () => {
    const res = await marcar('ed-val', { status: 'invalido' }, await cookieDe('leitor'));
    expect(res.status).toBe(403);
    expect(contar('SELECT COUNT(*) AS n FROM links_bloqueados')).toBe(0);
  });

  it('corpo inválido responde 400', async () => {
    const res = await marcar('ed-val', { status: 'talvez' }, await cookieDe('admin'));
    expect(res.status).toBe(400);
  });

  it('id inexistente responde 404', async () => {
    const res = await marcar('nao-existe', { status: 'valido' }, await cookieDe('admin'));
    expect(res.status).toBe(404);
  });

  it('admin marca Inválido: 200, bloqueia o link e marca o item como inválido', async () => {
    await comItem();
    const res = await marcar('ed-val', { status: 'invalido', motivo: 'Notícia' }, await cookieDe('admin'));
    expect(res.status).toBe(200);
    expect(contar(`SELECT COUNT(*) AS n FROM links_bloqueados WHERE ativo = 1 AND etapa_liberou IS NOT NULL AND sugestao IS NOT NULL`)).toBeGreaterThan(0);
    const edital = getRawDb().prepare('SELECT validacao_edital FROM editais WHERE id = ?').get('ed-val') as { validacao_edital: string };
    expect(edital.validacao_edital).toBe('invalido');
    const item = getRawDb().prepare('SELECT status_validacao FROM itens_baixados WHERE edital_id = ?').get('ed-val') as { status_validacao: string };
    expect(item.status_validacao).toBe('invalido');
  });

  it('marcar Inválido duas vezes responde 200 e não duplica a linha de bloqueio', async () => {
    await comItem();
    const cookie = await cookieDe('admin');
    expect((await marcar('ed-val', { status: 'invalido' }, cookie)).status).toBe(200);
    expect((await marcar('ed-val', { status: 'invalido' }, cookie)).status).toBe(200);
    expect(contar(`SELECT COUNT(*) AS n FROM links_bloqueados WHERE dominio = '${DOM}'`)).toBe(1);
  });

  it('editor marca Válido: 200, desbloqueia o link e cria a semente em observar e ativa', async () => {
    await comItem();
    const cookie = await cookieDe('admin');
    await marcar('ed-val', { status: 'invalido' }, cookie);
    const res = await marcar('ed-val', { status: 'valido' }, await cookieDe('editor'));
    expect(res.status).toBe(200);
    expect(contar('SELECT COUNT(*) AS n FROM links_bloqueados WHERE ativo = 1')).toBe(0);
    const semente = getRawDb()
      .prepare("SELECT orgao, origem, modo, ativo FROM padroes_edital WHERE origem = 'semente'")
      .get() as { orgao: string; origem: string; modo: string; ativo: number };
    expect(semente.orgao).toBe('fundacao nacional das artes');
    expect(semente.modo).toBe('observar');
    expect(semente.ativo).toBe(1);
  });

  it('Válido em edital sem órgão não cria semente', async () => {
    await comItem();
    getRawDb().prepare("UPDATE editais SET orgao = '' WHERE id = ?").run('ed-val');
    expect((await marcar('ed-val', { status: 'valido' }, await cookieDe('editor'))).status).toBe(200);
    expect(contar("SELECT COUNT(*) AS n FROM padroes_edital WHERE origem = 'semente'")).toBe(0);
  });

  it('Válido em item de tipo indefinido não cria semente', async () => {
    // Sem item registrado, o edital entra no planejamento como item 'indefinido'.
    expect((await marcar('ed-val', { status: 'valido' }, await cookieDe('editor'))).status).toBe(200);
    expect(contar("SELECT COUNT(*) AS n FROM padroes_edital WHERE origem = 'semente'")).toBe(0);
  });

  it('segundo Válido do mesmo órgão, domínio e tipo mantém a regex do primeiro e deixa uma semente', async () => {
    // Esqueleto diferente do primeiro (sufixo "-retificado"), para a regex gerada também ser diferente.
    const URL_2 = `https://${DOM}/chamadas/2026/edital-arte-02-retificado.pdf`;
    await comItem();
    const cookie = await cookieDe('editor');
    expect((await marcar('ed-val', { status: 'valido' }, cookie)).status).toBe(200);
    const regexDoPrimeiro = (getRawDb().prepare("SELECT regex_url FROM padroes_edital WHERE origem = 'semente'").get() as { regex_url: string }).regex_url;

    getRawDb().prepare('INSERT INTO editais (id, titulo, orgao, data_limite, link) VALUES (?, ?, ?, ?, ?)')
      .run('ed-val-2', 'Edital de Arte 02', 'Fundação Nacional das Artes', '2026-12-31', URL_2);
    await registrarItemBaixado({
      editalId: 'ed-val-2',
      portal: 'FUNCULTURA',
      titulo: 'Edital de Arte 02',
      urlOrigem: URL_2,
      urlDocumento: URL_2,
      dominio: DOM,
      fonte: 'pdf_link',
      formato: 'pdf',
      formatoSuspeito: false,
      tipoItem: 'edital_pdf',
      tipoConfianca: 0.9,
      tipoMotivo: 'teste',
      tamanhoBytes: 100,
      hashSha256: 'hash-val-2',
    }, 'job-2');
    expect((await marcar('ed-val-2', { status: 'valido' }, cookie)).status).toBe(200);

    expect(contar("SELECT COUNT(*) AS n FROM padroes_edital WHERE origem = 'semente'")).toBe(1);
    const regexDepois = (getRawDb().prepare("SELECT regex_url FROM padroes_edital WHERE origem = 'semente'").get() as { regex_url: string }).regex_url;
    expect(regexDepois).toBe(regexDoPrimeiro);
  });
});
