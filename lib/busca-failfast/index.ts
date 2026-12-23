import type { AxiosInstance } from 'axios';
import type { Edital } from '../db/editais-store';
import {
  criarContextoExecucaoFailFast,
  type ContextoExecucaoFailFast,
} from './contexto';
import { avaliarContextoAncora } from './fase2-frontier/contexto-ancora';
import { avaliarUrlHeuristica } from './fase2-frontier/filtro-url';
import { normalizarUrlCanonica } from './fase2-frontier/normalizador-url';
import { HostRateLimiter } from './fase3-transport/rate-limiter';
import {
  buscarComTransportGuard,
  type RepositorioCacheHttp,
} from './fase3-transport/transporte-guard';
import {
  contarPalavrasTexto,
  extrairConteudoPrincipalHtml,
} from './fase4-parsing/boilerplate-html';
import {
  validarVolumePalavras,
  validarVolumePdf,
} from './fase4-parsing/filtro-volume';
import { extrairForensePdfLocal } from './fase4-parsing/forense-pdf';
import {
  processarFilaOcrSeNecessario,
  type ExtratorOcrFn,
} from './fase4-parsing/ocr-llamaparse';
import { aplicarFiltroGopherC4 } from './fase5-filtering/gopher-c4';
import { aplicarPadroesAprendidos } from './fase5-filtering/padroes-aprendidos';
import { registrarDecisao } from '../scraper/funil';
import { MotorRegrasYara } from './fase5-filtering/yara-engine';
import type { AutomatoAhoCorasick } from './fase6-evaluation/aho-corasick';
import {
  criarAutomatoEditalCaptaMais,
  type CategoriaDicionarioEdital,
} from './fase6-evaluation/dicionarios-secoes';
import {
  avaliarDocumentoProfundo,
  type ResultadoAvaliacaoProfunda,
} from './fase6-evaluation/zone-scoring';
import {
  calcularAssinaturaMinHash,
  encontrarEspelhoLsh,
  type AssinaturaMinHashLsh,
  type RegistroAssinaturaExistente,
} from './fase7-governance/minhash';
import type {
  CandidatoDescoberto,
  ConfigExecucaoFailFast,
  DecisaoCurtoCircuito,
  DocumentoExtraido,
} from './tipos';

export interface ResultadoProcessamentoCandidato {
  status: 'aprovado' | 'duvida' | 'descartado' | 'espelho_minhash' | 'nao_modificado_304';
  decisao: DecisaoCurtoCircuito;
  documento?: DocumentoExtraido;
  avaliacao?: ResultadoAvaliacaoProfunda;
  assinaturaMinHash?: AssinaturaMinHashLsh;
  editalEspelhoId?: string;
}

/**
 * Avalia um documento já extraído nas Fases 4 (volume), 5 (Gopher/C4 + YARA),
 * 6 (Aho-Corasick + Janela Temporal ±15 + Zone Scoring) e 7 (MinHash/LSH).
 * Função determinística reutilizada tanto pelo pipeline em produção quanto pelo Golden Dataset (F_0.5).
 */
