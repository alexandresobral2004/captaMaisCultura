import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../lib/scraper/pdf-downloader', () => ({
  baixarELerPDFEdital: vi.fn(async () => ({
    fonte: 'pdf_link',
    texto: 'EDITAL Nº 1/2026. Do objeto. Inscrições. Prazo.',
    caminhoArquivo: '/caminho/que/nao/existe.pdf',
    pdfUrlEncontrada: 'https://x.gov.br/edital-1.pdf',
    contentType: 'application/pdf',
    assinaturaPdf: true,
  })),
}));
vi.mock('../lib/scraper/validacao-documento', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/scraper/validacao-documento')>();
  return {
    ...original,
    validarDocumentoEdital: vi.fn(async () => ({ decisao: 'valido', etapa: 'jev', motivo: 'ok', termos: [], grupos: [] })),
  };
});
vi.mock('../lib/ai/scoring', () => ({
  calcularPontuacaoEdital: vi.fn(async () => ({ scoreFinal: 70, motivos: [], whitelist: { válido: false }, modoAnalise: 'completo' })),
}));
vi.mock('../lib/scraper/funil', () => ({ registrarDecisao: vi.fn() }));
vi.mock('../lib/scraper/padroes/carregar', () => ({ carregarPadroesAtivos: vi.fn(async () => []) }));
vi.mock('../lib/scraper/itens-baixados', () => ({ registrarItemBaixado: vi.fn(async () => {}) }));
vi.mock('../lib/scraper/tipo-item', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/scraper/tipo-item')>();
  return { ...original, classificarTipoItem: vi.fn(original.classificarTipoItem) };
});

import { prepararEdital } from '../lib/scraper/preparar-edital';
import { baixarELerPDFEdital } from '../lib/scraper/pdf-downloader';
import { registrarDecisao } from '../lib/scraper/funil';
import { carregarPadroesAtivos } from '../lib/scraper/padroes/carregar';
import { normalizarOrgao } from '../lib/scraper/padroes/orgao';
import { registrarItemBaixado } from '../lib/scraper/itens-baixados';
import { classificarTipoItem } from '../lib/scraper/tipo-item';
import { validarDocumentoEdital } from '../lib/scraper/validacao-documento';
import type { Edital } from '../lib/db/editais-store';
import type { PadraoAtivo } from '../lib/scraper/padroes/casar';

const edital = {
  id: 'e1', titulo: 'Chamada de apoio', orgao: 'CNPq', valor: 'A consultar', dataLimite: '2026-12-31',
  status: 'Aberto', link: 'https://x.gov.br/edital-1.pdf', descricao: '', criadoEm: '2026-10-19T00:00:00.000Z',
} as unknown as Edital;

// Padrão gerado que só aceita páginas de /editais/. O link deste edital é um PDF fora desse formato.
function padraoGerado(modo: 'observar' | 'aplicar'): PadraoAtivo {
  return {
    id: 5,
    origem: 'gerado',
    modo,
    orgao: normalizarOrgao('CNPq'),
    dominio: 'x.gov.br',
    regras: {
      orgao: normalizarOrgao('CNPq'),
      dominio: 'x.gov.br',
      regexUrl: '^https?://x\\.gov\\.br/editais/',
      regexCabecalho: null,
      palavrasObrigatorias: [],
      palavrasProibidas: [],
    },
  } as unknown as PadraoAtivo;
}

describe('prepararEdital com padrão em observar', () => {
  beforeEach(() => {
    vi.mocked(registrarDecisao).mockClear();
    vi.mocked(baixarELerPDFEdital).mockClear();
  });

  it('registra no funil que o link fora do padrão não seria baixado em aplicar, sem mudar o download', async () => {
    vi.mocked(carregarPadroesAtivos).mockResolvedValueOnce([padraoGerado('observar')]);

    const r = await prepararEdital({ ...edital });

    // Só registro: o download acontece e o status não muda
    expect(baixarELerPDFEdital).toHaveBeenCalledOnce();
    expect(r.campos.statusAnalise).toBe('pendente');
    const motivos = vi.mocked(registrarDecisao).mock.calls.map(([d]) => (d as { motivo: string }).motivo);
    expect(motivos.some((m) => m.includes('[observar] link fora do padrão #5'))).toBe(true);
  });

  it('não registra nada quando o link já casa o padrão', async () => {
    const casa = { ...padraoGerado('observar'), regras: { ...padraoGerado('observar').regras, regexUrl: '^https?://x\\.gov\\.br/edital-\\d+\\.pdf$' } };
    vi.mocked(carregarPadroesAtivos).mockResolvedValueOnce([casa as PadraoAtivo]);

    await prepararEdital({ ...edital });

    const motivos = vi.mocked(registrarDecisao).mock.calls.map(([d]) => (d as { motivo: string }).motivo);
    expect(motivos.some((m) => m.includes('[observar]'))).toBe(false);
  });
});

