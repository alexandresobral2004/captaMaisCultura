import type { PadraoAtivo } from '../scraper/padroes/casar';
import {
  type ConfigExecucaoFailFast,
  type FaseFailFast,
  type ResumoFunilFailFast,
  type TelemetriaFaseFailFast,
  criarConfigPadraoFailFast,
} from './tipos';

const ROTULOS_FASE: Readonly<Record<FaseFailFast, string>> = {
  fase1_discovery: 'F1 Discovery',
  fase2_frontier: 'F2 URL Frontier',
  fase3_transport: 'F3 Transport Guard',
  fase4_parsing: 'F4 Parsing & Forense',
  fase5_filtering: 'F5 Gopher & YARA',
  fase6_evaluation: 'F6 Regras & Zone Score',
  fase7_governance: 'F7 MinHash & Persistência',
};

const ORDEM_FASES: readonly FaseFailFast[] = [
  'fase1_discovery',
  'fase2_frontier',
  'fase3_transport',
  'fase4_parsing',
  'fase5_filtering',
  'fase6_evaluation',
  'fase7_governance',
];

interface ContadorFaseInterno {
  entraram: number;
  passaram: number;
  descartados: number;
  motivos: Map<string, number>;
}

/**
 * Estado isolado de uma única execução do pipeline Fail-Fast.
 * Zero estado mutável em nível de módulo: cada job cria sua própria instância.
 */
export class TelemetriaExecucaoFailFast {
  private readonly fases = new Map<FaseFailFast, ContadorFaseInterno>();
  private bytesEconomizados = 0;
  private chamadasIaEconomizadas = 0;
  private ocrAcionados = 0;
  private ocrPendentes = 0;
  private espelhosMinHash = 0;
  private tavilyUsado = false;

  constructor() {
    for (const fase of ORDEM_FASES) {
      this.fases.set(fase, {
        entraram: 0,
        passaram: 0,
        descartados: 0,
        motivos: new Map<string, number>(),
      });
    }
  }

  registrarEntrada(fase: FaseFailFast, qtd = 1): void {
    const c = this.fases.get(fase);
    if (c) c.entraram += qtd;
  }

  registrarAprovacao(fase: FaseFailFast, qtd = 1): void {
    const c = this.fases.get(fase);
    if (c) c.passaram += qtd;
  }

  registrarCorte(
    fase: FaseFailFast,
    regra: string,
    opcoes?: { bytesEconomizados?: number; chamadasIaEconomizadas?: number },
  ): void {
    const c = this.fases.get(fase);
    if (c) {
      c.descartados += 1;
      c.motivos.set(regra, (c.motivos.get(regra) ?? 0) + 1);
    }
    if (opcoes?.bytesEconomizados && opcoes.bytesEconomizados > 0) {
      this.bytesEconomizados += opcoes.bytesEconomizados;
    }
    this.chamadasIaEconomizadas += opcoes?.chamadasIaEconomizadas ?? 1;
  }

  adicionarBytesEconomizados(bytes: number): void {
    if (bytes > 0) this.bytesEconomizados += bytes;
  }

  registrarOcrAcionado(): void {
    this.ocrAcionados += 1;
  }

  registrarOcrPendente(): void {
    this.ocrPendentes += 1;
  }

  registrarEspelhoMinHash(): void {
    this.espelhosMinHash += 1;
    this.chamadasIaEconomizadas += 1;
  }

  marcarTavilyUsado(): void {
    this.tavilyUsado = true;
  }

  resumo(): ResumoFunilFailFast {
    const fases: TelemetriaFaseFailFast[] = ORDEM_FASES.map((chave) => {
      const c = this.fases.get(chave)!;
      const topMotivos = Array.from(c.motivos.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([regra, qtd]) => ({ regra, qtd }));
      return {
        fase: ROTULOS_FASE[chave],
        entraram: c.entraram,
        passaram: c.passaram,
        descartados: c.descartados,
        topMotivos,
      };
    });

    return {
      motor: 'failfast',
      bytesEconomizados: this.bytesEconomizados,
      chamadasIaEconomizadas: this.chamadasIaEconomizadas,
      ocrAcionados: this.ocrAcionados,
      ocrPendentes: this.ocrPendentes,
      espelhosMinHash: this.espelhosMinHash,
      tavilyUsado: this.tavilyUsado,
      fases,
    };
  }
}

export interface ContextoExecucaoFailFast {
  readonly jobId: string;
  readonly config: ConfigExecucaoFailFast;
  readonly telemetria: TelemetriaExecucaoFailFast;
  /** Padrões aprendidos ativos, carregados uma vez por busca. Vazio desliga o reconhecimento. */
  readonly padroes: ReadonlyArray<PadraoAtivo>;
  reservarCotaOcr(): boolean;
  verificarCancelamento(): Promise<void>;
}

export function criarContextoExecucaoFailFast(params: {
  jobId: string;
  config?: Partial<ConfigExecucaoFailFast>;
  padroes?: ReadonlyArray<PadraoAtivo>;
  verificarCancelamento?: () => Promise<void>;
}): ContextoExecucaoFailFast {
  const config = criarConfigPadraoFailFast(params.config);
  const telemetria = new TelemetriaExecucaoFailFast();
  let ocrUsados = 0;

  return {
    jobId: params.jobId,
    config,
    telemetria,
    padroes: params.padroes ?? [],
    reservarCotaOcr(): boolean {
      if (!config.usarOcrLlamaParse) return false;
      if (ocrUsados >= config.maxOcrPorBusca) return false;
      ocrUsados += 1;
      return true;
    },
    async verificarCancelamento(): Promise<void> {
      if (params.verificarCancelamento) {
        await params.verificarCancelamento();
      }
    },
  };
}
