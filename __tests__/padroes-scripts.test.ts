import { describe, it, expect, beforeAll } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';

// Banco SQLite temporário, como em itens-baixados.test.ts.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'padroes-scripts-'));
process.env.DATABASE_PATH = path.join(dir, 'teste.db');
delete process.env.DATABASE_URL;

const DOM = 'cultura.gov.br';

describe('scripts de padrões de edital (SQLite)', () => {
  let getRawDb: typeof import('../lib/database/db').getRawDb;
  let registrarItemBaixado: typeof import('../lib/scraper/itens-baixados').registrarItemBaixado;
  let gerar: typeof import('../scripts/gerar-padroes');
  let avaliar: typeof import('../scripts/avaliar-padroes');

  beforeAll(async () => {
    ({ getRawDb } = await import('../lib/database/db'));
    ({ registrarItemBaixado } = await import('../lib/scraper/itens-baixados'));
    gerar = await import('../scripts/gerar-padroes');
    avaliar = await import('../scripts/avaliar-padroes');

    // 4 válidos e 2 inválidos, todos no mesmo domínio.
    for (let n = 1; n <= 4; n++) {
      await semear(n, `https://${DOM}/editais/2025/edital-${n}.pdf`, 'valido', 'edital de chamada publica');
    }
    for (let n = 1; n <= 2; n++) {
      await semear(10 + n, `https://${DOM}/noticias/nota-${n}.html`, 'invalido', 'nota de imprensa');
    }
  });

  async function semear(n: number, url: string, status: 'valido' | 'invalido', cabecalho: string) {
    // O órgão do padrão vem do edital, então cada item precisa do seu edital.
    getRawDb()
      .prepare('INSERT OR IGNORE INTO editais (id, titulo, orgao, data_limite, link) VALUES (?, ?, ?, ?, ?)')
      .run(`ed-${n}`, `Edital ${n}`, 'Secretaria de Cultura', '2026-12-31', `https://${DOM}/editais/${n}`);
    await registrarItemBaixado({
      editalId: `ed-${n}`,
      portal: 'FUNCULTURA',
      titulo: `Item ${n}`,
      urlOrigem: url,
      urlDocumento: url,
      dominio: DOM,
      fonte: 'pdf_link',
      formato: 'pdf',
      formatoSuspeito: false,
      tipoItem: 'edital_pdf',
      tipoConfianca: 0.9,
      tipoMotivo: 'teste',
      tamanhoBytes: 100,
      hashSha256: `hash-${n}`,
    }, 'job-1');
    getRawDb()
      .prepare('UPDATE itens_baixados SET status_validacao = ?, cabecalho = ? WHERE edital_id = ?')
      .run(status, cabecalho, `ed-${n}`);
  }

  const contarPadroes = (): number =>
    (getRawDb().prepare('SELECT COUNT(*) AS n FROM padroes_edital').get() as { n: number }).n;

  const padroesBrutos = () => getRawDb().prepare('SELECT * FROM padroes_edital ORDER BY id').all();

  it('gerar sem --aplicar não grava nada', async () => {
    expect(contarPadroes()).toBe(0);
    await gerar.executar({ aplicar: false });
    expect(contarPadroes()).toBe(0);
  });

  it('gerar com aplicar grava em observar e inativo', async () => {
    await gerar.executar({ aplicar: true });
    expect(contarPadroes()).toBe(1);
    const linha = getRawDb().prepare('SELECT modo, ativo, origem, dominio FROM padroes_edital').get() as any;
    expect(linha.modo).toBe('observar');
    expect(linha.ativo).toBe(0);
    expect(linha.origem).toBe('gerado');
    expect(linha.dominio).toBe(DOM);
  });

  it('gerar com aplicar, rodado de novo, não duplica', async () => {
    await gerar.executar({ aplicar: true });
    expect(contarPadroes()).toBe(1);
  });

  it('gerar nunca sobrescreve um padrão manual do mesmo domínio', async () => {
    getRawDb()
      .prepare("INSERT INTO padroes_edital (dominio, tipo_item, regex_url, origem, modo, ativo) VALUES (?, 'edital_pdf', 'manual-x', 'manual', 'aplicar', 1)")
      .run(DOM);
    await gerar.executar({ aplicar: true });
    const manual = getRawDb()
      .prepare("SELECT regex_url, modo, ativo FROM padroes_edital WHERE origem = 'manual'")
      .get() as any;
    expect(manual).toEqual({ regex_url: 'manual-x', modo: 'aplicar', ativo: 1 });
  });

  it('avaliar sem --aplicar não muda as métricas', async () => {
    const antes = JSON.stringify(padroesBrutos());
    await avaliar.executar({ aplicar: false });
    expect(JSON.stringify(padroesBrutos())).toBe(antes);
  });

  it('avaliar com --aplicar grava métricas e não mexe em modo nem ativo', async () => {
    await avaliar.executar({ aplicar: true });
    const linha = getRawDb()
      .prepare("SELECT amostras, avaliado_em, modo, ativo FROM padroes_edital WHERE origem = 'gerado'")
      .get() as any;
    expect(linha.amostras).toBeGreaterThan(0);
    expect(linha.avaliado_em).not.toBeNull();
    expect(linha.modo).toBe('observar');
    expect(linha.ativo).toBe(0);
  });

  it('gerar de novo desativa um padrão gerado que tinha sido promovido', async () => {
    getRawDb()
      .prepare("UPDATE padroes_edital SET modo = 'aplicar', ativo = 1 WHERE origem = 'gerado'")
      .run();
    await gerar.executar({ aplicar: true });
    const linha = getRawDb()
      .prepare("SELECT modo, ativo FROM padroes_edital WHERE origem = 'gerado'")
      .get() as any;
    expect(linha.modo).toBe('observar');
    expect(linha.ativo).toBe(0);
  });

  it('item validado sem domínio fica de fora das amostras, com motivo', async () => {
    const repositorio = await import('../lib/scraper/padroes/repositorio');
    getRawDb()
      .prepare('INSERT OR IGNORE INTO editais (id, titulo, orgao, data_limite, link) VALUES (?, ?, ?, ?, ?)')
      .run('ed-sem-dominio', 'Sem domínio', 'Secretaria de Cultura', '2026-12-31', 'sem-protocolo');
    await registrarItemBaixado({
      editalId: 'ed-sem-dominio',
      portal: 'FUNCULTURA',
      titulo: 'Sem domínio',
      urlOrigem: 'sem-protocolo',
      urlDocumento: 'sem-protocolo',
      dominio: DOM,
      fonte: 'pdf_link',
      formato: 'html',
      formatoSuspeito: false,
      tipoItem: 'edital_html',
      tipoConfianca: 0.9,
      tipoMotivo: 'teste',
      tamanhoBytes: 100,
      hashSha256: 'hash-sem-dominio',
    }, 'job-1');
    // Dado antigo ou importado pode ter domínio nulo; o tipo de entrada não permite, então zera direto no banco.
    getRawDb()
      .prepare("UPDATE itens_baixados SET status_validacao = 'valido', dominio = NULL WHERE edital_id = 'ed-sem-dominio'")
      .run();
    const { amostras, ignoradas } = await repositorio.lerAmostrasValidadas();
    expect(amostras.some((a) => a.url === 'sem-protocolo')).toBe(false);
    expect(ignoradas.some((i) => i.motivo === 'sem domínio')).toBe(true);
  });
});
