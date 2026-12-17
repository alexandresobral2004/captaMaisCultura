import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { avaliarAmostraOfflineFailFast } from '../../lib/busca-failfast';
import {
  calcularMetricasF05,
  type AmostraAvaliada,
} from '../../lib/busca-failfast/fase7-governance/avaliador-f05';

describe('Fase 7 - Regra 15: Calibração Golden Dataset e Gate de Qualidade F_0.5', () => {
  it('atinge Precisão >= 90% e F_0.5 >= 0.88 no corpus rotulado oficial', () => {
    const manifestPath = path.join(
      process.cwd(),
      '__tests__',
      'fixtures',
      'golden-dataset',
      'manifest.json',
    );
    const corpus = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      hojeReferenciaIso: string;
      amostras: Array<{
        id: string;
        esperadoEditalValido: boolean;
        url: string;
        titulo: string;
        orgao: string;
        contextoAncora?: string;
        formato: 'pdf' | 'html';
        numPaginasPdf?: number;
        impressoDeNavegador?: boolean;
        eixoPortal?: 'auto' | 'Cultura' | 'Pesquisa';
        texto: string;
      }>;
    };

    const resultados: AmostraAvaliada[] = corpus.amostras.map((item) => {
      const r = avaliarAmostraOfflineFailFast({
        url: item.url,
        titulo: item.titulo,
        orgao: item.orgao,
        contextoAncora: item.contextoAncora,
        formato: item.formato,
        textoOuHtml: item.texto,
        numPaginasPdf: item.numPaginasPdf,
        impressoDeNavegador: item.impressoDeNavegador,
        eixoPortal: item.eixoPortal,
        config: {
          hojeIso: corpus.hojeReferenciaIso,
          minPalavrasHtml: 80,
        },
      });

      return {
        id: item.id,
        esperadoEditalValido: item.esperadoEditalValido,
        preditoAprovado: r.status === 'aprovado',
        scoreObtido: r.avaliacao?.scoreTotal,
        regraCorte: r.decisao.regra,
      };
    });

    const metricas = calcularMetricasF05(resultados);

    expect(metricas.fp).toBe(0);
    expect(metricas.precisao).toBeGreaterThanOrEqual(0.9);
    expect(metricas.revocacao).toBeGreaterThanOrEqual(0.85);
    expect(metricas.f05).toBeGreaterThanOrEqual(0.88);
  });
});
