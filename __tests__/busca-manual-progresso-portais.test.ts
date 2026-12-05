import { describe, it, expect, beforeEach, vi } from 'vitest';
import { setupTestDbMock, clearAllTables } from './setup';
import { TipoJob } from '../lib/jobs/job-types';
import type { Edital } from '../lib/db/editais-store';

// Coleta simulada: o teste escreve o que o fetcher faria chamando o observador
vi.mock('@/lib/scraper/fetcher', () => ({
  buscarEditaisPortais: vi.fn(async () => []),
  filtrarComClassificador: vi.fn(async () => []),
}));

// Editais já existentes: o processamento só conta "já existia", sem baixar PDF
vi.mock('@/lib/db/editais-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/db/editais-store')>()),
  isEditalExcluido: vi.fn(async () => true),
}));

describe('busca manual grava o andamento por portal', () => {
  let db: any;
  let schema: typeof import('../lib/database/schema');
  let JobRepository: typeof import('../lib/jobs/job-repository').JobRepository;
  let executarBuscaManual: typeof import('../lib/scraper/busca-manual').executarBuscaManual;
  let fetcher: typeof import('../lib/scraper/fetcher');

  beforeEach(async () => {
    const mock = setupTestDbMock();
    clearAllTables(mock.rawDb);
    vi.resetModules();
    db = (await import('../lib/database/db')).db;
    schema = await import('../lib/database/schema');
    JobRepository = (await import('../lib/jobs/job-repository')).JobRepository;
    executarBuscaManual = (await import('../lib/scraper/busca-manual')).executarBuscaManual;
    fetcher = await import('../lib/scraper/fetcher');
  });

  const criarBusca = async (jobId: string) => {
    await new JobRepository().enfileirar(jobId, TipoJob.BUSCA_MANUAL);
    const [busca] = await db
      .insert(schema.buscasEditais)
      .values({ iniciadaEm: new Date().toISOString(), status: 'pendente', jobId })
      .returning({ id: schema.buscasEditais.id });
    await new JobRepository().reivindicarProximoPendente();
    return busca.id as number;
  };

  it('ao fim da busca, o snapshot do job traz os portais e as contagens de cada um', async () => {
    const buscaId = await criarBusca('job-portais');
    const editalDe = (id: string) => ({ id, titulo: id, link: `https://x/${id}` }) as unknown as Edital;
    vi.mocked(fetcher.buscarEditaisPortais).mockImplementationOnce(async (observador) => {
      await observador?.aoDefinirPortais?.(['Prosas', 'FINEP']);
      await observador?.aoIniciarPortal?.('Prosas');
      await observador?.aoConcluirPortal?.('Prosas', { encontrados: 1, segundos: 2, idsEditais: ['edital-1'] });
      await observador?.aoIniciarPortal?.('FINEP');
      await observador?.aoConcluirPortal?.('FINEP', { encontrados: 0, segundos: 1, idsEditais: [] });
      return [editalDe('edital-1')];
    });

    await executarBuscaManual('job-portais', buscaId);

    const job = await new JobRepository().buscarPorId('job-portais');
    expect(job?.progresso?.portais).toMatchObject([
      { nome: 'Prosas', situacao: 'concluido', encontrados: 1, jaExistiam: 1 },
      { nome: 'FINEP', situacao: 'concluido', encontrados: 0, jaExistiam: 0 },
    ]);
  });

  it('o snapshot é gravado ao concluir cada portal, e não só no começo da coleta', async () => {
    const buscaId = await criarBusca('job-a-cada-portal');
    let noMeioDaColeta: any = null;
    vi.mocked(fetcher.buscarEditaisPortais).mockImplementationOnce(async (observador) => {
      await observador?.aoDefinirPortais?.(['Prosas', 'FINEP']);
      await observador?.aoIniciarPortal?.('Prosas');
      await observador?.aoConcluirPortal?.('Prosas', { encontrados: 0, segundos: 3, idsEditais: [] });
      // Lido de fora, como faria a tela, no meio da coleta
      noMeioDaColeta = (await new JobRepository().buscarPorId('job-a-cada-portal'))?.progresso;
      return [];
    });

    await executarBuscaManual('job-a-cada-portal', buscaId);

    expect(noMeioDaColeta?.portais?.[0]).toMatchObject({ nome: 'Prosas', situacao: 'concluido', segundos: 3 });
  });
});
