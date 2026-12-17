import axios, { type AxiosInstance } from 'axios';
import type { ContextoExecucaoFailFast } from '../contexto';
import { temMagicBytesPdf } from '../fase4-parsing/forense-pdf';
import type { DecisaoCurtoCircuito } from '../tipos';
import type { HostRateLimiter } from './rate-limiter';

/**
 * Fase 3 - Regra 5: Pre-Fetch Transport Guard.
 * 1. Envia HTTP HEAD com ETag / If-Modified-Since (cache condicional 304)
 * 2. Valida Content-Type, Content-Length (15 KB .. 40 MB) e Last-Modified
 * 3. Quando HEAD falha (405/403) ou omite cabeçalhos em possível PDF, faz probe parcial
 *    `Range: bytes=0-1023` para validar magic bytes `%PDF-` antes de baixar o binário completo.
 */

export interface EntradaCacheHttp {
  etag?: string | null;
  lastModified?: string | null;
  contentLength?: number | null;
}

export interface RepositorioCacheHttp {
  obter(urlCanonica: string): Promise<EntradaCacheHttp | null>;
  salvar(
    urlCanonica: string,
    dados: {
      etag?: string | null;
      lastModified?: string | null;
      contentType?: string | null;
      contentLength?: number | null;
      ultimoStatus: number;
    },
  ): Promise<void>;
}

export interface PayloadBaixado {
  aprovado: true;
  formato: 'pdf' | 'html';
  buffer: Buffer;
  contentType: string;
  urlFinal: string;
}

export interface PayloadRejeitado {
  aprovado: false;
  decisao: DecisaoCurtoCircuito;
  naoModificado304?: boolean;
}

export type ResultadoTransportGuard = PayloadBaixado | PayloadRejeitado;

const USER_AGENT_PADRAO =
  'Mozilla/5.0 (compatible; CaptaMaisFailFast/1.0; +https://captamais.com.br)';

const MIME_NAO_DOCUMENTAL =
  /^(?:image\/|video\/|audio\/|font\/|text\/css|application\/javascript|text\/javascript|application\/zip|application\/x-rar)/i;

function pareceHtmlBuffer(buf: Buffer): boolean {
  const inicio = buf.subarray(0, Math.min(buf.length, 512)).toString('utf8').trimStart().toLowerCase();
  return (
    inicio.startsWith('<!doctype html') ||
    inicio.startsWith('<html') ||
    inicio.startsWith('<head') ||
    inicio.includes('<html')
  );
}

