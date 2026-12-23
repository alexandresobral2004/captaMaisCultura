import { describe, expect, it } from 'vitest';
import { montarItemFailFast } from '../../lib/busca-failfast/fase7-governance/item-baixado';

describe('item baixado do motor Fail-Fast', () => {
  const base = { editalId: 'e1', orgao: 'Secult CE', titulo: 'Edital 01/2026', link: 'https://www.secult.ce.gov.br/edital' };
  const texto = 'EDITAL DE CHAMAMENTO PÚBLICO Nº 01/2026. Inscrições abertas para projetos culturais.';

  it('PDF: usa o domínio do documento, hash do buffer e cabeçalho', () => {
    const r = montarItemFailFast({
      ...base,
      fonteConteudo: 'pdf_link',
      documento: {
        formato: 'pdf', textoLimpo: texto, totalPalavras: 12, bufferPdf: Buffer.from('%PDF-1.4 x'),
        urlFinalDocumento: 'https://arquivos.secult.ce.gov.br/e.pdf', tamanhoBytes: 10,
      },
    });
    expect(r.detalhes.dominio).toBe('arquivos.secult.ce.gov.br');
    expect(r.detalhes.formato).toBe('pdf');
    expect(r.detalhes.hashSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.cabecalho).toBe(texto);
  });

  it('HTML: sem urlDocumento, domínio do link e hash do texto', () => {
    const r = montarItemFailFast({
      ...base,
      fonteConteudo: 'html_link',
      documento: { formato: 'html', textoLimpo: texto, totalPalavras: 12, urlFinalDocumento: base.link, tamanhoBytes: 80 },
    });
    expect(r.detalhes.urlDocumento).toBeNull();
    expect(r.detalhes.dominio).toBe('www.secult.ce.gov.br');
    expect(r.detalhes.formato).toBe('html');
  });
});
