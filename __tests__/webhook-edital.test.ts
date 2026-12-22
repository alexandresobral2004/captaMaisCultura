import { describe, it, expect, afterEach, vi } from 'vitest';
import { setupTestDbMock } from './setup';

const resolucao = vi.hoisted(() => ({ endereco: '93.184.216.34' }));
vi.mock('dns/promises', () => ({
  lookup: vi.fn(async () => [{ address: resolucao.endereco, family: 4 }]),
}));

const AMANHA = new Date(Date.now() + 2 * 86400000).toLocaleDateString('sv-SE');

async function carregar() {
  vi.resetModules();
  setupTestDbMock();
  const chaves = await import('../lib/database/repositories/chave-api.repository');
  const store = await import('../lib/db/editais-store');
  const webhook = await import('../lib/api/webhook-edital');
  return { chaves, store, webhook };
}

type Ambiente = Awaited<ReturnType<typeof carregar>>;

async function sistemaComWebhook(amb: Ambiente, webhookUrl: string, webhookSegredo = 'segredo-de-teste') {
  await amb.chaves.inserirChaveApi({
    id: `chave-${Math.random().toString(36).slice(2)}`,
    nome: 'Sistema com webhook',
    hash: `hash-${Math.random().toString(36).slice(2)}`,
    prefixo: 'capta_live_x',
    webhookUrl,
    webhookSegredo,
    ativa: true,
    criadaEm: new Date().toISOString(),
  });
}

const edital = (id: string) => ({
  id,
  titulo: `Edital ${id}`,
  orgao: 'Secretaria Teste',
  link: `https://portal.example.com/${id}`,
  dataLimite: AMANHA,
  status: 'Aberto' as const,
  descricao: 'Descrição pública',
  conteudoCompleto: 'TEXTO INTERNO',
});

/** O envio é fire-and-forget: espera até a chamada aparecer ou o prazo acabar. */
async function esperarChamadas(mock: ReturnType<typeof vi.fn>, quantas: number) {
  for (let i = 0; i < 100 && mock.mock.calls.length < quantas; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

afterEach(() => {
  resolucao.endereco = '93.184.216.34';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('webhook de edital novo', () => {
  it('envia edital.novo com campos públicos e HMAC-SHA256 do corpo no header', async () => {
    const amb = await carregar();
    await sistemaComWebhook(amb, 'https://sistema.example.com/hook', 'segredo-x');
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await amb.store.saveEdital(edital('ed-novo'));
    await esperarChamadas(fetchMock, 1);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://sistema.example.com/hook');
    const corpo = String(init.body);
    const cabecalhos = init.headers as Record<string, string>;
    expect(cabecalhos['X-Capta-Signature']).toBe(
      amb.webhook.assinarCorpoWebhook(corpo, 'segredo-x', cabecalhos['X-Capta-Timestamp']),
    );
    expect(Number(cabecalhos['X-Capta-Timestamp'])).toBeGreaterThan(Date.now() / 1000 - 60);
    expect(cabecalhos['X-Capta-Signature']).toMatch(/^[0-9a-f]{64}$/);

    const enviado = JSON.parse(corpo);
    expect(enviado.evento).toBe('edital.novo');
    expect(enviado.edital.id).toBe('ed-novo');
    expect(corpo).not.toContain('TEXTO INTERNO');
  });

  it('não dispara para edital que já existia (atualização)', async () => {
    const amb = await carregar();
    await sistemaComWebhook(amb, 'https://sistema.example.com/hook');
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await amb.store.saveEdital(edital('ed-existente'));
    await esperarChamadas(fetchMock, 1);
    await amb.store.saveEdital({ ...edital('ed-existente'), descricao: 'nova descrição' });
    await new Promise((r) => setTimeout(r, 50));

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falha de entrega não derruba o pipeline: tenta de novo e segue', async () => {
    const amb = await carregar();
    await sistemaComWebhook(amb, 'https://sistema.example.com/hook');
    const fetchMock = vi.fn(async () => {
      throw new Error('conexão recusada');
    });
    vi.stubGlobal('fetch', fetchMock);

    const salvo = await amb.store.saveEdital(edital('ed-falha'));
    expect(salvo.id).toBe('ed-falha');
    await esperarChamadas(fetchMock, 2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('webhook que aponta para rede privada nunca recebe envio', async () => {
    const amb = await carregar();
    await sistemaComWebhook(amb, 'https://10.0.0.5/hook');
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await amb.store.saveEdital(edital('ed-privado'));
    await new Promise((r) => setTimeout(r, 50));

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['https://[::ffff:127.0.0.1]/hook', 'https://[::ffff:169.254.169.254]/hook', 'https://100.64.0.1/hook'])(
    'barra %s (IPv4 embutido em IPv6 e CGNAT)',
    async (url) => {
      const { erroWebhookUrl } = await import('../lib/api/webhook-url');
      expect(erroWebhookUrl(url)).not.toBeNull();
    },
  );

  it('domínio público que resolve para IP interno nunca recebe envio', async () => {
    resolucao.endereco = '10.0.0.7';
    const amb = await carregar();
    await sistemaComWebhook(amb, 'https://parece-publico.example.com/hook');
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await amb.store.saveEdital(edital('ed-rebinding'));
    await new Promise((r) => setTimeout(r, 50));

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
