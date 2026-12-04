import { describe, it, expect } from 'vitest';
import { classificarTipoItem, type EntradaTipoItem } from '../lib/scraper/tipo-item';

function entrada(parcial: Partial<EntradaTipoItem>): EntradaTipoItem {
  return {
    fonte: 'pdf_link',
    assinaturaPdf: true,
    contentType: 'application/pdf',
    titulo: 'Seleção de bolsistas',
    texto: 'Texto qualquer do documento sem marcas especiais.',
    ...parcial,
  };
}

describe('classificarTipoItem', () => {
  it('chamada pública que cita submissão de projetos continua chamada_publica', () => {
    const r = classificarTipoItem(entrada({
      titulo: 'Seleção cultural',
      texto: 'CHAMADA PÚBLICA Nº 01/2026 para submissão de projetos culturais. Envio de propostas até 30/12/2026.',
    }));
    expect(r.tipoItem).toBe('chamada_publica');
  });

  it('edital com "N.º" antes do número é reconhecido como edital_pdf', () => {
    const r = classificarTipoItem(entrada({
      titulo: 'Fomento cultural',
      texto: 'EDITAL N.º 12/2026. Seleção de projetos culturais.',
    }));
    expect(r.tipoItem).toBe('edital_pdf');
  });

  it('PDF com cabeçalho de edital numerado vira edital_pdf', () => {
    const r = classificarTipoItem(entrada({
      texto: 'EDITAL Nº 12/2026. Seleção pública de projetos culturais. Inscrições abertas.',
    }));
    expect(r.tipoItem).toBe('edital_pdf');
    expect(r.formato).toBe('pdf');
    expect(r.formatoSuspeito).toBe(false);
    expect(r.tipoConfianca).toBeGreaterThan(0.5);
    expect(r.tipoMotivo).toContain('12/2026');
  });

  it('texto de página HTML com cabeçalho de edital vira edital_html', () => {
    const r = classificarTipoItem(entrada({
      fonte: 'html_link',
      assinaturaPdf: false,
      contentType: 'text/html',
      texto: 'Edital 05/2026 - Fomento à cultura. Prazo de inscrição até dezembro.',
    }));
    expect(r.tipoItem).toBe('edital_html');
    expect(r.formato).toBe('html');
  });

  it('chamada pública vale em qualquer formato', () => {
    const r = classificarTipoItem(entrada({
      fonte: 'pdf_s3',
      texto: 'CHAMADA PÚBLICA Nº 01/2026 para seleção de artistas.',
    }));
    expect(r.tipoItem).toBe('chamada_publica');
    const htmlR = classificarTipoItem(entrada({
      fonte: 'html_link',
      assinaturaPdf: false,
      contentType: 'text/html',
      texto: 'Chamamento público para credenciamento de oficineiros.',
    }));
    expect(htmlR.tipoItem).toBe('chamada_publica');
  });

  it('chamada de submissão sem cabeçalho de edital numerado vira chamada_submissao', () => {
    const r = classificarTipoItem(entrada({
      texto: 'Submissão de projetos para o festival. Envie sua proposta até o fim do mês.',
    }));
    expect(r.tipoItem).toBe('chamada_submissao');
  });

  it('"edital de chamada pública" vira chamada_publica (precedência)', () => {
    const r = classificarTipoItem(entrada({
      texto: 'EDITAL DE CHAMADA PÚBLICA Nº 3/2026 para apoio a grupos.',
    }));
    expect(r.tipoItem).toBe('chamada_publica');
  });

  it('cabeçalho com chamada pública e edital numerado, sem a frase de precedência, é indefinido', () => {
    const r = classificarTipoItem(entrada({
      texto: 'Chamada Pública 01/2026 de artistas. Edital 05/2026 do programa de fomento.',
    }));
    expect(r.tipoItem).toBe('indefinido');
    expect(r.tipoConfianca).toBeLessThan(0.5);
  });

  it('sem nenhuma regra casando é indefinido', () => {
    const r = classificarTipoItem(entrada({ texto: 'Notícia sobre o resultado da semana.' }));
    expect(r.tipoItem).toBe('indefinido');
  });

  it('a regra de edital só olha o cabeçalho (primeiros ~2000 caracteres)', () => {
    const r = classificarTipoItem(entrada({
      texto: `${'Lorem ipsum. '.repeat(200)} EDITAL 9/2026 no fim do documento.`,
    }));
    expect(r.tipoItem).toBe('indefinido');
  });

  it('Content-Type PDF sem assinatura %PDF- marca formato_suspeito', () => {
    const r = classificarTipoItem(entrada({
      fonte: 'pdf_link',
      assinaturaPdf: false,
      contentType: 'application/pdf',
      texto: 'EDITAL 2/2026. Objeto e prazos.',
    }));
    expect(r.formatoSuspeito).toBe(true);
    expect(r.formato).toBe('html');
  });

  it('descrição da API vira indefinido, mesmo com texto de edital', () => {
    const r = classificarTipoItem(entrada({
      fonte: 'descricao_api',
      assinaturaPdf: false,
      contentType: undefined,
      texto: 'EDITAL 7/2026. Descrição completa da oportunidade.',
    }));
    expect(r.formato).toBe('descricao_api');
    expect(r.tipoItem).toBe('indefinido');
  });

  it('sem PDF e sem texto vira indefinido com formato nenhum', () => {
    const r = classificarTipoItem(entrada({
      fonte: 'sem_pdf',
      assinaturaPdf: false,
      contentType: undefined,
      texto: '',
    }));
    expect(r.formato).toBe('nenhum');
    expect(r.tipoItem).toBe('indefinido');
  });
});