export function avaliarDocumentoExtraidoFailFast(params: {
  candidato: CandidatoDescoberto;
  documento: DocumentoExtraido;
  ctx: ContextoExecucaoFailFast;
  motorYara: MotorRegrasYara;
  automato: AutomatoAhoCorasick<CategoriaDicionarioEdital>;
  assinaturasConhecidas: RegistroAssinaturaExistente[];
}): ResultadoProcessamentoCandidato {
  const { candidato, documento, ctx, motorYara, automato, assinaturasConhecidas } = params;

  // Se o PDF é escaneado e o OCR não pôde rodar, pula filtro lexical e manda para revisão humana (duvida)
  if (documento.forensePdf?.ocrIndisponivel) {
    ctx.telemetria.registrarAprovacao('fase4_parsing', 1);
    ctx.telemetria.registrarEntrada('fase6_evaluation', 1);
    const avaliacao = avaliarDocumentoProfundo({
      candidato,
      documento,
      automato,
      config: ctx.config,
    });
    ctx.telemetria.registrarAprovacao('fase6_evaluation', 1);
    return {
      status: 'duvida',
      decisao: avaliacao.decisao,
      documento,
      avaliacao,
    };
  }

  // Fase 4 - Regra 8: Volume textual
  const volTexto = validarVolumePalavras(
    documento.totalPalavras,
    ctx.config,
    documento.formato === 'pdf' ? 'PDF' : 'HTML',
  );
  if (!volTexto.aprovado) {
    ctx.telemetria.registrarCorte('fase4_parsing', volTexto.regra ?? 'R8_VOLUME_TEXTO');
    return { status: 'descartado', decisao: volTexto, documento };
  }
  ctx.telemetria.registrarAprovacao('fase4_parsing', 1);

  // Fase 5 - Regras 9 e 10: Gopher/C4 + Motor Declarativo YARA
  ctx.telemetria.registrarEntrada('fase5_filtering', 1);
  const gopher = aplicarFiltroGopherC4(documento.textoLimpo);
  if (!gopher.decisao.aprovado) {
    ctx.telemetria.registrarCorte('fase5_filtering', gopher.decisao.regra ?? 'R9_GOPHER_REJEITADO');
    return { status: 'descartado', decisao: gopher.decisao, documento };
  }

  const docPosC4: DocumentoExtraido = {
    ...documento,
    textoLimpo: gopher.textoLimpoC4,
    totalPalavras: gopher.metricas.totalPalavras,
  };

  const yara = motorYara.avaliar({
    formato: docPosC4.formato,
    texto: docPosC4.textoLimpo,
    bufferPdf: docPosC4.bufferPdf,
    tamanhoBytes: docPosC4.tamanhoBytes,
  });
  if (!yara.aprovado) {
    ctx.telemetria.registrarCorte('fase5_filtering', yara.regra ?? 'R10_YARA_VETO');
    return { status: 'descartado', decisao: yara, documento: docPosC4 };
  }
  // Padrões aprendidos (validação manual): palavra proibida no cabeçalho, só em padrão que decide
  const padrao = aplicarPadroesAprendidos({
    url: candidato.urlCanonica,
    orgao: candidato.orgao,
    texto: docPosC4.textoLimpo,
    padroes: ctx.padroes,
  });
  if (!padrao.decisao.aprovado) {
    ctx.telemetria.registrarCorte('fase5_filtering', padrao.decisao.regra ?? 'R17_PADRAO_PALAVRA_PROIBIDA');
    return { status: 'descartado', decisao: padrao.decisao, documento: docPosC4 };
  }
  if (padrao.observacao) {
    registrarDecisao({
      editalId: candidato.idSugerido,
      titulo: candidato.tituloInferido ?? candidato.orgao,
      etapa: 'reconhecimento',
      resultado: 'passou',
      motivo: padrao.observacao,
    });
  }
  ctx.telemetria.registrarAprovacao('fase5_filtering', 1);

  // Fase 6 - Regras 11, 12 e 13: Aho-Corasick + Janela Temporal ±15 + Zone Scoring
  ctx.telemetria.registrarEntrada('fase6_evaluation', 1);
  const avaliacao = avaliarDocumentoProfundo({
    candidato,
    documento: docPosC4,
    automato,
    config: ctx.config,
  });

  if (!avaliacao.decisao.aprovado || avaliacao.statusSugerido === 'descartar') {
    ctx.telemetria.registrarCorte(
      'fase6_evaluation',
      avaliacao.decisao.regra ?? 'R13_ZONE_SCORE_INSUFICIENTE',
    );
    return { status: 'descartado', decisao: avaliacao.decisao, documento: docPosC4, avaliacao };
  }
  ctx.telemetria.registrarAprovacao('fase6_evaluation', 1);

  // Fase 7 - Regra 14: Deduplicação Shingling (k=5) + MinHash (128) + LSH (16 bandas)
  ctx.telemetria.registrarEntrada('fase7_governance', 1);
  const assinaturaMinHash = calcularAssinaturaMinHash(docPosC4.textoLimpo, 5);
  const espelho = encontrarEspelhoLsh(
    assinaturaMinHash,
    assinaturasConhecidas,
    ctx.config.limiarJaccardMinHash,
  );

  if (espelho.duplicado) {
    ctx.telemetria.registrarEspelhoMinHash();
    ctx.telemetria.registrarCorte('fase7_governance', 'R14_MINHASH_ESPELHO_DUPLICADO');
    return {
      status: 'espelho_minhash',
      decisao: {
        aprovado: false,
        faseCorte: 'fase7_governance',
        regra: 'R14_MINHASH_ESPELHO_DUPLICADO',
        motivo: `Documento espelho de ${espelho.editalOriginalId} (Jaccard ${(espelho.similaridadeJaccard * 100).toFixed(1)}%)`,
      },
      documento: docPosC4,
      avaliacao,
      assinaturaMinHash,
      editalEspelhoId: espelho.editalOriginalId,
    };
  }

  ctx.telemetria.registrarAprovacao('fase7_governance', 1);
  return {
    status: avaliacao.statusSugerido === 'duvida' ? 'duvida' : 'aprovado',
    decisao: avaliacao.decisao,
    documento: docPosC4,
    avaliacao,
    assinaturaMinHash,
  };
}

