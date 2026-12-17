import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TipoJob } from '../../lib/jobs/job-types';
import { clearAllTables, setupTestDbMock } from '../setup';

const mockDescobrir = vi.fn();
const mockBuscarLegado = vi.fn(async () => []);

vi.mock('../../lib/busca-failfast/fase1-discovery/descobridor-portais', () => ({
  descobrirCandidatosPortaisAtivos: (...args: any[]) => mockDescobrir(...args),
}));

vi.mock('../../lib/scraper/fetcher', () => ({
  buscarEditaisPortais: () => mockBuscarLegado(),
  filtrarComClassificador: vi.fn(async () => []),
}));

describe('Integração End-to-End no Worker: Strategy Fail-Fast vs Rollback Legado', () => {
  const envBackup = { ...process.env };
  let db: any;
  let schema: typeof import('../../lib/database/schema');
  let JobRepository: typeof import('../../lib/jobs/job-repository').JobRepository;
  let JobRunner: typeof import('../../lib/jobs/job-runner').JobRunner;
  let gravarMotorBuscaDoJob: typeof import('../../lib/busca-failfast/seletor-motor').gravarMotorBuscaDoJob;

  beforeEach(async () => {
    const mock = setupTestDbMock();
    clearAllTables(mock.rawDb);
    vi.clearAllMocks();
    vi.resetModules();
    db = (await import('../../lib/database/db')).db;
    schema = await import('../../lib/database/schema');
    JobRepository = (await import('../../lib/jobs/job-repository')).JobRepository;
    JobRunner = (await import('../../lib/jobs/job-runner')).JobRunner;
    gravarMotorBuscaDoJob = (await import('../../lib/busca-failfast/seletor-motor'))
      .gravarMotorBuscaDoJob;
  });

  afterEach(() => {
    process.env = { ...envBackup };
  });

  it('executa no motor Fail-Fast quando selecionado e volta ao motor Legado imediatamente sem tocar em lib/scraper', async () => {
    mockDescobrir.mockResolvedValueOnce([]);

    const repo = new JobRepository();

    // 1. Execução com motor Fail-Fast selecionado
    await repo.enfileirar('job-ff-1', TipoJob.BUSCA_MANUAL);
    await gravarMotorBuscaDoJob('job-ff-1', 'failfast');
    await db.insert(schema.buscasEditais).values({
      iniciadaEm: new Date().toISOString(),
      status: 'pendente',
      jobId: 'job-ff-1',
    });

    const resFf = await new JobRunner().executar('job-ff-1');
    expect(resFf.status).toBe('CONCLUIDO');
    expect(mockDescobrir).toHaveBeenCalledTimes(1);
    expect(mockBuscarLegado).not.toHaveBeenCalled();

    const jobFf = await repo.buscarPorId('job-ff-1');
    expect(jobFf?.progresso?.motor).toBe('failfast');
    expect(jobFf?.progresso?.funilFailFast?.fases).toHaveLength(7);

    // 2. Rollback imediato: próxima busca com override = legado (padrão agora é failfast) usa 100% o motor original
    await repo.enfileirar('job-legado-2', TipoJob.BUSCA_MANUAL);
    await gravarMotorBuscaDoJob('job-legado-2', 'legado'); // Force legado explicitamente
    await db.insert(schema.buscasEditais).values({
      iniciadaEm: new Date().toISOString(),
      status: 'pendente',
      jobId: 'job-legado-2',
    });

    const resLegado = await new JobRunner().executar('job-legado-2');
    expect(resLegado.status).toBe('CONCLUIDO');
    expect(mockBuscarLegado).toHaveBeenCalledTimes(1);
    expect(mockDescobrir).toHaveBeenCalledTimes(1); // Fail-Fast não foi chamado de novo!
  });
});