describe('prepararEdital com padrão em aplicar (fase 2)', () => {
  beforeEach(() => {
    vi.mocked(registrarDecisao).mockClear();
    vi.mocked(baixarELerPDFEdital).mockClear();
  });

  it('link direto fora do padrão não é baixado e vai para revisão humana', async () => {
    vi.mocked(carregarPadroesAtivos).mockResolvedValueOnce([padraoGerado('aplicar')]);

    const r = await prepararEdital({ ...edital });

    expect(baixarELerPDFEdital).not.toHaveBeenCalled();
    expect(r.campos.statusAnalise).toBe('duvida');
    const etapas = vi.mocked(registrarDecisao).mock.calls.map(([d]) => d as { etapa: string; resultado: string });
    expect(etapas.some((d) => d.etapa === 'padrao' && d.resultado === 'duvida')).toBe(true);
  });

  it('semente em aplicar nunca bloqueia: o download acontece', async () => {
    const semente = { ...padraoGerado('aplicar'), origem: 'semente' } as unknown as PadraoAtivo;
    vi.mocked(carregarPadroesAtivos).mockResolvedValueOnce([semente]);

    await prepararEdital({ ...edital });

    expect(baixarELerPDFEdital).toHaveBeenCalledOnce();
  });

  it('link que casa o padrão em aplicar é baixado normalmente', async () => {
    const casa = { ...padraoGerado('aplicar'), regras: { ...padraoGerado('aplicar').regras, regexUrl: '^https?://x\\.gov\\.br/edital-\\d+\\.pdf$' } } as unknown as PadraoAtivo;
    vi.mocked(carregarPadroesAtivos).mockResolvedValueOnce([casa]);

    await prepararEdital({ ...edital });

    expect(baixarELerPDFEdital).toHaveBeenCalledOnce();
  });
});

describe('prepararEdital grava o item baixado com tipo, cabeçalho e palavras-chave', () => {
  beforeEach(() => {
    vi.mocked(registrarItemBaixado).mockClear();
    vi.mocked(carregarPadroesAtivos).mockResolvedValue([]);
  });

  it('passa o tipo, o cabeçalho e as palavras do texto para registrarItemBaixado', async () => {
    await prepararEdital({ ...edital });

    expect(registrarItemBaixado).toHaveBeenCalledOnce();
    const [detalhes, , texto] = vi.mocked(registrarItemBaixado).mock.calls[0];
    expect(detalhes.tipoItem).toBe('edital_pdf');
    expect(texto?.cabecalho).toBe('EDITAL Nº 1/2026. Do objeto. Inscrições. Prazo.');
    expect(texto?.palavrasChave).toContain('Do objeto');
  });

  it('se a classificação lança, prepararEdital não lança e não grava o item', async () => {
    vi.mocked(classificarTipoItem).mockImplementationOnce(() => {
      throw new Error('falha simulada');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(prepararEdital({ ...edital })).resolves.toBeDefined();

    expect(registrarItemBaixado).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('prepararEdital com padrão de cabeçalho em observar (só registro)', () => {
  beforeEach(() => {
    vi.mocked(registrarDecisao).mockClear();
    vi.mocked(validarDocumentoEdital).mockClear();
    vi.mocked(carregarPadroesAtivos).mockResolvedValue([]);
  });

  const motivosRegistrados = () => vi.mocked(registrarDecisao).mock.calls.map(([d]) => (d as { motivo: string }).motivo);

  it('palavra proibida observada é registrada, não muda o status e não chega ao Jev como confirmação', async () => {
    vi.mocked(carregarPadroesAtivos).mockResolvedValueOnce([]);
    const semPadrao = await prepararEdital({ ...edital });

    const observar = { ...padraoGerado('observar'), regras: { ...padraoGerado('observar').regras, palavrasProibidas: ['prazo'] } } as PadraoAtivo;
    vi.mocked(carregarPadroesAtivos).mockResolvedValueOnce([observar]);
    vi.mocked(registrarDecisao).mockClear();
    vi.mocked(validarDocumentoEdital).mockClear();
    const comPadrao = await prepararEdital({ ...edital });

    expect(motivosRegistrados().some((m) => m.startsWith('[observar] palavra proibida "prazo"'))).toBe(true);
    expect(comPadrao.campos.statusAnalise).toBe(semPadrao.campos.statusAnalise);
    expect(vi.mocked(validarDocumentoEdital).mock.calls[0][2]).toEqual({ padraoConfirma: undefined });
  });

  it('padrão observar com mais de 20 acertos que casa o cabeçalho gera o registro e o Jev continua sendo chamado', async () => {
    const confirmador = {
      ...padraoGerado('observar'),
      acertos: 25,
      regras: { ...padraoGerado('observar').regras, regexCabecalho: '^EDITAL N' },
    } as PadraoAtivo;
    vi.mocked(carregarPadroesAtivos).mockResolvedValueOnce([confirmador]);

    await prepararEdital({ ...edital });

    expect(motivosRegistrados().some((m) => m.includes('[observar] padrão #5 confirmaria o documento'))).toBe(true);
    expect(validarDocumentoEdital).toHaveBeenCalledOnce();
  });
});
