import { describe, it, expect, beforeAll } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import type { DetalhesTipoItem } from '../lib/scraper/pipeline-logger';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'itens-repetido-'));
process.env.DATABASE_PATH = path.join(dir, 'teste.db');
delete process.env.DATABASE_URL;

const base: DetalhesTipoItem = {
  editalId: 'ed-1',
  portal: 'CNPQ',
  titulo: 'Chamada 33/2026',
  urlOrigem: 'https://www.gov.br/cnpq/chamada-33',
  urlDocumento: 'https://www.gov.br/cnpq/anexo.pdf',
  dominio: 'www.gov.br',
  fonte: 'pdf_link',
  formato: 'pdf',
  formatoSuspeito: false,
  tipoItem: 'edital_pdf',
  tipoConfianca: 0.9,
  tipoMotivo: 'teste',
  tamanhoBytes: 1234,
  hashSha256: 'hash-repetido',
};

describe('editalComMesmoArquivo: PDF repetido entre editais', () => {
  let registrarItemBaixado: typeof import('../lib/scraper/itens-baixados').registrarItemBaixado;
  let editalComMesmoArquivo: typeof import('../lib/scraper/itens-baixados').editalComMesmoArquivo;

  beforeAll(async () => {
    ({ registrarItemBaixado, editalComMesmoArquivo } = await import('../lib/scraper/itens-baixados'));
    await registrarItemBaixado({ ...base }, 'job-1');
  });

  it('acha o edital que já gravou o mesmo hash, para outro edital', async () => {
    expect(await editalComMesmoArquivo('hash-repetido', 'ed-2')).toBe('ed-1');
  });

  it('não se compara com o próprio edital (rescan do mesmo edital não descarta)', async () => {
    expect(await editalComMesmoArquivo('hash-repetido', 'ed-1')).toBeNull();
  });

  it('hash desconhecido ou vazio não descarta', async () => {
    expect(await editalComMesmoArquivo('outro-hash', 'ed-2')).toBeNull();
    expect(await editalComMesmoArquivo('', 'ed-2')).toBeNull();
  });
});
