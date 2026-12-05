import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { setupTestDbMock, clearAllTables } from './setup';
import { JobStatus, TipoJob } from '../lib/jobs/job-types';

vi.mock('@/lib/api/auth', () => ({
  verificarAdmin: async () => ({
    ok: true,
    usuario: { id: 'admin', nome: 'Admin', email: 'admin@x', role: 'admin', status: 'ativo' },
  }),
}));

vi.mock('@/lib/scraper/fetcher', () => ({
  buscarEditaisPortais: vi.fn(async () => []),
  filtrarComClassificador: vi.fn(async () => []),
}));

describe('POST /api/editais/busca/cancelar', () => {
  let rota: typeof import('../app/api/editais/busca/cancelar/route');
  let JobRepository: typeof import('../lib/jobs/job-repository').JobRepository;
  let db: any;
  let schema: typeof import('../lib/database/schema');

  beforeEach(async () => {
    const mock = setupTestDbMock();
    clearAllTables(mock.rawDb);
    vi.resetModules();
    rota = await import('../app/api/editais/busca/cancelar/route');
    JobRepository = (await import('../lib/jobs/job-repository')).JobRepository;
    db = (await import('../lib/database/db')).db;
    schema = await import('../lib/database/schema');
  });

  const pedir = async (corpo: unknown) => {
    const res = await rota.POST(new NextRequest('http://x/api/editais/busca/cancelar', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(corpo),
    }));
    return { status: res.status, corpo: await res.json() };
  };

  const criarBuscaPendente = async (jobId: string) => {
    await new JobRepository().enfileirar(jobId, TipoJob.BUSCA_MANUAL);
    await db.insert(schema.buscasEditais).values({ iniciadaEm: new Date().toISOString(), status: 'pendente', jobId });
  };

  it('sem jobId, responde 400', async () => {
    const { status } = await pedir({});
    expect(status).toBe(400);
  });

  it('job inexistente responde 404', async () => {
    const { status } = await pedir({ jobId: 'nao-existe' });
    expect(status).toBe(404);
  });

  it('job já concluído responde 409 com mensagem clara', async () => {
    await criarBuscaPendente('job-fim');
    await new JobRepository().reivindicarProximoPendente();
    await new JobRepository().finalizar('job-fim', JobStatus.CONCLUIDO);

    const { status, corpo } = await pedir({ jobId: 'job-fim' });

    expect(status).toBe(409);
    expect(corpo.error).toMatch(/já terminou/i);
  });

  it('job pendente é encerrado na hora e a resposta diz isso', async () => {
    await criarBuscaPendente('job-novo');

    const { status, corpo } = await pedir({ jobId: 'job-novo' });

    expect(status).toBe(200);
    expect(corpo).toEqual({ encerrada: true });
  });
});

describe('GET /api/editais/busca/progresso com cancelamento e snapshot antigo', () => {
  let rotaProgresso: typeof import('../app/api/editais/busca/progresso/route');
  let JobRepository: typeof import('../lib/jobs/job-repository').JobRepository;
  let rotaCancelar: typeof import('../app/api/editais/busca/cancelar/route');

  beforeEach(async () => {
    const mock = setupTestDbMock();
    clearAllTables(mock.rawDb);
    vi.resetModules();
    rotaProgresso = await import('../app/api/editais/busca/progresso/route');
    rotaCancelar = await import('../app/api/editais/busca/cancelar/route');
    JobRepository = (await import('../lib/jobs/job-repository')).JobRepository;
  });

  const consultar = async (jobId: string) => {
    const res = await rotaProgresso.GET(new NextRequest(`http://x/api/editais/busca/progresso?jobId=${jobId}`));
    return { status: res.status, corpo: await res.json() };
  };

  it('job cancelado antes de rodar aparece como etapa cancelada, com a mensagem de cancelamento', async () => {
    await new JobRepository().enfileirar('job-cancelado', TipoJob.BUSCA_MANUAL);
    await rotaCancelar.POST(new NextRequest('http://x/api/editais/busca/cancelar', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jobId: 'job-cancelado' }),
    }));

    const { status, corpo } = await consultar('job-cancelado');

    expect(status).toBe(200);
    expect(corpo.etapa).toBe('cancelada');
    expect(corpo.percentual).toBeNull();
    expect(corpo.estimativaSegundos).toBeNull();
  });

  it('snapshot gravado antes da mudança (sem portais nem estimativa) continua sendo servido', async () => {
    await new JobRepository().enfileirar('job-antigo', TipoJob.BUSCA_MANUAL);
    await new JobRepository().gravarProgresso('job-antigo', {
      etapa: 'processando', total: 10, verificados: 4, saoEditais: 2, uteis: 1, paraRevisar: 1,
      descartados: 1, jaExistentes: 0, atual: 'Edital X', percentual: 40, atualizadoEm: '2026-10-31T12:00:00.000Z',
    });

    const { status, corpo } = await consultar('job-antigo');

    expect(status).toBe(200);
    expect(corpo).toMatchObject({ etapa: 'processando', total: 10, verificados: 4, percentual: 40 });
    expect(corpo.portais).toBeUndefined();
  });
});
