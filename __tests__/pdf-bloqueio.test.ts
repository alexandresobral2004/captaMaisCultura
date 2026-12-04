import { describe, it, expect, vi, beforeEach } from 'vitest';

const axiosGet = vi.fn();
const linkBloqueadoMock = vi.fn();

vi.mock('axios', () => ({ default: { get: (...args: unknown[]) => axiosGet(...args) } }));
vi.mock('../lib/scraper/links-bloqueados', () => ({
  linkBloqueado: (...args: unknown[]) => linkBloqueadoMock(...args),
}));

import { baixarArquivo, baixarELerPDFEdital, UrlBloqueadaError } from '../lib/scraper/pdf-downloader';

describe('baixarArquivo e links bloqueados', () => {
  beforeEach(() => {
    axiosGet.mockReset();
    linkBloqueadoMock.mockReset();
  });

  it('não baixa uma URL bloqueada, mesmo quando ela aparece dentro de outra página', async () => {
    linkBloqueadoMock.mockResolvedValue(true);
    // Sem a checagem, o download aconteceria: o mock responde para o teste falhar pelo motivo certo
    axiosGet.mockResolvedValue({ data: Buffer.from('%PDF-1.4'), headers: { 'content-type': 'application/pdf' } });

    await expect(baixarArquivo('https://x.gov.br/arquivos/anexo.pdf')).rejects.toBeInstanceOf(UrlBloqueadaError);
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it('baixa normalmente quando a URL não está bloqueada', async () => {
    linkBloqueadoMock.mockResolvedValue(false);
    axiosGet.mockResolvedValue({ data: Buffer.from('%PDF-1.4'), headers: { 'content-type': 'application/pdf' } });

    const r = await baixarArquivo('https://x.gov.br/arquivos/anexo.pdf');
    expect(axiosGet).toHaveBeenCalledOnce();
    expect(r.buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });

  describe('link externo que é página HTML', () => {
    const PAGINA = 'https://x.gov.br/edital.html';
    const HTML_LONGO = `<html><body>${'texto do edital '.repeat(40)}</body></html>`;

    it('não acessa a página bloqueada, nem para procurar PDF nem para extrair texto', async () => {
      linkBloqueadoMock.mockImplementation(async (url: string) => url === PAGINA);
      axiosGet.mockResolvedValue({ data: HTML_LONGO, headers: {} });

      const r = await baixarELerPDFEdital('t-bloq', { linkExterno: PAGINA }, 'orgao', 'titulo', '2030-01-01');

      expect(axiosGet).not.toHaveBeenCalledWith(PAGINA, expect.anything());
      expect(r.fonte).toBe('sem_pdf');
    });

    it('acessa a página quando ela não está bloqueada (controle do teste acima)', async () => {
      linkBloqueadoMock.mockResolvedValue(false);
      axiosGet.mockResolvedValue({ data: HTML_LONGO, headers: {} });

      await baixarELerPDFEdital('t-livre', { linkExterno: PAGINA }, 'orgao', 'titulo', '2030-01-01');

      expect(axiosGet).toHaveBeenCalledWith(PAGINA, expect.anything());
    });
  });
});
