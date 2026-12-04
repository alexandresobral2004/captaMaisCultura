import { describe, it, expect, beforeAll } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';

// Banco SQLite temporário: o caminho de busca manual precisa funcionar no dev local (sem DATABASE_URL).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'busca-manual-'));
process.env.DATABASE_PATH = path.join(dir, 'teste.db');
delete process.env.DATABASE_URL;

describe('busca manual no SQLite (dev local)', () => {
  let iniciarBuscaManualAsync: typeof import('../lib/scraper/controle-busca').iniciarBuscaManualAsync;

  beforeAll(async () => {
    ({ iniciarBuscaManualAsync } = await import('../lib/scraper/controle-busca'));
  });

  it('enfileira a busca e devolve o jobId, sem erro de transação', async () => {
    const resultado = await iniciarBuscaManualAsync();
    expect(resultado.ok).toBe(true);
    if (resultado.ok) expect(typeof resultado.jobId).toBe('string');
  });

  it('com uma busca já pendente, a segunda responde em_andamento (não erro)', async () => {
    const segunda = await iniciarBuscaManualAsync();
    expect(segunda.ok).toBe(false);
    if (!segunda.ok) expect(segunda.motivo).toBe('em_andamento');
  });
});
