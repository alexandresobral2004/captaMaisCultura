/**
 * Fase 7 - Regra 15: Calibração com Golden Dataset e Métrica F_0.5.
 * F_0.5 atribui peso 2x maior à Precisão sobre a Revocação (FP pesa 4x mais que FN
 * no denominador relativo), protegendo o CaptaMais contra ruído e custos desnecessários de IA.
 */

export interface AmostraAvaliada {
  id: string;
  esperadoEditalValido: boolean;
  preditoAprovado: boolean;
  scoreObtido?: number;
  regraCorte?: string;
}

export interface MetricasCalibracaoF05 {
  vp: number;
  fp: number;
  vn: number;
  fn: number;
  precisao: number;
  revocacao: number;
  f1: number;
  f05: number;
}

export function calcularMetricasF05(amostras: ReadonlyArray<AmostraAvaliada>): MetricasCalibracaoF05 {
  let vp = 0;
  let fp = 0;
  let vn = 0;
  let fn = 0;

  for (const a of amostras) {
    if (a.esperadoEditalValido && a.preditoAprovado) vp += 1;
    else if (!a.esperadoEditalValido && a.preditoAprovado) fp += 1;
    else if (!a.esperadoEditalValido && !a.preditoAprovado) vn += 1;
    else fn += 1;
  }

  const precisao = vp + fp > 0 ? vp / (vp + fp) : 0;
  const revocacao = vp + fn > 0 ? vp / (vp + fn) : 0;
  const f1 = precisao + revocacao > 0 ? (2 * precisao * revocacao) / (precisao + revocacao) : 0;

  // F_0.5 = (1.25 * VP) / (1.25 * VP + 0.25 * FN + FP)
  const denomF05 = 1.25 * vp + 0.25 * fn + fp;
  const f05 = denomF05 > 0 ? (1.25 * vp) / denomF05 : 0;

  return {
    vp,
    fp,
    vn,
    fn,
    precisao,
    revocacao,
    f1,
    f05,
  };
}

export interface PontoCurvaTau {
  tau: number;
  metricas: MetricasCalibracaoF05;
}

export function calibrarMelhorTau(
  amostrasComScore: ReadonlyArray<{ id: string; esperadoEditalValido: boolean; score: number }>,
  faixaTau: ReadonlyArray<number> = [45, 50, 55, 60, 65, 70, 75, 80],
): { melhor: PontoCurvaTau; curva: PontoCurvaTau[] } {
  const curva: PontoCurvaTau[] = faixaTau.map((tau) => ({
    tau,
    metricas: calcularMetricasF05(
      amostrasComScore.map((a) => ({
        id: a.id,
        esperadoEditalValido: a.esperadoEditalValido,
        preditoAprovado: a.score >= tau,
        scoreObtido: a.score,
      })),
    ),
  }));

  let melhor = curva[0];
  for (const ponto of curva) {
    if (
      ponto.metricas.f05 > melhor.metricas.f05 ||
      (ponto.metricas.f05 === melhor.metricas.f05 && ponto.metricas.precisao > melhor.metricas.precisao)
    ) {
      melhor = ponto;
    }
  }

  return { melhor, curva };
}
