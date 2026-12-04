import { describe, it, expect, beforeAll } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import type { DetalhesTipoItem } from '../lib/scraper/pipeline-logger';

// Banco SQLite temporário, como em busca-manual-sqlite.test.ts.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'itens-baixados-'));
process.env.DATABASE_PATH = path.join(dir, 'teste.db');
delete process.env.DATABASE_URL;

const base: DetalhesTipoItem = {
  editalId: 'ed-1',
  portal: 'FUNCULTURA',
  titulo: 'Edital 12/2026',
  urlOrigem: 'https://portal.gov/edital-12',
  urlDocumento: 'https://portal.gov/edital-12.pdf',
  dominio: 'portal.gov',
  fonte: 'pdf_link',
  formato: 'pdf',
  formatoSuspeito: false,
  tipoItem: 'edital_pdf',
  tipoConfianca: 0.9,
  tipoMotivo: 'edital "edital 12/2026" (cabecalho)',
  tamanhoBytes: 1234,
  hashSha256: 'hash-a',
};

describe('itens_baixados (SQLite)', () => {
  let registrarItemBaixado: typeof import('../lib/scraper/itens-baixados').registrarItemBaixado;
  let listarItensBaixados: typeof import('../lib/scraper/itens-baixados').listarItensBaixados;
  let validarItemBaixado: typeof import('../lib/scraper/itens-baixados').validarItemBaixado;
  let montarValidacao: typeof import('../lib/scraper/itens-baixados').montarValidacao;
  let lerPalavrasChave: typeof import('../lib/scraper/itens-baixados').lerPalavrasChave;
  let getRawDb: typeof import('../lib/database/db').getRawDb;

  beforeAll(async () => {
    ({ registrarItemBaixado, listarItensBaixados, validarItemBaixado, montarValidacao, lerPalavrasChave } = await import('../lib/scraper/itens-baixados'));
    ({ getRawDb } = await import('../lib/database/db'));
  });

  it('grava o item baixado com status pendente', async () => {
    await registrarItemBaixado({ ...base }, 'job-1');
    expect(contar()).toBe(1);
    const linha = getRawDb().prepare('SELECT tipo_item, status_validacao FROM itens_baixados').get() as any;
    expect(linha.tipo_item).toBe('edital_pdf');
    expect(linha.status_validacao).toBe('pendente');
  });

  it('o mesmo edital com o mesmo arquivo não duplica e preserva a validação do admin', async () => {
    getRawDb().prepare(
      "UPDATE itens_baixados SET status_validacao = 'valido', validado_por = 'admin' WHERE edital_id = 'ed-1'"
    ).run();
    await registrarItemBaixado({ ...base, tipoItem: 'chamada_publica', tipoConfianca: 0.7 }, 'job-1');
    expect(contar()).toBe(1);
    const linha = getRawDb().prepare(
      'SELECT tipo_item, status_validacao, validado_por FROM itens_baixados'
    ).get() as any;
    expect(linha.tipo_item).toBe('chamada_publica');
    expect(linha.status_validacao).toBe('valido');
    expect(linha.validado_por).toBe('admin');
  });

  it('montarValidacao: válido zera o motivo; motivo em branco vira null', () => {
    const agora = '2026-12-03T10:00:00.000Z';
    expect(montarValidacao({ status: 'valido', motivo: 'qualquer coisa', usuarioId: 'admin-1' }, agora)).toEqual({
      statusValidacao: 'valido',
      motivoValidacao: null,
      validadoPor: 'admin-1',
      validadoEm: agora,
      atualizadoEm: agora,
    });
    expect(montarValidacao({ status: 'invalido', motivo: '   ', usuarioId: 'admin-1' }, agora).motivoValidacao).toBeNull();
    expect(montarValidacao({ status: 'invalido', motivo: '  notícia  ', usuarioId: 'admin-1' }, agora).motivoValidacao).toBe('notícia');
  });

  it('lerPalavrasChave aceita só lista de texto; o resto vira lista vazia', () => {
    expect(lerPalavrasChave('["edital","inscrições"]')).toEqual(['edital', 'inscrições']);
    expect(lerPalavrasChave(null)).toEqual([]);
    expect(lerPalavrasChave('texto solto')).toEqual([]);
    expect(lerPalavrasChave('{"a":1}')).toEqual([]);
    expect(lerPalavrasChave('[1,2]')).toEqual([]);
  });

  it('listarItensBaixados pagina pelo total e filtra por tipo', async () => {
    getRawDb().exec('DELETE FROM itens_baixados');
    await registrarItemBaixado({ ...base, hashSha256: 'hash-p1' }, 'job-1');
    await registrarItemBaixado({ ...base, hashSha256: 'hash-p2' }, 'job-1');
    await registrarItemBaixado({ ...base, hashSha256: 'hash-p3', tipoItem: 'chamada_publica' }, 'job-1');

    const pagina = await listarItensBaixados({ status: 'pendente', page: 1, limit: 2 });
    expect(pagina.total).toBe(3);
    expect(pagina.data).toHaveLength(2);

    const chamadas = await listarItensBaixados({ status: 'todos', tipoItem: 'chamada_publica', page: 1, limit: 20 });
    expect(chamadas.total).toBe(1);
    expect(chamadas.data[0]?.tipoItem).toBe('chamada_publica');
  });

  it('validarItemBaixado repetido dá o mesmo estado e null para id inexistente', async () => {
    const { data } = await listarItensBaixados({ status: 'todos', page: 1, limit: 1 });
    const primeiro = data[0];
    if (!primeiro) throw new Error('esperava ao menos um item');

    const entrada = { status: 'invalido' as const, motivo: ' notícia ', usuarioId: 'admin-1' };
    await validarItemBaixado(primeiro.id, entrada);
    const segunda = await validarItemBaixado(primeiro.id, entrada);

    expect(segunda?.statusValidacao).toBe('invalido');
    expect(segunda?.motivoValidacao).toBe('notícia');
    expect(segunda?.validadoPor).toBe('admin-1');
    expect(getRawDb().prepare('SELECT COUNT(*) AS n FROM itens_baixados WHERE id = ?').get(primeiro.id)).toEqual({ n: 1 });
    expect(await validarItemBaixado(999999, entrada)).toBeNull();
  });

  it('grava cabeçalho e palavras-chave e os devolve pela busca', async () => {
    await registrarItemBaixado({ ...base, editalId: 'ed-3', hashSha256: 'hash-c' }, 'job-1', {
      cabecalho: 'EDITAL DE CHAMAMENTO PÚBLICO 01/2026',
      palavrasChave: ['edital', 'chamamento público'],
    });
    const { data } = await listarItensBaixados({ status: 'todos', page: 1, limit: 50 });
    const item = data.find((i) => i.editalId === 'ed-3');
    expect(item?.cabecalho).toBe('EDITAL DE CHAMAMENTO PÚBLICO 01/2026');
    expect(item?.palavrasChave).toEqual(['edital', 'chamamento público']);
  });

  it('o mesmo arquivo registrado de novo atualiza cabeçalho e palavras e mantém a validação', async () => {
    const { data } = await listarItensBaixados({ status: 'todos', page: 1, limit: 50 });
    const item = data.find((i) => i.editalId === 'ed-3');
    if (!item) throw new Error('esperava o item ed-3');
    await validarItemBaixado(item.id, { status: 'valido', usuarioId: 'admin-1' });

    await registrarItemBaixado({ ...base, editalId: 'ed-3', hashSha256: 'hash-c' }, 'job-2', {
      cabecalho: 'NOVO CABEÇALHO',
      palavrasChave: ['objeto'],
    });
    const depois = await (await import('../lib/scraper/itens-baixados')).buscarItemBaixado(item.id);
    expect(depois?.cabecalho).toBe('NOVO CABEÇALHO');
    expect(depois?.palavrasChave).toEqual(['objeto']);
    expect(depois?.statusValidacao).toBe('valido');
  });

  it('sem cabeçalho e palavras, grava null e a leitura devolve lista vazia', async () => {
    await registrarItemBaixado({ ...base, editalId: 'ed-4', hashSha256: 'hash-d' }, 'job-1');
    const linha = getRawDb().prepare("SELECT cabecalho, palavras_chave FROM itens_baixados WHERE edital_id = 'ed-4'").get() as { cabecalho: string | null; palavras_chave: string | null };
    expect(linha.cabecalho).toBeNull();
    expect(linha.palavras_chave).toBeNull();
    expect(lerPalavrasChave(linha.palavras_chave)).toEqual([]);
  });

  const contar = () => (getRawDb().prepare('SELECT COUNT(*) AS n FROM itens_baixados').get() as { n: number }).n;

  it('falha no banco não lança erro (não derruba o job)', async () => {
    getRawDb().exec('DROP TABLE itens_baixados');
    await expect(registrarItemBaixado({ ...base, editalId: 'ed-2', hashSha256: 'hash-b' }, 'job-1')).resolves.toBeUndefined();
  });
});