/**
 * Processa um único candidato da Fase 3 (Transport Guard) até a Fase 7 (MinHash),
 * incluindo promoção 1-hop de landing page HTML que aponta para o PDF oficial do edital
 * e acionamento controlado da fila de OCR com LlamaParse.
 */
export async function processarCandidatoEmRedeFailFast(params: {
  candidato: CandidatoDescoberto;
  ctx: ContextoExecucaoFailFast;
  rateLimiter: HostRateLimiter;
  motorYara: MotorRegrasYara;
  automato: AutomatoAhoCorasick<CategoriaDicionarioEdital>;
  assinaturasConhecidas: RegistroAssinaturaExistente[];
  cacheHttp?: RepositorioCacheHttp;
  httpClient?: Pick<AxiosInstance, 'request'>;
  extratorOcr?: ExtratorOcrFn;
}): Promise<ResultadoProcessamentoCandidato> {
  const { candidato, ctx, rateLimiter, motorYara, automato, assinaturasConhecidas } = params;

  const urlAlvoInicial = candidato.pdfUrlDireta ?? candidato.url;
  const canonicaAlvo = normalizarUrlCanonica(urlAlvoInicial) ?? candidato.urlCanonica;
  const esperaPdfInicial =
    Boolean(candidato.pdfUrlDireta) || /\.pdf(?:$|[?#])/i.test(canonicaAlvo);

  const transporte = await buscarComTransportGuard({
    url: urlAlvoInicial,
    urlCanonica: canonicaAlvo,
    esperaPdfExclusivo: esperaPdfInicial,
    ctx,
    rateLimiter,
    cacheHttp: params.cacheHttp,
    httpClient: params.httpClient,
  });

  if (!transporte.aprovado) {
    // Fallback: se o PDF direto falhou, mas o candidato também possui descrição completa da API (ex.: Prosas)
    if (
      candidato.descricaoOriginal &&
      contarPalavrasTexto(candidato.descricaoOriginal) >= ctx.config.minPalavrasHtml
    ) {
      ctx.telemetria.registrarEntrada('fase4_parsing', 1);
      const htmlLimpo = extrairConteudoPrincipalHtml(
        `<html><body>${candidato.descricaoOriginal}</body></html>`,
        candidato.urlCanonica,
      );
      return avaliarDocumentoExtraidoFailFast({
        candidato,
        documento: {
          formato: 'html',
          textoLimpo: htmlLimpo.textoLimpo,
          totalPalavras: htmlLimpo.totalPalavras,
          urlFinalDocumento: candidato.urlCanonica,
          tamanhoBytes: Buffer.byteLength(htmlLimpo.textoLimpo, 'utf8'),
        },
        ctx,
        motorYara,
        automato,
        assinaturasConhecidas,
      });
    }

    return {
      status: transporte.naoModificado304 ? 'nao_modificado_304' : 'descartado',
      decisao: transporte.decisao,
    };
  }

  ctx.telemetria.registrarEntrada('fase4_parsing', 1);

  let formatoFinal = transporte.formato;
  let bufferAtual = transporte.buffer;
  let urlFinalDoc = transporte.urlFinal;
  let contentTypeFinal = transporte.contentType;
  let extracaoHtmlInicial: ReturnType<typeof extrairConteudoPrincipalHtml> | null = null;

  // Se baixou uma landing page HTML, remove boilerplate (Regra 6) e verifica se há link interno para o PDF oficial (1-hop)
  if (formatoFinal === 'html') {
    const htmlStr = bufferAtual.toString('utf8');
    extracaoHtmlInicial = extrairConteudoPrincipalHtml(htmlStr, urlFinalDoc);

    const melhorPdfInterno = extracaoHtmlInicial.linksPdfInternos.find((lnk) => {
      const can = normalizarUrlCanonica(lnk.url);
      if (!can) return false;
      if (!avaliarUrlHeuristica(can).decisao.aprovado) return false;
      return avaliarContextoAncora({
        textoAncora: lnk.textoAncora || candidato.tituloInferido || 'Edital',
        contextoPai: lnk.contextoPai,
        hojeIso: ctx.config.hojeIso,
      }).decisao.aprovado;
    });

    if (melhorPdfInterno) {
      const canPdf = normalizarUrlCanonica(melhorPdfInterno.url) ?? melhorPdfInterno.url;
      const resPdf = await buscarComTransportGuard({
        url: melhorPdfInterno.url,
        urlCanonica: canPdf,
        esperaPdfExclusivo: true,
        ctx,
        rateLimiter,
        cacheHttp: params.cacheHttp,
        httpClient: params.httpClient,
      });
      if (resPdf.aprovado && resPdf.formato === 'pdf') {
        formatoFinal = 'pdf';
        bufferAtual = resPdf.buffer;
        urlFinalDoc = resPdf.urlFinal;
        contentTypeFinal = resPdf.contentType;
      }
    }
  }

  // Caminho PDF: Forense Local (Regra 7) + Volume de Páginas (Regra 8) + Fila OCR LlamaParse
  if (formatoFinal === 'pdf') {
    try {
      const forenseLocal = await extrairForensePdfLocal(bufferAtual);
      const volPdf = validarVolumePdf(forenseLocal.forense.numPaginas, ctx.config);
      if (!volPdf.aprovado) {
        ctx.telemetria.registrarCorte('fase4_parsing', volPdf.regra ?? 'R8_VOLUME_PDF');
        return { status: 'descartado', decisao: volPdf };
      }

      const posOcr = await processarFilaOcrSeNecessario(
        bufferAtual,
        forenseLocal.texto,
        forenseLocal.forense,
        ctx,
        params.extratorOcr,
      );

      const documento: DocumentoExtraido = {
        formato: 'pdf',
        textoLimpo: posOcr.texto,
        totalPalavras: contarPalavrasTexto(posOcr.texto),
        bufferPdf: bufferAtual,
        urlFinalDocumento: urlFinalDoc,
        contentType: contentTypeFinal,
        tamanhoBytes: bufferAtual.length,
        forensePdf: posOcr.forense,
      };

      return avaliarDocumentoExtraidoFailFast({
        candidato: {
          ...candidato,
          tituloInferido:
            candidato.tituloInferido ||
            extracaoHtmlInicial?.tituloPagina ||
            posOcr.forense.title,
        },
        documento,
        ctx,
        motorYara,
        automato,
        assinaturasConhecidas,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.telemetria.registrarCorte('fase4_parsing', 'R7_PDF_CORROMPIDO');
      return {
        status: 'descartado',
        decisao: {
          aprovado: false,
          faseCorte: 'fase4_parsing',
          regra: 'R7_PDF_CORROMPIDO',
          motivo: `Falha na forense local do PDF: ${msg}`,
        },
      };
    }
  }

  // Caminho HTML puro (sem PDF disponível)
  const htmlExtraido =
    extracaoHtmlInicial ??
    extrairConteudoPrincipalHtml(bufferAtual.toString('utf8'), urlFinalDoc);

  const documentoHtml: DocumentoExtraido = {
    formato: 'html',
    textoLimpo: htmlExtraido.textoLimpo,
    totalPalavras: htmlExtraido.totalPalavras,
    urlFinalDocumento: urlFinalDoc,
    contentType: contentTypeFinal,
    tamanhoBytes: bufferAtual.length,
    linksPdfInternos: htmlExtraido.linksPdfInternos,
  };

  return avaliarDocumentoExtraidoFailFast({
    candidato: {
      ...candidato,
      tituloInferido: candidato.tituloInferido || htmlExtraido.tituloPagina,
    },
    documento: documentoHtml,
    ctx,
    motorYara,
    automato,
    assinaturasConhecidas,
  });
}

/**
 * Helper offline completo para testes, CLI de calibração e avaliação do Golden Dataset (Regra 15).
 */
export function avaliarAmostraOfflineFailFast(params: {
  url: string;
  titulo: string;
  orgao: string;
  contextoAncora?: string;
  formato: 'pdf' | 'html';
  textoOuHtml: string;
  numPaginasPdf?: number;
  impressoDeNavegador?: boolean;
  eixoPortal?: 'auto' | 'Cultura' | 'Pesquisa';
  config?: Partial<ConfigExecucaoFailFast>;
  assinaturasConhecidas?: RegistroAssinaturaExistente[];
}): ResultadoProcessamentoCandidato {
  const ctx = criarContextoExecucaoFailFast({
    jobId: 'offline-eval',
    config: params.config,
  });

  const urlCanonica = normalizarUrlCanonica(params.url);
  if (!urlCanonica) {
    return {
      status: 'descartado',
      decisao: {
        aprovado: false,
        faseCorte: 'fase2_frontier',
        regra: 'R3_URL_MALFORMADA',
        motivo: 'URL inválida',
      },
    };
  }

  const heurUrl = avaliarUrlHeuristica(urlCanonica);
  if (!heurUrl.decisao.aprovado) {
    return { status: 'descartado', decisao: heurUrl.decisao };
  }

  const ctxAncora = avaliarContextoAncora({
    textoAncora: params.titulo,
    contextoPai: params.contextoAncora,
    hojeIso: ctx.config.hojeIso,
  });
  if (!ctxAncora.decisao.aprovado) {
    return { status: 'descartado', decisao: ctxAncora.decisao };
  }

  let textoLimpo = params.textoOuHtml;
  if (params.formato === 'html' && /<[a-z][\s\S]*>/i.test(params.textoOuHtml)) {
    textoLimpo = extrairConteudoPrincipalHtml(params.textoOuHtml, urlCanonica).textoLimpo;
  }

  if (params.formato === 'pdf' && params.numPaginasPdf !== undefined) {
    const volPdf = validarVolumePdf(params.numPaginasPdf, ctx.config);
    if (!volPdf.aprovado) {
      return { status: 'descartado', decisao: volPdf };
    }
  }

  const motorYara = new MotorRegrasYara();
  const automato = criarAutomatoEditalCaptaMais();

  const candidato: CandidatoDescoberto = {
    url: urlCanonica,
    urlCanonica,
    fonteTipo: 'html_index',
    portalId: 'golden',
    portalNome: params.orgao,
    orgao: params.orgao,
    eixoPortal: params.eixoPortal ?? 'auto',
    tituloInferido: params.titulo,
    trechoContexto: params.contextoAncora,
    dataLimiteExplicita: ctxAncora.dataDetectada,
    scorePreFetch: Math.min(100, heurUrl.bonusScoreUrl + ctxAncora.bonusContexto),
  };

  const documento: DocumentoExtraido = {
    formato: params.formato,
    textoLimpo,
    totalPalavras: contarPalavrasTexto(textoLimpo),
    bufferPdf:
      params.formato === 'pdf'
        ? Buffer.from(`%PDF-1.7\n${' '.repeat(2048)}`)
        : undefined,
    urlFinalDocumento: urlCanonica,
    tamanhoBytes: Math.max(20 * 1024, Buffer.byteLength(textoLimpo, 'utf8')),
    forensePdf:
      params.formato === 'pdf'
        ? {
            numPaginas: params.numPaginasPdf ?? 8,
            charsAlfanumPorPagina: 1500,
            impressoDeNavegador: Boolean(params.impressoDeNavegador),
            escaneadoSemTexto: false,
            ocrUtilizado: false,
            ocrIndisponivel: false,
          }
        : undefined,
  };

  return avaliarDocumentoExtraidoFailFast({
    candidato,
    documento,
    ctx,
    motorYara,
    automato,
    assinaturasConhecidas: params.assinaturasConhecidas ?? [],
  });
}

export type { Edital };
