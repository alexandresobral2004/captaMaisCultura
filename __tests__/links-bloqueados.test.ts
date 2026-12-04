import { describe, it, expect, beforeAll } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';

// Banco SQLite temporário, como em padroes-scripts.test.ts.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'links-bloqueados-'));
process.env.DATABASE_PATH = path.join(dir, 'teste.db');
delete process.env.DATABASE_URL;

const URL_EDITAL = 'https://fomento.gov.br/chamadas/2026/edital-arte-01.pdf';
const AGORA = '2026-12-04T10:00:00.000Z';

describe('links bloqueados (SQLite)', () => {
  let isEditalExcluido: typeof import('../lib/db/editais-store').isEditalExcluido;
  let bloquearLinks: typeof import('../lib/scraper/links-bloqueados').bloquearLinks;
  let desbloquearLinks: typeof import('../lib/scraper/links-bloqueados').desbloquearLinks;
  let linkBloqueado: typeof import('../lib/scraper/links-bloqueados').linkBloqueado;
  let planejar: typeof import('../lib/scraper/validacao-edital').planejarValidacao;

  beforeAll(async () => {
    ({ isEditalExcluido } = await import('../lib/db/editais-store'));
    ({ bloquearLinks, desbloquearLinks, linkBloqueado } = await import('../lib/scraper/links-bloqueados'));
    ({ planejarValidacao: planejar } = await import('../lib/scraper/validacao-edital'));
  });

  const planoInvalido = () => planejar({
    status: 'invalido',
    motivo: 'Não é edital',
    edital: { id: 'ed-bloq', titulo: 'Notícia', link: URL_EDITAL, fonteConteudo: 'pdf_s3', orgao: 'fundacao nacional das artes' },
    item: {
      urlDocumento: URL_EDITAL,
      dominio: 'fomento.gov.br',
      tipoItem: 'edital_pdf',
      cabecalho: 'Notícia',
      palavrasChave: ['arte'],
    },
    funil: [],
    padroes: [],
    validos: [],
  });

  it('isEditalExcluido é verdadeiro para link bloqueado, mesmo com variante de utm e fragmento', async () => {
    await bloquearLinks(planoInvalido().bloqueios, 'admin@teste', AGORA);
    expect(await isEditalExcluido('id-novo', URL_EDITAL)).toBe(true);
    expect(await isEditalExcluido('id-novo', `${URL_EDITAL}?utm_source=x#topo`)).toBe(true);
    expect(await linkBloqueado(URL_EDITAL)).toBe(true);
  });

  it('não bloqueia outro documento do mesmo domínio', async () => {
    expect(await isEditalExcluido('id-novo', 'https://fomento.gov.br/chamadas/2026/edital-arte-02.pdf')).toBe(false);
  });

  it('isEditalExcluido volta a ser falso depois de desbloquear', async () => {
    const chaves = planoInvalido().bloqueios.map((b) => b.chave);
    await desbloquearLinks(chaves, AGORA);
    expect(await isEditalExcluido('id-novo', URL_EDITAL)).toBe(false);
  });

  it('bloquear de novo a mesma URL não duplica a linha', async () => {
    await bloquearLinks(planoInvalido().bloqueios, 'admin@teste', AGORA);
    await bloquearLinks(planoInvalido().bloqueios, 'admin@teste', AGORA);
    expect(await linkBloqueado(URL_EDITAL)).toBe(true);
    const { getRawDb } = await import('../lib/database/db');
    const n = (getRawDb().prepare('SELECT COUNT(*) AS n FROM links_bloqueados WHERE dominio = ?').get('fomento.gov.br') as { n: number }).n;
    expect(n).toBe(1);
  });
});
