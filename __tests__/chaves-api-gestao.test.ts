import { describe, it, expect, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { setupTestDbMock } from './setup';

type Papel = 'admin' | 'editor' | 'leitor';

async function cookieDe(role: Papel): Promise<string> {
  const { assinarToken } = await import('../lib/api/auth');
  const token = await assinarToken(
    JSON.stringify({ id: 'u-1', nome: 'Teste', email: 't@t.com', role, status: 'ativo', exp: Math.floor(Date.now() / 1000) + 3600 })
  );
  return `usuario_logado=${token}`;
}

async function carregarRotas() {
  vi.resetModules();
  setupTestDbMock();
  const lista = await import('../app/api/v1/chaves-api/route');
  const unica = await import('../app/api/v1/chaves-api/[id]/route');
  return { lista, unica };
}

const pedido = (metodo: string, url: string, corpo?: unknown) =>
  new NextRequest(url, {
    method: metodo,
    headers: { 'Content-Type': 'application/json' },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });

describe('gestão de chaves de API', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('criação devolve a chave em texto e o segredo do webhook uma vez', async () => {
    const { lista } = await carregarRotas();
    const resposta = await lista.POST(pedido('POST', 'http://localhost/api/v1/chaves-api', {
      nome: 'Sistema X',
      webhookUrl: 'https://sistema-x.example.com/hook',
    }));
    expect(resposta.status).toBe(201);
    const { data } = await resposta.json();
    expect(data.chave).toMatch(/^capta_live_[A-Za-z0-9_-]{43}$/);
    expect(data.prefixo).toBe(data.chave.slice(0, 12));
    expect(data.webhookSegredo).toMatch(/^[0-9a-f]{64}$/);
  });

  it('listagem nunca expõe hash, chave ou segredo', async () => {
    const { lista } = await carregarRotas();
    const criada = await (await lista.POST(pedido('POST', 'http://localhost/api/v1/chaves-api', {
      nome: 'Sistema X',
      webhookUrl: 'https://sistema-x.example.com/hook',
    }))).json();

    const { data } = await (await lista.GET()).json();
    expect(data).toHaveLength(1);
    const texto = JSON.stringify(data);
    expect(texto).not.toContain(criada.data.chave);
    expect(texto).not.toContain(criada.data.webhookSegredo);
    expect(texto).not.toContain('hash');
    expect(data[0]).not.toHaveProperty('webhookSegredo');
  });

  it('webhook em endereço local ou privado é rejeitado', async () => {
    const { lista } = await carregarRotas();
    for (const url of ['https://localhost/x', 'https://127.0.0.1/x', 'https://192.168.1.5/x', 'https://[::1]/x', 'ftp://exemplo.com/x']) {
      const resposta = await lista.POST(pedido('POST', 'http://localhost/api/v1/chaves-api', { nome: 'Sistema', webhookUrl: url }));
      expect(resposta.status, url).toBe(400);
    }
  });

  it('bloquear e liberar acesso, depois revogar', async () => {
    const { lista, unica } = await carregarRotas();
    const criada = await (await lista.POST(pedido('POST', 'http://localhost/api/v1/chaves-api', { nome: 'Sistema X' }))).json();
    const id = criada.data.id;
    const contexto = { params: { id } };

    const bloqueada = await (await unica.PATCH(pedido('PATCH', 'http://localhost/x', { ativa: false }), contexto)).json();
    expect(bloqueada.data.ativa).toBe(false);

    const liberada = await (await unica.PATCH(pedido('PATCH', 'http://localhost/x', { ativa: true }), contexto)).json();
    expect(liberada.data.ativa).toBe(true);

    const revogada = await (await unica.DELETE(pedido('DELETE', 'http://localhost/x'), contexto)).json();
    expect(revogada.data.ativa).toBe(false);
    expect(revogada.data.revogadaEm).toBeTruthy();
  });

  it('rotas de gestão exigem admin no middleware', async () => {
    const { middleware } = await import('../middleware');
    const url = 'http://localhost/api/v1/chaves-api';

    const semCookie = await middleware(new NextRequest(url));
    expect(semCookie.status).toBe(401);

    const leitor = await middleware(new NextRequest(url, { headers: { cookie: await cookieDe('leitor') } }));
    expect(leitor.status).toBe(403);

    const admin = await middleware(new NextRequest(url, { headers: { cookie: await cookieDe('admin') } }));
    expect(admin.status).toBe(200);
  });

  it('chave revogada não pode ser reativada nem alterada (409)', async () => {
    const { lista, unica } = await carregarRotas();
    const { data } = await (await lista.POST(pedido('POST', 'http://localhost/api/v1/chaves-api', { nome: 'Sistema Y' }))).json();
    const url = `http://localhost/api/v1/chaves-api/${data.id}`;
    expect((await unica.DELETE(pedido('DELETE', url), { params: { id: data.id } })).status).toBe(200);

    const resposta = await unica.PATCH(pedido('PATCH', url, { ativa: true }), { params: { id: data.id } });
    expect(resposta.status).toBe(409);
  });
});
