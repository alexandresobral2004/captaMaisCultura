import { describe, it, expect, vi } from 'vitest';
import { avaliarCabecalho, ACERTOS_PARA_PULAR_JEV, JANELA_CABECALHO } from '../lib/scraper/padroes/documento';
import { validarDocumentoEdital } from '../lib/scraper/validacao-documento';
import type { PadraoAtivo } from '../lib/scraper/padroes/casar';

function padrao(over: Partial<PadraoAtivo> & { regexCabecalho?: string | null; palavrasProibidas?: string[] } = {}): PadraoAtivo {
  const { regexCabecalho = '^EDITAL N', palavrasProibidas = [], ...resto } = over;
  return {
    id: 1,
    origem: 'gerado',
    modo: 'aplicar',
    acertos: ACERTOS_PARA_PULAR_JEV + 5,
    orgao: 'cnpq',
    dominio: 'x.gov.br',
    regras: {
      orgao: 'cnpq',
      dominio: 'x.gov.br',
      regexUrl: null,
      regexCabecalho,
      palavrasObrigatorias: [],
      palavrasProibidas,
    },
    ...resto,
  } as PadraoAtivo;
}

const CABECALHO_DE_EDITAL = 'EDITAL Nº 12/2026. DO OBJETO: selecionar propostas.';

describe('avaliarCabecalho (decisão de padrão sobre o cabeçalho)', () => {
  it('confirma quando o padrão aplica, tem acertos acima do mínimo e o cabeçalho casa', () => {
    expect(avaliarCabecalho([padrao({ id: 9 })], CABECALHO_DE_EDITAL).confirma?.id).toBe(9);
  });

  it('não confirma com acertos iguais ao mínimo (regra é "mais de")', () => {
    expect(avaliarCabecalho([padrao({ acertos: ACERTOS_PARA_PULAR_JEV })], CABECALHO_DE_EDITAL).confirma).toBeNull();
  });

  it('não confirma quando o cabeçalho não casa', () => {
    expect(avaliarCabecalho([padrao()], 'Notícia: prefeitura abre inscrições').confirma).toBeNull();
  });

  it('semente nunca confirma, mesmo em aplicar', () => {
    expect(avaliarCabecalho([padrao({ origem: 'semente' })], CABECALHO_DE_EDITAL).confirma).toBeNull();
  });

  it('padrão em observar nunca confirma', () => {
    expect(avaliarCabecalho([padrao({ modo: 'observar' })], CABECALHO_DE_EDITAL).confirma).toBeNull();
  });

  it('palavra proibida no cabeçalho descarta, sem diferenciar acento nem maiúscula', () => {
    const r = avaliarCabecalho([padrao({ palavrasProibidas: ['resultado'] })], 'EDITAL Nº 1. RESULTADO preliminar');
    expect(r.proibida?.palavra).toBe('resultado');
  });

  it('palavra proibida além da janela de cabeçalho não descarta', () => {
    const cauda = 'x'.repeat(JANELA_CABECALHO) + ' resultado';
    const r = avaliarCabecalho([padrao({ palavrasProibidas: ['resultado'] })], CABECALHO_DE_EDITAL + cauda);
    expect(r.proibida).toBeNull();
  });

  it('conflito: um padrão confirma e outro proíbe, então nenhum vale', () => {
    const confirma = padrao({ id: 1 });
    const proibe = padrao({ id: 2, regexCabecalho: null, palavrasProibidas: ['resultado'] });
    const r = avaliarCabecalho([confirma, proibe], 'EDITAL Nº 1. RESULTADO');
    expect(r.confirma).toBeNull();
    expect(r.proibida).toBeNull();
  });
});

describe('validarDocumentoEdital com padrão que confirma', () => {
  const doc = {
    titulo: 'Edital 12/2026 - pesquisa',
    orgao: 'CNPq',
    texto: `${CABECALHO_DE_EDITAL} DAS INSCRIÇÕES: prazo até 30/11/2026. Recursos financeiros: R$ 200.000,00. Critérios de avaliação.`,
  };

  it('válido por padrão, sem chamar o Jev', async () => {
    const julgar = vi.fn(async () => 0.1);
    const r = await validarDocumentoEdital(doc, julgar, { padraoConfirma: { id: 9 } });
    expect(julgar).not.toHaveBeenCalled();
    expect(r.decisao).toBe('valido');
    expect(r.etapa).toBe('padrao');
  });

  it('sem confirmação, o Jev é consultado normalmente', async () => {
    const julgar = vi.fn(async () => 0.95);
    await validarDocumentoEdital(doc, julgar);
    expect(julgar).toHaveBeenCalledOnce();
  });

  it('confirmação não passa pela regra de grupos: sem palavras suficientes, o Jev decide', async () => {
    const julgar = vi.fn(async () => 0.1);
    const r = await validarDocumentoEdital({ ...doc, texto: 'Diretoria se reúne às terças.' }, julgar, { padraoConfirma: { id: 9 } });
    expect(r.etapa).not.toBe('padrao');
    expect(r.decisao).toBe('descartado');
  });
});

describe('avaliarCabecalho em modo observar (só registro)', () => {
  it('padrão observar com palavra proibida devolve a proibição', () => {
    const r = avaliarCabecalho([padrao({ id: 7, modo: 'observar', palavrasProibidas: ['resultado'] })], 'EDITAL Nº 1. RESULTADO', 'observar');
    expect(r.proibida?.padrao.id).toBe(7);
  });

  it('o mesmo padrão observar é ignorado em aplicar', () => {
    const r = avaliarCabecalho([padrao({ modo: 'observar', palavrasProibidas: ['resultado'] })], 'EDITAL Nº 1. RESULTADO', 'aplicar');
    expect(r.proibida).toBeNull();
  });

  it('padrão aplicar não entra quando se avalia em observar', () => {
    const r = avaliarCabecalho([padrao({ modo: 'aplicar', palavrasProibidas: ['resultado'] })], 'EDITAL Nº 1. RESULTADO', 'observar');
    expect(r.proibida).toBeNull();
  });

  it('semente nunca entra, nem em observar', () => {
    const r = avaliarCabecalho([padrao({ origem: 'semente', modo: 'observar', palavrasProibidas: ['resultado'] })], 'EDITAL Nº 1. RESULTADO', 'observar');
    expect(r.proibida).toBeNull();
  });

  it('padrão observar que casa o cabeçalho com mais de 20 acertos aparece como confirmação', () => {
    expect(avaliarCabecalho([padrao({ id: 8, modo: 'observar' })], CABECALHO_DE_EDITAL, 'observar').confirma?.id).toBe(8);
  });
});
