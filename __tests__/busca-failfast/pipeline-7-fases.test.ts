import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { criarContextoExecucaoFailFast } from '../../lib/busca-failfast/contexto';
import {
  parsearEndpointApiJson,
  parsearFeedRssOuAtom,
  parsearSitemapXml,
} from '../../lib/busca-failfast/fase1-discovery/conector-sitemap-rss-api';
import { buscarCandidatosBooleanosTavily } from '../../lib/busca-failfast/fase1-discovery/motor-booleano';
import { avaliarContextoAncora } from '../../lib/busca-failfast/fase2-frontier/contexto-ancora';
import { avaliarUrlHeuristica } from '../../lib/busca-failfast/fase2-frontier/filtro-url';
import { UrlFrontier } from '../../lib/busca-failfast/fase2-frontier/frontier';
import { HostRateLimiter } from '../../lib/busca-failfast/fase3-transport/rate-limiter';
import { buscarComTransportGuard } from '../../lib/busca-failfast/fase3-transport/transporte-guard';
import { extrairConteudoPrincipalHtml } from '../../lib/busca-failfast/fase4-parsing/boilerplate-html';
import { processarFilaOcrSeNecessario } from '../../lib/busca-failfast/fase4-parsing/ocr-llamaparse';
import { aplicarFiltroGopherC4 } from '../../lib/busca-failfast/fase5-filtering/gopher-c4';
import { MotorRegrasYara } from '../../lib/busca-failfast/fase5-filtering/yara-engine';
import { AutomatoAhoCorasick } from '../../lib/busca-failfast/fase6-evaluation/aho-corasick';
import { validarPrazoPorJanelaProximidade } from '../../lib/busca-failfast/fase6-evaluation/validador-temporal';
import {
  calcularAssinaturaMinHash,
  encontrarEspelhoLsh,
} from '../../lib/busca-failfast/fase7-governance/minhash';
import {
  gravarMotorBuscaDoJob,
  limparMotorBuscaDoJob,
  resolverMotorBuscaPadrao,
  resolverMotorBuscaParaJob,
} from '../../lib/busca-failfast/seletor-motor';
import type { PortalConfig } from '../../lib/scraper/config';
import { clearAllTables, setupTestDbMock } from '../setup';

const PORTAL_MOCK: PortalConfig = {
  id: 'secult-ce',
  nome: 'Secult CE',
  urlBusca: 'https://www.secult.ce.gov.br/editais',
  urlsFallback: [],
  tipo: 'rss',
  categoria: 'Cultura',
  ativo: true,
  intervaloMinutos: 60,
};

