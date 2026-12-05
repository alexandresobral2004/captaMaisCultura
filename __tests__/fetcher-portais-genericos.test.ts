import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PortalConfig } from '../lib/scraper/config';
import type { Edital } from '../lib/db/editais-store';

const portalHtml: PortalConfig = {
  id: 'portal-exemplo',
  nome: 'Portal Exemplo',
  urlBusca: 'https://exemplo.gov.br/editais',
  urlsFallback: [],
  tipo: 'html',
  categoria: 'Geral',
  ativo: true,
  intervaloMinutos: 60,
};

vi.mock('../lib/scraper/config', () => ({
  getPortaisAtivos: vi.fn(async () => [portalHtml]),
}));

vi.mock('../lib/db/editais-store', () => ({
  saveEdital: vi.fn(async (ed: { id: string }) => ({ ...ed, deletedAt: null })),
  parseDateString: vi.fn(() => null),
}));

vi.mock('../lib/scraper/prosas-scraper', () => ({ buscarEditaisProsas: vi.fn(async () => []) }));
vi.mock('../lib/scraper/capta-scraper', () => ({ buscarEditaisCapta: vi.fn(async () => []) }));
vi.mock('../lib/scraper/portais-finep-cnpq-capes', () => ({
  buscarEditaisFinep: vi.fn(async () => []),
  buscarEditaisCNPq: vi.fn(async () => []),
  buscarEditaisCapes: vi.fn(async () => []),
  buscarEditaisMinisterioCiencia: vi.fn(async () => []),
}));
vi.mock('../lib/scraper/portal-generico', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/scraper/portal-generico')>();
  return {
    PORTAIS_COM_COLETOR_PROPRIO: original.PORTAIS_COM_COLETOR_PROPRIO,
    buscarEditaisPortalGenerico: vi.fn(async () => []),
  };
});

describe('busca de portais inclui os portais html cadastrados no banco', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('chama o coletor genérico com o portal html ativo', async () => {
    const { buscarEditaisPortais } = await import('../lib/scraper/fetcher');
    const { buscarEditaisPortalGenerico } = await import('../lib/scraper/portal-generico');

    await buscarEditaisPortais();

    expect(buscarEditaisPortalGenerico).toHaveBeenCalledWith(portalHtml);
  }, 15000);

  it('não chama o coletor genérico para portal do tipo rss', async () => {
    const config = await import('../lib/scraper/config');
    const { buscarEditaisPortais } = await import('../lib/scraper/fetcher');
    const { buscarEditaisPortalGenerico } = await import('../lib/scraper/portal-generico');
    vi.mocked(config.getPortaisAtivos).mockResolvedValueOnce([{ ...portalHtml, id: 'portal-rss', tipo: 'rss' }]);

    await buscarEditaisPortais();

    expect(buscarEditaisPortalGenerico).not.toHaveBeenCalled();
  }, 15000);

  it('não chama o coletor genérico para portal html que tem coletor próprio', async () => {
    const config = await import('../lib/scraper/config');
    const { buscarEditaisPortais } = await import('../lib/scraper/fetcher');
    const { buscarEditaisPortalGenerico } = await import('../lib/scraper/portal-generico');
    vi.mocked(config.getPortaisAtivos).mockResolvedValueOnce([{ ...portalHtml, id: 'capta', tipo: 'html' }]);

    await buscarEditaisPortais();

    expect(buscarEditaisPortalGenerico).not.toHaveBeenCalled();
  }, 15000);
});

describe('observador por portal na coleta', () => {
  const editalDe = (id: string) => ({ id, titulo: id, link: `https://x/${id}` }) as unknown as Edital;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const gravarEventos = () => {
    const eventos: string[] = [];
    const observador = {
      aoDefinirPortais: (nomes: string[]) => { eventos.push(`definir:${nomes.join('|')}`); },
      aoIniciarPortal: (nome: string) => { eventos.push(`iniciar:${nome}`); },
      aoConcluirPortal: (nome: string) => { eventos.push(`concluir:${nome}`); },
      aoFalharPortal: (nome: string, erro: string) => { eventos.push(`falhar:${nome}:${erro}`); },
    };
    return { eventos, observador };
  };

  it('informa a lista completa de portais antes da primeira consulta e avisa cada início e fim', async () => {
    const { buscarEditaisPortais } = await import('../lib/scraper/fetcher');
    const { eventos, observador } = gravarEventos();

    await buscarEditaisPortais(observador);

    expect(eventos[0]).toBe('definir:Prosas|Capta|FINEP|CNPq|CAPES|Min. Ciência|Portal Exemplo');
    expect(eventos.slice(1, 3)).toEqual(['iniciar:Prosas', 'concluir:Prosas']);
    expect(eventos.at(-1)).toBe('concluir:Portal Exemplo');
  }, 15000);

  it('um portal que falha vira falhou com a mensagem, e os seguintes continuam', async () => {
    const { buscarEditaisPortais } = await import('../lib/scraper/fetcher');
    const finep = await import('../lib/scraper/portais-finep-cnpq-capes');
    vi.mocked(finep.buscarEditaisFinep).mockRejectedValueOnce(new Error('fora do ar'));
    const { eventos, observador } = gravarEventos();

    await buscarEditaisPortais(observador);

    expect(eventos).toContain('falhar:FINEP:fora do ar');
    expect(eventos).toContain('iniciar:CNPq');
    expect(eventos).toContain('concluir:CNPq');
  }, 15000);

  it('sem observador, devolve os editais na ordem de consulta (próprios antes dos genéricos)', async () => {
    const { buscarEditaisPortais } = await import('../lib/scraper/fetcher');
    const prosas = await import('../lib/scraper/prosas-scraper');
    const finep = await import('../lib/scraper/portais-finep-cnpq-capes');
    const generico = await import('../lib/scraper/portal-generico');
    vi.mocked(prosas.buscarEditaisProsas).mockResolvedValueOnce([editalDe('P1')]);
    vi.mocked(finep.buscarEditaisFinep).mockResolvedValueOnce([editalDe('F1')]);
    vi.mocked(generico.buscarEditaisPortalGenerico).mockResolvedValueOnce([editalDe('G1')]);

    const editais = await buscarEditaisPortais();

    expect(editais.map((e) => e.id)).toEqual(['P1', 'F1', 'G1']);
  }, 15000);

  it('se o observador lançar ao iniciar um portal (cancelamento), a coleta para e o erro sai', async () => {
    const { buscarEditaisPortais } = await import('../lib/scraper/fetcher');
    const finep = await import('../lib/scraper/portais-finep-cnpq-capes');
    const observador = {
      aoIniciarPortal: (nome: string) => {
        if (nome === 'CNPq') throw new Error('cancelada pelo usuário');
      },
    };

    await expect(buscarEditaisPortais(observador)).rejects.toThrow('cancelada pelo usuário');
    expect(finep.buscarEditaisCapes).not.toHaveBeenCalled();
  }, 15000);
});
