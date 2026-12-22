import { describe, it, expect, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { setupTestDbMock } from './setup';

const HOJE = new Date().toLocaleDateString('sv-SE');
const ONTEM = new Date(Date.now() - 2 * 86400000).toLocaleDateString('sv-SE');
const AMANHA = new Date(Date.now() + 2 * 86400000).toLocaleDateString('sv-SE');

async function carregar() {
  vi.resetModules();
  const { db } = setupTestDbMock();
  const schema = await import('../lib/database/schema');
  const chaves = await import('../lib/database/repositories/chave-api.repository');
  const chaveApi = await import('../lib/api/chave-api');
  const lista = await import('../app/api/public/v1/editais/route');
  const unico = await import('../app/api/public/v1/editais/[id]/route');
  return { db, schema, chaves, chaveApi, lista, unico };
}

type Ambiente = Awaited<ReturnType<typeof carregar>>;

/** Cria um sistema com chave válida e devolve o texto da chave. */
async function criarChave(amb: Ambiente, ativa = true): Promise<{ id: string; chave: string }> {
  const chave = amb.chaveApi.gerarChaveApi();
  const id = `chave-${Math.random().toString(36).slice(2)}`;
  await amb.chaves.inserirChaveApi({
    id,
    nome: 'Sistema teste',
    hash: amb.chaveApi.hashChaveApi(chave),
    prefixo: chave.slice(0, 12),
    ativa,
    criadaEm: new Date().toISOString(),
  });
  return { id, chave };
}

let contador = 0;
async function inserirEdital(amb: Ambiente, dados: Record<string, unknown> = {}) {
  contador++;
  const agora = new Date().toISOString();
  await amb.db.insert(amb.schema.editais).values({
    id: `ed-${contador}`,
    titulo: `Edital ${contador}`,
    orgao: 'Secretaria Teste',
    dataLimite: AMANHA,
    link: `https://portal.example.com/edital-${contador}`,
    status: 'Aberto',
    criadoEm: agora,
    atualizadoEm: agora,
    areasTematicas: JSON.stringify(['Cultura']),
    tipoProponente: JSON.stringify(['Pessoa Jurídica']),
    conteudoCompleto: 'TEXTO INTERNO DO EDITAL',
    pdfPath: 'downloads/interno.pdf',
    erroAnalise: 'erro interno',
    ...dados,
  } as any);
  return `ed-${contador}`;
}

const pedido = (url: string, headers: Record<string, string> = {}) => new NextRequest(url, { headers });
const URL_LISTA = 'http://localhost/api/public/v1/editais';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('API pública de editais: autenticação', () => {
  it('sem chave, chave inválida ou chave só na URL recebem 401', async () => {
    const amb = await carregar();
    await criarChave(amb);
    expect((await amb.lista.GET(pedido(URL_LISTA))).status).toBe(401);
    expect((await amb.lista.GET(pedido(URL_LISTA, { 'X-API-Key': 'capta_live_invalida' }))).status).toBe(401);
    expect((await amb.lista.GET(pedido(`${URL_LISTA}?api_key=capta_live_x`))).status).toBe(401);
  });

  it('chave revogada ou bloqueada recebe 401', async () => {
    const amb = await carregar();
    const bloqueada = await criarChave(amb, false);
    expect((await amb.lista.GET(pedido(URL_LISTA, { 'X-API-Key': bloqueada.chave }))).status).toBe(401);

    const revogada = await criarChave(amb);
    await amb.chaves.atualizarChaveApi(revogada.id, { ativa: false, revogadaEm: new Date().toISOString() });
    expect((await amb.lista.GET(pedido(URL_LISTA, { 'X-API-Key': revogada.chave }))).status).toBe(401);
  });

  it('chave válida em X-API-Key ou Authorization Bearer recebe 200 e atualiza o último uso', async () => {
    const amb = await carregar();
    const { id, chave } = await criarChave(amb);
    expect((await amb.lista.GET(pedido(URL_LISTA, { 'X-API-Key': chave }))).status).toBe(200);
    expect((await amb.lista.GET(pedido(URL_LISTA, { Authorization: `Bearer ${chave}` }))).status).toBe(200);

    const linha = await amb.chaves.buscarChaveApiPorId(id);
    expect(linha?.ultimoUsoEm).toBeTruthy();
  });
});

describe('API pública de editais: conteúdo', () => {
  it('devolve só os campos públicos', async () => {
    const amb = await carregar();
    const { chave } = await criarChave(amb);
    await inserirEdital(amb);

    const corpo = await (await amb.lista.GET(pedido(URL_LISTA, { 'X-API-Key': chave }))).json();
    expect(corpo.success).toBe(true);
    const [edital] = corpo.data;
    expect(edital.areasTematicas).toEqual(['Cultura']);
    expect(edital.tipoProponente).toEqual(['Pessoa Jurídica']);
    expect(Object.keys(edital).sort()).toEqual([
      'abrangencia', 'areasTematicas', 'atualizadoEm', 'dataLimite', 'dataPublicacao', 'id', 'link',
      'modalidade', 'orgao', 'pdfUrl', 'tipoProponente', 'titulo', 'valor', 'valorMax', 'valorMin',
    ]);
    const texto = JSON.stringify(corpo);
    expect(texto).not.toContain('conteudoCompleto');
    expect(texto).not.toContain('TEXTO INTERNO');
    expect(texto).not.toContain('pdfPath');
    expect(texto).not.toContain('erro interno');
  });

  it('limit acima de 100 é reduzido a 100', async () => {
    const amb = await carregar();
    const { chave } = await criarChave(amb);
    const corpo = await (await amb.lista.GET(pedido(`${URL_LISTA}?limit=500`, { 'X-API-Key': chave }))).json();
    expect(corpo.pagination.limit).toBe(100);
  });

  it('lista só editais abertos e não rejeitados na validação', async () => {
    const amb = await carregar();
    const { chave } = await criarChave(amb);
    const aberto = await inserirEdital(amb, { dataLimite: AMANHA });
    await inserirEdital(amb, { dataLimite: ONTEM });
    await inserirEdital(amb, { dataLimite: AMANHA, validacaoEdital: 'invalido' });
    await inserirEdital(amb, { dataLimite: AMANHA, deletedAt: new Date().toISOString() });

    const corpo = await (await amb.lista.GET(pedido(URL_LISTA, { 'X-API-Key': chave }))).json();
    expect(corpo.pagination.total).toBe(1);
    expect(corpo.data[0].id).toBe(aberto);
  });

  it('filtra por órgão, área temática e modalidade', async () => {
    const amb = await carregar();
    const { chave } = await criarChave(amb);
    await inserirEdital(amb, { modalidade: 'Fomento', orgao: 'Secretaria A' });
    await inserirEdital(amb, { modalidade: 'Premio', orgao: 'Secretaria B', areasTematicas: JSON.stringify(['Tecnologia']) });

    const porOrgao = await (await amb.lista.GET(pedido(`${URL_LISTA}?orgao=Secretaria%20A`, { 'X-API-Key': chave }))).json();
    expect(porOrgao.pagination.total).toBe(1);
    const porArea = await (await amb.lista.GET(pedido(`${URL_LISTA}?areaTematica=Tecnologia`, { 'X-API-Key': chave }))).json();
    expect(porArea.pagination.total).toBe(1);
    const porModalidade = await (await amb.lista.GET(pedido(`${URL_LISTA}?modalidade=Fomento`, { 'X-API-Key': chave }))).json();
    expect(porModalidade.pagination.total).toBe(1);
  });

  it('atualizadoDesde devolve só editais alterados depois da data', async () => {
    const amb = await carregar();
    const { chave } = await criarChave(amb);
    await inserirEdital(amb, { atualizadoEm: '2020-01-01T00:00:00.000Z' });
    const novo = await inserirEdital(amb, { atualizadoEm: '2030-01-01T00:00:00.000Z' });

    const corpo = await (await amb.lista.GET(pedido(
      `${URL_LISTA}?atualizadoDesde=2025-01-01T00:00:00Z`, { 'X-API-Key': chave },
    ))).json();
    expect(corpo.data.map((e: { id: string }) => e.id)).toEqual([novo]);
  });

  it('edital por id: 404 para fechado ou inexistente', async () => {
    const amb = await carregar();
    const { chave } = await criarChave(amb);
    const aberto = await inserirEdital(amb);
    const fechado = await inserirEdital(amb, { dataLimite: ONTEM });
    const headers = { 'X-API-Key': chave };

    const ok = await amb.unico.GET(pedido(`${URL_LISTA}/${aberto}`, headers), { params: { id: aberto } });
    expect(ok.status).toBe(200);
    expect(JSON.stringify(await ok.json())).not.toContain('conteudoCompleto');

    const naoAchou = await amb.unico.GET(pedido(`${URL_LISTA}/${fechado}`, headers), { params: { id: fechado } });
    expect(naoAchou.status).toBe(404);
  });
});

describe('API pública de editais: limite de requisições', () => {
  it('bloqueia com 429 e Retry-After depois de 60 requisições por minuto', async () => {
    const amb = await carregar();
    const { chave } = await criarChave(amb);
    const headers = { 'X-API-Key': chave };

    for (let i = 0; i < 60; i++) {
      expect((await amb.lista.GET(pedido(URL_LISTA, headers))).status).toBe(200);
    }
    const bloqueada = await amb.lista.GET(pedido(URL_LISTA, headers));
    expect(bloqueada.status).toBe(429);
    expect(Number(bloqueada.headers.get('Retry-After'))).toBeGreaterThan(0);
  });
});

describe('API pública de editais: tentativas com chave inválida', () => {
  it('bloqueia com 429 depois de 20 falhas por minuto do mesmo IP', async () => {
    const amb = await carregar();
    const headers = { 'X-API-Key': 'capta_live_invalida', 'x-forwarded-for': '203.0.113.9' };
    for (let i = 0; i < 20; i++) {
      expect((await amb.lista.GET(pedido(URL_LISTA, headers))).status).toBe(401);
    }
    expect((await amb.lista.GET(pedido(URL_LISTA, headers))).status).toBe(429);
  });

  it('Authorization de outro esquema não anula o X-API-Key', async () => {
    const amb = await carregar();
    const { chave } = await criarChave(amb);
    const resposta = await amb.lista.GET(pedido(URL_LISTA, { Authorization: 'Basic abc', 'X-API-Key': chave }));
    expect(resposta.status).toBe(200);
  });
});
