import type { ContextoExecucaoFailFast } from '../contexto';
import type { CandidatoDescoberto } from '../tipos';
import { avaliarContextoAncora } from './contexto-ancora';
import { avaliarUrlHeuristica } from './filtro-url';
import { normalizarUrlCanonica } from './normalizador-url';

/**
 * Fase 2 - URL Frontier O(1):
 * - Deduplica URLs canônicas em O(1) dentro da execução
 * - Consulta em lote no banco links bloqueados / editais já existentes (evitando N+1)
 * - Aplica Regra 3 (Allow/Blocklist de URL) e Regra 4 (Contexto do Hiperlink)
 * - Ordena sobreviventes por `scorePreFetch` decrescente (fila de prioridade)
 */

export interface ConsultaLoteFrontier {
  (urlsCanonicas: string[], idsSugeridos: string[]): Promise<{
    urlsBloqueadasOuExcluidas: Set<string>;
    urlsJaProcessadas: Set<string>;
    idsJaProcessados: Set<string>;
  }>;
}

export interface ResultadoTriagemFrontier {
  aprovadosOrdenados: CandidatoDescoberto[];
  jaExistentesCount: number;
  descartadosCount: number;
}

// Estimativa conservadora de tráfego evitado por link cortado antes da camada de transporte
const BYTES_MEDIOS_ECONOMIZADOS_FRONTIER = 180 * 1024;

export class UrlFrontier {
  private readonly vistos = new Set<string>();

  async selecionar(
    brutos: ReadonlyArray<CandidatoDescoberto>,
    ctx: ContextoExecucaoFailFast,
    consultarBancoEmLote?: ConsultaLoteFrontier,
  ): Promise<ResultadoTriagemFrontier> {
    ctx.telemetria.registrarEntrada('fase2_frontier', brutos.length);

    const unicos: CandidatoDescoberto[] = [];
    for (const c of brutos) {
      const canonica = normalizarUrlCanonica(c.urlCanonica || c.url);
      if (!canonica) {
        ctx.telemetria.registrarCorte('fase2_frontier', 'R3_URL_MALFORMADA', {
          bytesEconomizados: BYTES_MEDIOS_ECONOMIZADOS_FRONTIER,
        });
        continue;
      }
      if (this.vistos.has(canonica)) {
        ctx.telemetria.registrarCorte('fase2_frontier', 'R3_URL_DUPLICADA_FRONTIER', {
          bytesEconomizados: BYTES_MEDIOS_ECONOMIZADOS_FRONTIER,
          chamadasIaEconomizadas: 0,
        });
        continue;
      }
      this.vistos.add(canonica);
      unicos.push({ ...c, urlCanonica: canonica });
    }

    let urlsBloqueadas = new Set<string>();
    let urlsJaProcessadas = new Set<string>();
    let idsJaProcessados = new Set<string>();

    if (consultarBancoEmLote && unicos.length > 0) {
      const resLote = await consultarBancoEmLote(
        unicos.map((u) => u.urlCanonica),
        unicos.map((u) => u.idSugerido).filter((id): id is string => Boolean(id)),
      );
      urlsBloqueadas = resLote.urlsBloqueadasOuExcluidas;
      urlsJaProcessadas = resLote.urlsJaProcessadas;
      idsJaProcessados = resLote.idsJaProcessados;
    }

    const aprovados: CandidatoDescoberto[] = [];
    let jaExistentesCount = 0;
    let descartadosCount = 0;

    for (const item of unicos) {
      if (urlsBloqueadas.has(item.urlCanonica)) {
        descartadosCount += 1;
        ctx.telemetria.registrarCorte('fase2_frontier', 'R3_LINK_BLOQUEADO_USUARIO', {
          bytesEconomizados: BYTES_MEDIOS_ECONOMIZADOS_FRONTIER,
        });
        continue;
      }

      if (
        urlsJaProcessadas.has(item.urlCanonica) ||
        (item.idSugerido && idsJaProcessados.has(item.idSugerido))
      ) {
        jaExistentesCount += 1;
        ctx.telemetria.registrarCorte('fase2_frontier', 'R3_JA_EXISTENTE_BANCO', {
          bytesEconomizados: BYTES_MEDIOS_ECONOMIZADOS_FRONTIER,
        });
        continue;
      }

      // Regra 3: Heurística de URL O(1)
      const alvoUrl = item.pdfUrlDireta
        ? normalizarUrlCanonica(item.pdfUrlDireta) ?? item.urlCanonica
        : item.urlCanonica;
      const resUrl = avaliarUrlHeuristica(alvoUrl);
      if (!resUrl.decisao.aprovado) {
        descartadosCount += 1;
        ctx.telemetria.registrarCorte(
          'fase2_frontier',
          resUrl.decisao.regra ?? 'R3_URL_BLOCKLIST',
          { bytesEconomizados: BYTES_MEDIOS_ECONOMIZADOS_FRONTIER },
        );
        continue;
      }

      // Regra 4: Contexto do hiperlink e bloco pai
      const resCtx = avaliarContextoAncora({
        textoAncora: item.tituloInferido ?? '',
        contextoPai: item.trechoContexto,
        hojeIso: ctx.config.hojeIso,
      });

      if (!resCtx.decisao.aprovado) {
        descartadosCount += 1;
        ctx.telemetria.registrarCorte(
          'fase2_frontier',
          resCtx.decisao.regra ?? 'R4_CONTEXTO_REJEITADO',
          { bytesEconomizados: BYTES_MEDIOS_ECONOMIZADOS_FRONTIER },
        );
        continue;
      }

      const bonusFonteEstruturada =
        item.fonteTipo === 'prosas_api' || item.fonteTipo === 'api_json'
          ? 30
          : item.fonteTipo === 'rss' || item.fonteTipo === 'sitemap'
            ? 15
            : 0;

      const scorePreFetch = Math.min(
        100,
        resUrl.bonusScoreUrl + resCtx.bonusContexto + bonusFonteEstruturada,
      );

      aprovados.push({
        ...item,
        dataLimiteExplicita: item.dataLimiteExplicita ?? resCtx.dataDetectada,
        pdfUrlDireta: item.pdfUrlDireta ?? (resUrl.apontaParaPdf ? alvoUrl : undefined),
        scorePreFetch,
      });
    }

    aprovados.sort((a, b) => b.scorePreFetch - a.scorePreFetch);
    ctx.telemetria.registrarAprovacao('fase2_frontier', aprovados.length);

    return {
      aprovadosOrdenados: aprovados,
      jaExistentesCount,
      descartadosCount,
    };
  }
}
