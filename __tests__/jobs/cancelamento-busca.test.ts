import { describe, it, expect, beforeEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { setupTestDbMock, clearAllTables } from '../setup';
import { JobStatus, TipoJob } from '../../lib/jobs/job-types';
import { MENSAGEM_BUSCA_CANCELADA } from '../../lib/scraper/progresso-busca';
import type { Edital } from '../../lib/db/editais-store';

vi.mock('@/lib/scraper/fetcher', () => ({
  buscarEditaisPortais: vi.fn(async () => []),
  filtrarComClassificador: vi.fn(async () => []),
}));

describe('cancelamento cooperativo da busca manual', () => {
  let db: any;
  let schema: typeof import('../../lib/database/schema');
  let JobRepository: typeof import('../../lib/jobs/job-repository').JobRepository;
  let controle: typeof import('../../lib/scraper/controle-busca');
  let executarBuscaManual: typeof import('../../lib/scraper/busca-manual').executarBuscaManual;
  let fetcher: typeof import('../../lib/scraper/fetcher');

  beforeEach(async () => {
    const mock = setupTestDbMock();
    clearAllTables(mock.rawDb);
    vi.resetModules();
    db = (await import('../../lib/database/db')).db;
    schema = await import('../../lib/database/schema');
    JobRepository = (await import('../../lib/jobs/job-repository')).JobRepository;
    controle = await import('../../lib/scraper/controle-busca');
    executarBuscaManual = (await import('../../lib/scraper/busca-manual')).executarBuscaManual;
    fetcher = await import('../../lib/scraper/fetcher');
  });

  /** Cria o job e a linha da busca ligada a ele, como iniciarBuscaManualAsync faz. */
  const criarBusca = async (jobId: string) => {
    await new JobRepository().enfileirar(jobId, TipoJob.BUSCA_MANUAL);
    const [busca] = await db
      .insert(schema.buscasEditais)
      .values({ iniciadaEm: new Date().toISOString(), status: 'pendente', jobId })
      .returning({ id: schema.buscasEditais.id });
    return busca.id as number;
  };

  const linhaDaBusca = async (buscaId: number) => {
    const [linha] = await db.select().from(schema.buscasEditais).where(eq(schema.buscasEditais.id, buscaId));
    return linha;
  };

  it('pedido em job PENDENTE encerra na hora: job e busca viram erro com a mensagem de cancelamento', async () => {
    const buscaId = await criarBusca('job-pendente');

    const resultado = await controle.pedirCancelamentoBuscaAsync('job-pendente');

    expect(resultado).toEqual({ ok: true, encerrada: true });
    const job = await new JobRepository().buscarPorId('job-pendente');
    expect(job?.status).toBe(JobStatus.ERRO);
    expect(job?.erroDetalhes).toContain(MENSAGEM_BUSCA_CANCELADA);
    expect(await linhaDaBusca(buscaId)).toMatchObject({ status: 'erro', mensagem: MENSAGEM_BUSCA_CANCELADA });
  });

  it('nova busca enquanto a parada ainda não aconteceu vem com parando=true; sem pedido, parando=false', async () => {
    await criarBusca('job-parando');
    await new JobRepository().reivindicarProximoPendente();
    expect((await controle.situacaoDaBuscaAsync()).parando).toBe(false);

    await controle.pedirCancelamentoBuscaAsync('job-parando');

    expect((await controle.situacaoDaBuscaAsync()).parando).toBe(true);
  });

  it('pedido em job RODANDO só grava o pedido; o job continua RODANDO para o worker encerrar', async () => {
    await criarBusca('job-rodando');
    await new JobRepository().reivindicarProximoPendente();

    const resultado = await controle.pedirCancelamentoBuscaAsync('job-rodando');

    expect(resultado).toEqual({ ok: true, encerrada: false });
    expect(await new JobRepository().cancelamentoPedido('job-rodando')).toBe(true);
    expect((await new JobRepository().buscarPorId('job-rodando'))?.status).toBe(JobStatus.RODANDO);
  });

  it('pedir cancelamento duas vezes não muda o pedido já gravado', async () => {
    await criarBusca('job-duas-vezes');
    await new JobRepository().reivindicarProximoPendente();

    await controle.pedirCancelamentoBuscaAsync('job-duas-vezes');
    const [primeiro] = await db.select({ pedidoEm: schema.jobs.cancelamentoPedidoEm }).from(schema.jobs).where(eq(schema.jobs.id, 'job-duas-vezes'));
    const resultado = await controle.pedirCancelamentoBuscaAsync('job-duas-vezes');
    const [segundo] = await db.select({ pedidoEm: schema.jobs.cancelamentoPedidoEm }).from(schema.jobs).where(eq(schema.jobs.id, 'job-duas-vezes'));

    expect(resultado).toEqual({ ok: true, encerrada: false });
    expect(segundo.pedidoEm).toBe(primeiro.pedidoEm);
  });

  it('job já concluído ou com erro responde ja_terminou; job inexistente responde nao_encontrada', async () => {
    await criarBusca('job-concluido');
    await new JobRepository().reivindicarProximoPendente();
    await new JobRepository().finalizar('job-concluido', JobStatus.CONCLUIDO);

    expect(await controle.pedirCancelamentoBuscaAsync('job-concluido')).toEqual({ ok: false, motivo: 'ja_terminou' });
    expect(await controle.pedirCancelamentoBuscaAsync('nao-existe')).toEqual({ ok: false, motivo: 'nao_encontrada' });
  });

  it('a busca para antes do próximo item: sem editais salvos, etapa cancelada e busca em erro', async () => {
    const buscaId = await criarBusca('job-item');
    await new JobRepository().reivindicarProximoPendente();
    const editalDe = (id: string) => ({ id, titulo: id, link: `https://x/${id}` }) as unknown as Edital;
    vi.mocked(fetcher.buscarEditaisPortais).mockImplementationOnce(async () => {
      await controle.pedirCancelamentoBuscaAsync('job-item');
      return [editalDe('edital-1'), editalDe('edital-2')];
    });

    await expect(executarBuscaManual('job-item', buscaId)).rejects.toThrow(MENSAGEM_BUSCA_CANCELADA);

    const job = await new JobRepository().buscarPorId('job-item');
    expect(job?.progresso).toMatchObject({ etapa: 'cancelada' });
    expect(await linhaDaBusca(buscaId)).toMatchObject({ status: 'erro', mensagem: MENSAGEM_BUSCA_CANCELADA });
    const { getEditalPorId } = await import('../../lib/db/editais-store');
    expect(await getEditalPorId('edital-1')).toBeNull();
  });

  it('a busca para antes do próximo portal quando o pedido chega durante a coleta', async () => {
    const buscaId = await criarBusca('job-portal');
    await new JobRepository().reivindicarProximoPendente();
    vi.mocked(fetcher.buscarEditaisPortais).mockImplementationOnce(async (observador) => {
      await observador?.aoDefinirPortais?.(['Prosas', 'FINEP']);
      await observador?.aoIniciarPortal?.('Prosas');
      await controle.pedirCancelamentoBuscaAsync('job-portal');
      // Pelo fetcher real, o observador lança aqui e a coleta para antes de FINEP
      await observador?.aoIniciarPortal?.('FINEP');
      return [];
    });

    await expect(executarBuscaManual('job-portal', buscaId)).rejects.toThrow(MENSAGEM_BUSCA_CANCELADA);

    const job = await new JobRepository().buscarPorId('job-portal');
    expect(job?.progresso).toMatchObject({ etapa: 'cancelada' });
    expect(job?.progresso?.portais?.[1]?.situacao).toBe('aguardando');
  });

  it('busca cancelada no meio guarda as contagens do que já foi verificado, e não zeros', async () => {
    const buscaId = await criarBusca('job-contagens');
    await new JobRepository().reivindicarProximoPendente();
    const foraDoEscopo = (id: string) => ({ id, titulo: id, link: `https://x/${id}`, foraDoEscopo: true }) as unknown as Edital;
    vi.mocked(fetcher.buscarEditaisPortais).mockImplementationOnce(async () => [foraDoEscopo('edital-a'), foraDoEscopo('edital-b')]);
    // Primeiro item segue; o pedido chega antes do segundo
    vi.spyOn(JobRepository.prototype, 'cancelamentoPedido').mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    await expect(executarBuscaManual('job-contagens', buscaId)).rejects.toThrow(MENSAGEM_BUSCA_CANCELADA);

    expect(await linhaDaBusca(buscaId)).toMatchObject({ status: 'erro', mensagem: MENSAGEM_BUSCA_CANCELADA, comErro: 1 });
  });

  it('falha ao consultar o pedido de parada não derruba a busca: ela segue até o fim', async () => {
    const buscaId = await criarBusca('job-consulta-falha');
    await new JobRepository().reivindicarProximoPendente();
    const foraDoEscopo = (id: string) => ({ id, titulo: id, link: `https://x/${id}`, foraDoEscopo: true }) as unknown as Edital;
    vi.mocked(fetcher.buscarEditaisPortais).mockImplementationOnce(async () => [foraDoEscopo('edital-c')]);
    vi.spyOn(JobRepository.prototype, 'cancelamentoPedido').mockRejectedValueOnce(new Error('conexão caiu'));

    await expect(executarBuscaManual('job-consulta-falha', buscaId)).resolves.toMatchObject({ comErro: 1 });

    const job = await new JobRepository().buscarPorId('job-consulta-falha');
    expect(job?.progresso).toMatchObject({ etapa: 'concluida' });
  });
});