export async function buscarComTransportGuard(params: {
  url: string;
  urlCanonica: string;
  esperaPdfExclusivo: boolean;
  ctx: ContextoExecucaoFailFast;
  rateLimiter: HostRateLimiter;
  cacheHttp?: RepositorioCacheHttp;
  httpClient?: Pick<AxiosInstance, 'request'>;
}): Promise<ResultadoTransportGuard> {
  const { url, urlCanonica, esperaPdfExclusivo, ctx, rateLimiter, cacheHttp } = params;
  const client = params.httpClient ?? axios;

  ctx.telemetria.registrarEntrada('fase3_transport', 1);

  const cacheAnterior = cacheHttp ? await cacheHttp.obter(urlCanonica).catch(() => null) : null;
  const headersCondicionais: Record<string, string> = {
    'User-Agent': USER_AGENT_PADRAO,
    Accept: 'application/pdf,text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
  };
  if (cacheAnterior?.etag) headersCondicionais['If-None-Match'] = cacheAnterior.etag;
  if (cacheAnterior?.lastModified) headersCondicionais['If-Modified-Since'] = cacheAnterior.lastModified;

  let headStatus = 0;
  let headContentType = '';
  let headContentLength: number | null = null;
  let precisaProbeRange = false;

  // Passo 1: HTTP HEAD
  try {
    const headRes = await rateLimiter.executar(url, () =>
      client.request({
        method: 'HEAD',
        url,
        headers: headersCondicionais,
        timeout: 7000,
        maxRedirects: 5,
        validateStatus: () => true,
      }),
    );

    headStatus = headRes.status;
    headContentType = String(headRes.headers?.['content-type'] ?? '').toLowerCase();
    const rawLen = headRes.headers?.['content-length'];
    headContentLength = rawLen !== undefined && rawLen !== '' ? Number(rawLen) : null;

    if (headStatus === 304) {
      const economizados = cacheAnterior?.contentLength ?? 250 * 1024;
      ctx.telemetria.registrarCorte('fase3_transport', 'R5_HTTP_304_NOT_MODIFIED', {
        bytesEconomizados: economizados,
      });
      return {
        aprovado: false,
        naoModificado304: true,
        decisao: {
          aprovado: false,
          faseCorte: 'fase3_transport',
          regra: 'R5_HTTP_304_NOT_MODIFIED',
          motivo: 'Recurso não modificado desde o último scan (HTTP 304)',
          bytesEconomizadosEstimados: economizados,
        },
      };
    }

    if (headStatus === 404 || headStatus === 410) {
      ctx.telemetria.registrarCorte('fase3_transport', `R5_HTTP_${headStatus}`, {
        bytesEconomizados: 120 * 1024,
      });
      return {
        aprovado: false,
        decisao: {
          aprovado: false,
          faseCorte: 'fase3_transport',
          regra: `R5_HTTP_${headStatus}`,
          motivo: `URL retornou HTTP ${headStatus} no pré-check HEAD`,
        },
      };
    }

    if (headStatus >= 200 && headStatus < 300) {
      if (MIME_NAO_DOCUMENTAL.test(headContentType)) {
        const econ = headContentLength ?? 200 * 1024;
        ctx.telemetria.registrarCorte('fase3_transport', 'R5_CONTENT_TYPE_INVALIDO', {
          bytesEconomizados: econ,
        });
        return {
          aprovado: false,
          decisao: {
            aprovado: false,
            faseCorte: 'fase3_transport',
            regra: 'R5_CONTENT_TYPE_INVALIDO',
            motivo: `Content-Type não documental: ${headContentType}`,
          },
        };
      }

      // Se a URL promete PDF exclusivo, mas o servidor devolve text/html (página de erro/login disfarçada)
      if (esperaPdfExclusivo && headContentType.includes('text/html')) {
        const econ = headContentLength ?? 80 * 1024;
        ctx.telemetria.registrarCorte('fase3_transport', 'R5_HTML_DISFARCADO_EM_PDF', {
          bytesEconomizados: econ,
        });
        return {
          aprovado: false,
          decisao: {
            aprovado: false,
            faseCorte: 'fase3_transport',
            regra: 'R5_HTML_DISFARCADO_EM_PDF',
            motivo: 'URL .pdf retornou Content-Type text/html',
          },
        };
      }

      const ehPdfNoHead = esperaPdfExclusivo || headContentType.includes('application/pdf');
      if (ehPdfNoHead && headContentLength !== null && Number.isFinite(headContentLength)) {
        if (headContentLength < ctx.config.minBytesPdf) {
          ctx.telemetria.registrarCorte('fase3_transport', 'R5_PDF_ABAIXO_TAMANHO_MIN', {
            bytesEconomizados: headContentLength,
          });
          return {
            aprovado: false,
            decisao: {
              aprovado: false,
              faseCorte: 'fase3_transport',
              regra: 'R5_PDF_ABAIXO_TAMANHO_MIN',
              motivo: `Content-Length do PDF (${headContentLength}B) menor que o mínimo (${ctx.config.minBytesPdf}B)`,
            },
          };
        }
        if (headContentLength > ctx.config.maxBytesPdf) {
          ctx.telemetria.registrarCorte('fase3_transport', 'R5_PDF_ACIMA_TAMANHO_MAX', {
            bytesEconomizados: headContentLength,
          });
          return {
            aprovado: false,
            decisao: {
              aprovado: false,
              faseCorte: 'fase3_transport',
              regra: 'R5_PDF_ACIMA_TAMANHO_MAX',
              motivo: `Content-Length do PDF (${headContentLength}B) excede ${ctx.config.maxBytesPdf}B`,
            },
          };
        }
      }

      // Se Content-Type for genérico (octet-stream / vazio) ou sem tamanho em possível PDF, faz probe Range
      if (
        (ehPdfNoHead && headContentLength === null) ||
        headContentType.includes('octet-stream') ||
        headContentType === ''
      ) {
        precisaProbeRange = ehPdfNoHead;
      }
    } else {
      // 403 / 405 / 501 em HEAD são comuns em servidores legados ou URLs pré-assinadas S3
      precisaProbeRange = esperaPdfExclusivo;
    }
  } catch {
    precisaProbeRange = esperaPdfExclusivo;
  }

  // Passo 2: Probe parcial Range: bytes=0-1023 quando necessário validar magic bytes %PDF-
  if (precisaProbeRange) {
    try {
      const probeRes = await rateLimiter.executar(url, () =>
        client.request({
          method: 'GET',
          url,
          headers: {
            'User-Agent': USER_AGENT_PADRAO,
            Range: 'bytes=0-1023',
          },
          responseType: 'arraybuffer',
          timeout: 10000,
          maxContentLength: ctx.config.maxBytesPdf,
          validateStatus: () => true,
        }),
      );

      if (probeRes.status === 206 || probeRes.status === 200) {
        const bufProbe = Buffer.isBuffer(probeRes.data)
          ? probeRes.data
          : Buffer.from(probeRes.data ?? []);

        if (!temMagicBytesPdf(bufProbe)) {
          ctx.telemetria.registrarCorte('fase3_transport', 'R5_RANGE_SEM_MAGIC_PDF', {
            bytesEconomizados: 350 * 1024,
          });
          return {
            aprovado: false,
            decisao: {
              aprovado: false,
              faseCorte: 'fase3_transport',
              regra: 'R5_RANGE_SEM_MAGIC_PDF',
              motivo: 'Probe Range 0-1023 não encontrou assinatura binária %PDF-',
            },
          };
        }

        // Se o servidor ignorou Range e já devolveu 200 OK com o PDF completo, reaproveita sem baixar 2x!
        if (probeRes.status === 200) {
          if (bufProbe.length < ctx.config.minBytesPdf) {
            ctx.telemetria.registrarCorte('fase3_transport', 'R5_PDF_ABAIXO_TAMANHO_MIN');
            return {
              aprovado: false,
              decisao: {
                aprovado: false,
                faseCorte: 'fase3_transport',
                regra: 'R5_PDF_ABAIXO_TAMANHO_MIN',
                motivo: `PDF baixado (${bufProbe.length}B) menor que o mínimo (${ctx.config.minBytesPdf}B)`,
              },
            };
          }

          if (cacheHttp) {
            await cacheHttp
              .salvar(urlCanonica, {
                etag: probeRes.headers?.etag ?? null,
                lastModified: probeRes.headers?.['last-modified'] ?? null,
                contentType: String(probeRes.headers?.['content-type'] ?? 'application/pdf'),
                contentLength: bufProbe.length,
                ultimoStatus: 200,
              })
              .catch(() => {});
          }
          ctx.telemetria.registrarAprovacao('fase3_transport', 1);
          return {
            aprovado: true,
            formato: 'pdf',
            buffer: bufProbe,
            contentType: String(probeRes.headers?.['content-type'] ?? 'application/pdf'),
            urlFinal: url,
          };
        }
      }
    } catch {
      // Se o probe Range falhou por recusa do header Range, tenta GET controlado abaixo
    }
  }

  // Passo 3: Download completo controlado (após aprovação no pré-check)
  try {
    const getRes = await rateLimiter.executar(url, () =>
      client.request({
        method: 'GET',
        url,
        headers: headersCondicionais,
        responseType: 'arraybuffer',
        timeout: 20000,
        maxRedirects: 5,
        maxContentLength: ctx.config.maxBytesPdf,
        validateStatus: () => true,
      }),
    );

    if (getRes.status === 304) {
      const econ = cacheAnterior?.contentLength ?? 250 * 1024;
      ctx.telemetria.registrarCorte('fase3_transport', 'R5_HTTP_304_NOT_MODIFIED', {
        bytesEconomizados: econ,
      });
      return {
        aprovado: false,
        naoModificado304: true,
        decisao: {
          aprovado: false,
          faseCorte: 'fase3_transport',
          regra: 'R5_HTTP_304_NOT_MODIFIED',
          motivo: 'HTTP 304 Not Modified no GET condicional',
        },
      };
    }

    if (getRes.status < 200 || getRes.status >= 300) {
      ctx.telemetria.registrarCorte('fase3_transport', `R5_HTTP_${getRes.status}`);
      return {
        aprovado: false,
        decisao: {
          aprovado: false,
          faseCorte: 'fase3_transport',
          regra: `R5_HTTP_${getRes.status}`,
          motivo: `Download retornou HTTP ${getRes.status}`,
        },
      };
    }

    const buffer = Buffer.isBuffer(getRes.data) ? getRes.data : Buffer.from(getRes.data ?? []);
    const ct = String(getRes.headers?.['content-type'] ?? headContentType ?? '').toLowerCase();

    const ehPdf = temMagicBytesPdf(buffer);
    if (esperaPdfExclusivo && !ehPdf) {
      ctx.telemetria.registrarCorte('fase3_transport', 'R5_BINARIO_NAO_PDF');
      return {
        aprovado: false,
        decisao: {
          aprovado: false,
          faseCorte: 'fase3_transport',
          regra: 'R5_BINARIO_NAO_PDF',
          motivo: 'Payload recebido em URL de PDF não contém magic bytes %PDF-',
        },
      };
    }

    if (ehPdf && buffer.length < ctx.config.minBytesPdf) {
      ctx.telemetria.registrarCorte('fase3_transport', 'R5_PDF_ABAIXO_TAMANHO_MIN');
      return {
        aprovado: false,
        decisao: {
          aprovado: false,
          faseCorte: 'fase3_transport',
          regra: 'R5_PDF_ABAIXO_TAMANHO_MIN',
          motivo: `PDF com tamanho insuficiente (${buffer.length}B < ${ctx.config.minBytesPdf}B)`,
        },
      };
    }

    if (!ehPdf && !ct.includes('html') && !ct.includes('text/') && !pareceHtmlBuffer(buffer)) {
      ctx.telemetria.registrarCorte('fase3_transport', 'R5_FORMATO_DESCONHECIDO');
      return {
        aprovado: false,
        decisao: {
          aprovado: false,
          faseCorte: 'fase3_transport',
          regra: 'R5_FORMATO_DESCONHECIDO',
          motivo: `Payload não é PDF nem HTML válido (Content-Type: ${ct || 'vazio'})`,
        },
      };
    }

    if (cacheHttp) {
      await cacheHttp
        .salvar(urlCanonica, {
          etag: getRes.headers?.etag ?? null,
          lastModified: getRes.headers?.['last-modified'] ?? null,
          contentType: ct || (ehPdf ? 'application/pdf' : 'text/html'),
          contentLength: buffer.length,
          ultimoStatus: 200,
        })
        .catch(() => {});
    }

    ctx.telemetria.registrarAprovacao('fase3_transport', 1);
    return {
      aprovado: true,
      formato: ehPdf ? 'pdf' : 'html',
      buffer,
      contentType: ct || (ehPdf ? 'application/pdf' : 'text/html'),
      urlFinal: url,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.telemetria.registrarCorte('fase3_transport', 'R5_ERRO_REDE_TRANSPORTE');
    return {
      aprovado: false,
      decisao: {
        aprovado: false,
        faseCorte: 'fase3_transport',
        regra: 'R5_ERRO_REDE_TRANSPORTE',
        motivo: `Falha de transporte HTTP: ${msg}`,
      },
    };
  }
}