describe('Pipeline Fail-Fast em 7 Fases e Seletor Strategy Reversível', () => {
  const envBackup = { ...process.env };

  beforeEach(() => {
    const mock = setupTestDbMock();
    clearAllTables(mock.rawDb);
  });

  afterEach(() => {
    process.env = { ...envBackup };
  });

  it('Fase 1 (Regras 1 e 2): parseia RSS, Sitemap incremental (<lastmod>), OCDS API e degrada Tavily sem chave', async () => {
    const rss = `<?xml version="1.0"?>
      <rss version="2.0"><channel>
        <item>
          <title>Edital nº 03/2026 - Fomento às Artes</title>
          <link>https://www.secult.ce.gov.br/editais/edital-03-2026.pdf</link>
          <description>Inscrições abertas para agentes culturais.</description>
        </item>
        <item>
          <title>Resultado Final dos Aprovados - Edital 01/2025</title>
          <link>https://www.secult.ce.gov.br/editais/resultado-final-01-2025.pdf</link>
          <description>Lista final.</description>
        </item>
      </channel></rss>`;

    const itensRss = parsearFeedRssOuAtom(rss, PORTAL_MOCK);
    expect(itensRss).toHaveLength(1);
    expect(itensRss[0].pdfUrlDireta).toContain('edital-03-2026.pdf');

    const sitemap = `<?xml version="1.0"?>
      <urlset>
        <url><loc>https://www.secult.ce.gov.br/editais/chamada-cultura-viva-2026.pdf</loc><lastmod>2026-12-01</lastmod></url>
        <url><loc>https://www.secult.ce.gov.br/editais/edital-velho-2021.pdf</loc><lastmod>2021-03-10</lastmod></url>
        <url><loc>https://www.secult.ce.gov.br/noticias/festa-junina</loc><lastmod>2026-12-10</lastmod></url>
      </urlset>`;
    const itensSm = parsearSitemapXml(sitemap, PORTAL_MOCK, '2026-12-16');
    expect(itensSm).toHaveLength(1);
    expect(itensSm[0].urlCanonica).toContain('chamada-cultura-viva-2026.pdf');

    const ocds = {
      releases: [
        {
          tender: {
            status: 'active',
            title: 'Chamamento Público Cultura Digital 2027',
            description: 'Seleção de projetos culturais',
            tenderPeriod: { endDate: '2027-04-10' },
            documents: [{ url: 'https://mapa.cultura.ce.gov.br/editais/cultura-digital.pdf', format: 'application/pdf' }],
          },
        },
        {
          tender: {
            status: 'complete',
            title: 'Edital Encerrado 2024',
            documents: [{ url: 'https://mapa.cultura.ce.gov.br/editais/encerrado.pdf' }],
          },
        },
      ],
    };
    const itensOcds = parsearEndpointApiJson(ocds, { ...PORTAL_MOCK, tipo: 'api' }, '2026-12-16');
    expect(itensOcds).toHaveLength(1);
    expect(itensOcds[0].dataLimiteExplicita).toBe('2027-04-10');

    delete process.env.TAVILY_API_KEY;
    const semTavily = await buscarCandidatosBooleanosTavily({ hojeIso: '2026-12-16' });
    expect(semTavily).toEqual([]);
  });

  it('Fase 2 (Regras 3 e 4): URL Frontier corta /noticias/, resultados, prazos vencidos no card e deduplica O(1)', async () => {
    expect(avaliarUrlHeuristica('https://gov.br/noticias/lancamento-edital').decisao.aprovado).toBe(false);
    expect(avaliarUrlHeuristica('https://gov.br/uploads/resultado_final_02.pdf').decisao.aprovado).toBe(false);
    expect(avaliarUrlHeuristica('https://gov.br/editais/chamada-01-2026.pdf').decisao.aprovado).toBe(true);

    expect(
      avaliarContextoAncora({
        textoAncora: 'Homologação do Resultado',
        contextoPai: 'Edital 01/2026',
        hojeIso: '2026-12-16',
      }).decisao.aprovado,
    ).toBe(false);

    expect(
      avaliarContextoAncora({
        textoAncora: 'Edital 02/2025 - Artes',
        contextoPai: 'Inscrições até: 10/05/2025',
        hojeIso: '2026-12-16',
      }).decisao.aprovado,
    ).toBe(false);

    const ctx = criarContextoExecucaoFailFast({ jobId: 'test-frontier', config: { hojeIso: '2026-12-16' } });
    const frontier = new UrlFrontier();
    const sel = await frontier.selecionar(
      [
        {
          url: 'https://secult.ce.gov.br/editais/edital-abertura.pdf?utm_source=instagram',
          urlCanonica: 'https://secult.ce.gov.br/editais/edital-abertura.pdf?utm_source=instagram',
          fonteTipo: 'html_index',
          portalId: 'secult',
          portalNome: 'Secult',
          orgao: 'Secult CE',
          eixoPortal: 'Cultura',
          tituloInferido: 'Edital nº 10/2026 - Abertura de Inscrições',
          trechoContexto: 'Inscrições até 20/04/2027',
          scorePreFetch: 50,
        },
        {
          // Mesma URL canônica sem utm -> deduplicada em O(1)
          url: 'https://secult.ce.gov.br/editais/edital-abertura.pdf',
          urlCanonica: 'https://secult.ce.gov.br/editais/edital-abertura.pdf',
          fonteTipo: 'html_index',
          portalId: 'secult',
          portalNome: 'Secult',
          orgao: 'Secult CE',
          eixoPortal: 'Cultura',
          tituloInferido: 'Edital nº 10/2026 - Abertura de Inscrições',
          scorePreFetch: 50,
        },
      ],
      ctx,
    );
    expect(sel.aprovadosOrdenados).toHaveLength(1);
  });

  it('Fase 3 (Regra 5): Transport Guard barra HTTP 304, text/html disfarçado em .pdf e Range sem %PDF-', async () => {
    const ctx = criarContextoExecucaoFailFast({ jobId: 'test-transport' });
    const rl = new HostRateLimiter(0, 4);

    // 1. Servidor responde 304 Not Modified no HEAD
    const http304 = {
      request: vi.fn().mockResolvedValueOnce({ status: 304, headers: {} }),
    };
    const r304 = await buscarComTransportGuard({
      url: 'https://gov.br/edital.pdf',
      urlCanonica: 'https://gov.br/edital.pdf',
      esperaPdfExclusivo: true,
      ctx,
      rateLimiter: rl,
      cacheHttp: {
        obter: async () => ({ etag: '"v1"', contentLength: 500_000 }),
        salvar: async () => {},
      },
      httpClient: http304,
    });
    expect(r304.aprovado).toBe(false);
    expect(http304.request).toHaveBeenCalledTimes(1); // Apenas HEAD, zero GET!

    // 2. URL .pdf devolve Content-Type text/html (página de login/erro disfarçada)
    const httpFakePdf = {
      request: vi.fn().mockResolvedValueOnce({
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'content-length': '45000' },
      }),
    };
    const rFake = await buscarComTransportGuard({
      url: 'https://gov.br/erro-disfarcado.pdf',
      urlCanonica: 'https://gov.br/erro-disfarcado.pdf',
      esperaPdfExclusivo: true,
      ctx,
      rateLimiter: rl,
      httpClient: httpFakePdf,
    });
    expect(rFake.aprovado).toBe(false);
    if (!rFake.aprovado) expect(rFake.decisao.regra).toBe('R5_HTML_DISFARCADO_EM_PDF');

    // 3. HEAD retorna 405 -> Probe Range: bytes=0-1023 sem magic bytes %PDF- -> aborta!
    const httpRangeInvalido = {
      request: vi
        .fn()
        .mockResolvedValueOnce({ status: 405, headers: {} })
        .mockResolvedValueOnce({
          status: 206,
          headers: { 'content-type': 'application/octet-stream' },
          data: Buffer.from('<html>Erro interno</html>'),
        }),
    };
    const rRange = await buscarComTransportGuard({
      url: 'https://gov.br/anexo.pdf',
      urlCanonica: 'https://gov.br/anexo.pdf',
      esperaPdfExclusivo: true,
      ctx,
      rateLimiter: rl,
      httpClient: httpRangeInvalido,
    });
    expect(rRange.aprovado).toBe(false);
    if (!rRange.aprovado) expect(rRange.decisao.regra).toBe('R5_RANGE_SEM_MAGIC_PDF');
  });

  it('Fase 4 (Regras 6 e 7): remove boilerplate HTML estilo jusText e aciona fila OCR LlamaParse sob cota', async () => {
    const htmlComRuido = `
      <html><body>
        <header><nav><a href="/1">Início</a><a href="/2">Institucional</a><a href="/3">Contato</a></nav></header>
        <main>
          <h1>Edital de Fomento à Cultura Cearense</h1>
          <p>O presente edital tem por objeto selecionar propostas artísticas de teatro, dança e música em todo o estado do Ceará com recursos do fundo estadual.</p>
        </main>
        <div class="leia-tambem">
          <a href="/n1">Notícia 1</a> <a href="/n2">Notícia 2</a> <a href="/n3">Notícia 3</a> <a href="/n4">Notícia 4</a>
        </div>
      </body></html>`;

    const ext = extrairConteudoPrincipalHtml(htmlComRuido, 'https://secult.ce.gov.br/edital');
    expect(ext.textoLimpo).toContain('presente edital tem por objeto');
    expect(ext.textoLimpo).not.toContain('Notícia 1');
    expect(ext.textoLimpo).not.toContain('Institucional');

    // Fila OCR com cota = 1
    const ctxOcr = criarContextoExecucaoFailFast({
      jobId: 'test-ocr',
      config: { usarOcrLlamaParse: true, maxOcrPorBusca: 1 },
    });
    const mockLlama = vi.fn(async () => '1. DO OBJETO: Seleção pública de projetos culturais com inscrições abertas e recursos financeiros garantidos para artistas do estado do Ceará. '.repeat(6));

    const primeiroOcr = await processarFilaOcrSeNecessario(
      Buffer.from('%PDF-1.4'),
      '',
      {
        numPaginas: 4,
        charsAlfanumPorPagina: 0,
        impressoDeNavegador: false,
        escaneadoSemTexto: true,
        ocrUtilizado: false,
        ocrIndisponivel: false,
      },
      ctxOcr,
      mockLlama,
    );
    expect(mockLlama).toHaveBeenCalledTimes(1);
    expect(primeiroOcr.forense.ocrUtilizado).toBe(true);
    expect(primeiroOcr.forense.escaneadoSemTexto).toBe(false);

    // Segundo PDF escaneado na mesma busca excede cota 1 -> marca ocrIndisponivel sem chamar API
    const segundoOcr = await processarFilaOcrSeNecessario(
      Buffer.from('%PDF-1.4'),
      '',
      {
        numPaginas: 4,
        charsAlfanumPorPagina: 0,
        impressoDeNavegador: false,
        escaneadoSemTexto: true,
        ocrUtilizado: false,
        ocrIndisponivel: false,
      },
      ctxOcr,
      mockLlama,
    );
    expect(mockLlama).toHaveBeenCalledTimes(1);
    expect(segundoOcr.forense.ocrIndisponivel).toBe(true);
  });

  it('Fases 5, 6 e 7 (Regras 9 a 14): Gopher barra tabelas de CPFs, Aho-Corasick respeita fronteiras, Janela Temporal e MinHash barram espelhos', () => {
    const tabelaResultados = Array.from(
      { length: 15 },
      (_, i) => `${100 + i} - JOAO SILVA DOS SANTOS ***.456.789-** 94,50 APROVADO`,
    ).join('\n');
    const resGopher = aplicarFiltroGopherC4(tabelaResultados);
    expect(resGopher.decisao.aprovado).toBe(false);
    expect(resGopher.decisao.regra).toBe('R9_GOPHER_TABELA_RESULTADOS');

    const yara = new MotorRegrasYara();
    expect(
      yara.avaliar({
        formato: 'html',
        texto: 'EXTRATO DE CONTRATO Nº 12/2026 celebrado entre as partes.',
        tamanhoBytes: 5000,
      }).aprovado,
    ).toBe(false);

    // Aho-Corasick não deve casar "ata" dentro de "catalogo" ou "contrata"
    const ac = new AutomatoAhoCorasick([{ termo: 'ata', categoria: 'VETO' }]);
    expect(ac.buscar('catalogo de contratação artística')).toHaveLength(0);
    expect(ac.buscar('ata da reunião ordinária')).toHaveLength(1);

    // Janela temporal ±15 tokens ignora Lei de 1993 distante e valida prazo futuro próximo a "inscrições"
    const textoTemporal =
      'Regido pela Lei Federal nº 8.666 de 21/06/1993 e demais normas gerais aplicáveis à administração pública brasileira em vigor. ' +
      'As inscrições e o envio de propostas estarão abertos até 15 de abril de 2027 na plataforma digital.';
    const resTemp = validarPrazoPorJanelaProximidade({
      texto: textoTemporal,
      hojeIso: '2026-12-16',
    });
    expect(resTemp.decisao.aprovado).toBe(true);
    expect(resTemp.dataLimiteIso).toBe('2027-04-15');

    // MinHash + LSH detecta republicação espelho entre dois portais (Jaccard >= 0.85)
    const textoOriginal =
      'Edital de Chamamento Público nº 22/2026 para seleção de projetos culturais de música, teatro, dança e patrimônio imaterial no estado do Ceará com inscrições abertas até maio de 2027 e valor global de dois milhões de reais.';
    const textoEspelho =
      'Edital de Chamamento Público nº 22/2026 para seleção de projetos culturais de música, teatro, dança e patrimônio imaterial no estado do Ceará com inscrições abertas até maio de 2027 e valor global de dois milhões de reais. Fonte: Portal Agregador.';

    const ass1 = calcularAssinaturaMinHash(textoOriginal);
    const ass2 = calcularAssinaturaMinHash(textoEspelho);
    const buscaEspelho = encontrarEspelhoLsh(
      ass2,
      [{ editalId: 'secult-orig-22', assinatura: ass1.assinatura, bandasLsh: ass1.bandasLsh }],
      0.85,
    );
    expect(buscaEspelho.duplicado).toBe(true);
    expect(buscaEspelho.editalOriginalId).toBe('secult-orig-22');
  });

  it('Seletor Strategy e Rollback em 1 passo: respeita default failfast, escolha por job, env e kill-switch', async () => {
    delete process.env.MOTOR_BUSCA_EDITAIS;
    delete process.env.FAILFAST_DESABILITADO;

    // 1. Default = failfast
    expect(resolverMotorBuscaPadrao()).toBe('failfast');
    expect(await resolverMotorBuscaParaJob('job-sem-override')).toBe('failfast');

    // 2. Escolha pontual de teste na UI para um job = failfast
    await gravarMotorBuscaDoJob('job-teste-ui', 'failfast');
    expect(await resolverMotorBuscaParaJob('job-teste-ui')).toBe('failfast');

    // 3. Kill-switch FAILFAST_DESABILITADO=1 reverte imediatamente para legado mesmo com override salvo!
    process.env.FAILFAST_DESABILITADO = '1';
    expect(await resolverMotorBuscaParaJob('job-teste-ui')).toBe('legado');

    // 4. Com MOTOR_BUSCA_EDITAIS=failfast no ambiente, o usuário ainda pode escolher 'legado' na UI para voltar
    delete process.env.FAILFAST_DESABILITADO;
    process.env.MOTOR_BUSCA_EDITAIS = 'failfast';
    expect(resolverMotorBuscaPadrao()).toBe('failfast');
    await gravarMotorBuscaDoJob('job-voltar-legado', 'legado');
    expect(await resolverMotorBuscaParaJob('job-voltar-legado')).toBe('legado');

    await limparMotorBuscaDoJob('job-teste-ui');
    await limparMotorBuscaDoJob('job-voltar-legado');
  });
});
