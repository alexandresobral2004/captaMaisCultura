import { describe, it, expect } from 'vitest';
import { diagnosticarPassagem, planejarValidacao, sugerirCorrecao } from '../lib/scraper/validacao-edital';
import { validarRegexSegura } from '../lib/scraper/padroes/regex-segura';
import type { AmostraPadrao } from '../lib/scraper/padroes/tipos';
import type { RegrasAvaliadas } from '../lib/scraper/padroes/avaliador';

const URL_EDITAL = 'https://fomento.gov.br/chamadas/2026/edital-arte-01.pdf';

const amostra: AmostraPadrao = {
  url: URL_EDITAL,
  cabecalho: 'Edital de Arte',
  palavrasChave: ['arte', 'bolsa'],
  status: 'invalido',
  orgao: 'fundacao nacional das artes',
  dominio: 'fomento.gov.br',
  tipoItem: 'edital_pdf',
};

const padraoDeChamadas: RegrasAvaliadas = {
  orgao: 'fundacao nacional das artes',
  dominio: 'fomento.gov.br',
  regexUrl: '^https?://(www\\.)?fomento\\.gov\\.br/chamadas/20\\d\\d/edital-arte-\\d+\\.pdf$',
  regexCabecalho: null,
  palavrasObrigatorias: [],
  palavrasProibidas: [],
};

const semPadrao: RegrasAvaliadas[] = [];

describe('diagnosticarPassagem', () => {
  it('aponta o padrão quando um padrão casou, mesmo com documento aprovado pelo Jev', () => {
    const r = diagnosticarPassagem({
      fonteConteudo: 'pdf_s3',
      funil: [{ etapa: 'documento', resultado: 'passou', probabilidade: 0.9 }],
      amostra,
      padroes: [padraoDeChamadas],
    });
    expect(r.etapaLiberou).toBe('padrao');
  });

  it('aponta documento_jev quando o documento passou com probabilidade do Jev', () => {
    const r = diagnosticarPassagem({
      fonteConteudo: 'pdf_s3',
      funil: [{ etapa: 'documento', resultado: 'passou', probabilidade: 0.9 }],
      amostra,
      padroes: semPadrao,
    });
    expect(r.etapaLiberou).toBe('documento_jev');
  });

  it('aponta documento_palavras quando o documento passou só por palavras', () => {
    const r = diagnosticarPassagem({
      fonteConteudo: 'pdf_s3',
      funil: [{ etapa: 'documento', resultado: 'passou', probabilidade: null }],
      amostra,
      padroes: semPadrao,
    });
    expect(r.etapaLiberou).toBe('documento_palavras');
  });

  it('sem etapa de documento, aponta a fonte do conteúdo', () => {
    const r = diagnosticarPassagem({ fonteConteudo: 'html_link', funil: [], amostra, padroes: semPadrao });
    expect(r.etapaLiberou).toBe('pdf_no_html');
  });
});

describe('sugerirCorrecao', () => {
  const validos: AmostraPadrao[] = [
    { ...amostra, url: 'https://fomento.gov.br/chamadas/2026/edital-teatro-02.pdf', status: 'valido', cabecalho: 'Chamada de teatro', palavrasChave: ['teatro'] },
    { ...amostra, url: 'https://fomento.gov.br/chamadas/2025/edital-danca-03.pdf', status: 'valido', cabecalho: 'Chamada de danca', palavrasChave: ['danca'] },
  ];

  it('não sugere palavra que já aparece nos válidos', () => {
    const s = sugerirCorrecao({ titulo: 'Edital de Arte e Teatro', url: URL_EDITAL, validos });
    expect(s.palavrasAusentes).not.toContain('teatro');
    expect(s.palavrasAusentes).toContain('arte');
  });

  it('a regex de exclusão passa na validação de segurança e não casa os válidos', () => {
    const s = sugerirCorrecao({
      titulo: 'Noticia sobre arte',
      url: 'https://fomento.gov.br/noticias/arte-em-cartaz',
      validos,
    });
    expect(s.regexExclusao).not.toBeNull();
    const checagem = validarRegexSegura(s.regexExclusao ?? '');
    expect(checagem.ok).toBe(true);
    if (checagem.ok) {
      expect(checagem.regex.test('https://fomento.gov.br/noticias/arte-em-cartaz')).toBe(true);
      validos.forEach((v) => expect(checagem.regex.test(v.url)).toBe(false));
    }
  });
});

describe('planejarValidacao', () => {
  const edital = { id: 'ed-1', titulo: 'Edital de Arte', link: URL_EDITAL, fonteConteudo: 'pdf_s3', orgao: 'fundacao nacional das artes' };
  const item = {
    urlDocumento: URL_EDITAL,
    dominio: 'fomento.gov.br',
    tipoItem: 'edital_pdf' as const,
    cabecalho: 'Edital de Arte',
    palavrasChave: ['arte', 'bolsa'],
    decisaoDocumento: 'passou',
  };

  it('Inválido gera bloqueio exato por URL normalizada, com etapa e sugestão', () => {
    const plano = planejarValidacao({
      status: 'invalido',
      motivo: 'Não é edital',
      edital,
      item,
      funil: [{ etapa: 'documento', resultado: 'passou', probabilidade: 0.9 }],
      padroes: [],
      validos: [],
    });
    expect(plano.bloqueios.length).toBe(1);
    expect(plano.bloqueios[0].etapaLiberou).toBe('documento_jev');
    expect(plano.bloqueios[0].sugestao).not.toBeNull();
    expect(plano.statusItens).toBe('invalido');
    expect(plano.desbloquear).toEqual([]);
  });

  it('Válido desbloqueia as chaves e não cria bloqueio', () => {
    const plano = planejarValidacao({
      status: 'valido',
      motivo: null,
      edital,
      item,
      funil: [],
      padroes: [],
      validos: [],
    });
    expect(plano.bloqueios).toEqual([]);
    expect(plano.desbloquear.length).toBeGreaterThan(0);
    expect(plano.statusItens).toBe('valido');
    expect(plano.recalcularSemente).toBe(true);
  });

  it('é idempotente: o mesmo Inválido gera o mesmo plano', () => {
    const entrada = { status: 'invalido' as const, motivo: null, edital, item, funil: [], padroes: [], validos: [] };
    expect(planejarValidacao(entrada)).toEqual(planejarValidacao(entrada));
  });
});
