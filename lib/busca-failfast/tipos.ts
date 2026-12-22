export type MotorBusca = 'legado' | 'failfast';

export type FaseFailFast =
  | 'fase1_discovery'
  | 'fase2_frontier'
  | 'fase3_transport'
  | 'fase4_parsing'
  | 'fase5_filtering'
  | 'fase6_evaluation'
  | 'fase7_governance';

export type TipoFonteDiscovery =
  | 'prosas_api'
  | 'capta_html'
  | 'portal_proprio_html'
  | 'sitemap'
  | 'rss'
  | 'api_json'
  | 'boolean_tavily'
  | 'html_index';

export interface CandidatoDescoberto {
  url: string;
  urlCanonica: string;
  fonteTipo: TipoFonteDiscovery;
  portalId: string;
  portalNome: string;
  orgao: string;
  eixoPortal: 'auto' | 'Cultura' | 'Pesquisa';
  tituloInferido?: string;
  trechoContexto?: string;
  descricaoOriginal?: string;
  valorTexto?: string;
  valorMax?: number;
  dataLimiteExplicita?: string; // ISO YYYY-MM-DD ou DD/MM/YYYY vindo de fonte estruturada
  lastmod?: string;
  pdfUrlDireta?: string;
  arquivosAnexos?: Array<{ descricao: string; url: string; tipo: string }>;
  scorePreFetch: number; // 0..100 calculado na Fase 2
  idSugerido?: string;
}

export interface DecisaoCurtoCircuito {
  aprovado: boolean;
  faseCorte?: FaseFailFast;
  regra?: string;
  motivo: string;
  bytesEconomizadosEstimados?: number;
  chamadasIaEconomizadas?: number;
}

export interface TelemetriaFaseFailFast {
  fase: string;
  entraram: number;
  passaram: number;
  descartados: number;
  topMotivos: Array<{ regra: string; qtd: number }>;
}

export interface ResumoFunilFailFast {
  motor: 'failfast';
  bytesEconomizados: number;
  chamadasIaEconomizadas: number;
  ocrAcionados: number;
  ocrPendentes: number;
  espelhosMinHash: number;
  tavilyUsado: boolean;
  fases: TelemetriaFaseFailFast[];
}

export interface ConfigExecucaoFailFast {
  tauAprovar: number;
  tauDuvida: number;
  minBytesPdf: number;
  maxBytesPdf: number;
  minPaginasPdf: number;
  maxPaginasPdf: number;
  minPalavrasHtml: number;
  maxPalavrasHtml: number;
  limiarJaccardMinHash: number;
  maxOcrPorBusca: number;
  usarTavily: boolean;
  usarOcrLlamaParse: boolean;
  hojeIso: string; // YYYY-MM-DD para validação temporal determinística
}

export interface MetadadosForensePdf {
  numPaginas: number;
  creator?: string;
  producer?: string;
  title?: string;
  charsAlfanumPorPagina: number;
  impressoDeNavegador: boolean;
  escaneadoSemTexto: boolean;
  ocrUtilizado: boolean;
  ocrIndisponivel: boolean;
}

export interface DocumentoExtraido {
  formato: 'pdf' | 'html';
  textoLimpo: string;
  totalPalavras: number;
  bufferPdf?: Buffer;
  urlFinalDocumento: string;
  contentType?: string;
  tamanhoBytes: number;
  forensePdf?: MetadadosForensePdf;
  linksPdfInternos?: Array<{ url: string; textoAncora: string; contextoPai: string }>;
}

export function criarConfigPadraoFailFast(overrides?: Partial<ConfigExecucaoFailFast>): ConfigExecucaoFailFast {
  const maxOcrEnv = Number(process.env.FAILFAST_MAX_OCR_POR_BUSCA ?? '10');
  const tauEnv = Number(process.env.FAILFAST_TAU_APROVAR ?? '65');
  const agora = new Date();
  // Data local America/Fortaleza (UTC-3) em YYYY-MM-DD
  const hojeLocal = new Date(agora.getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);

  return {
    tauAprovar: Number.isFinite(tauEnv) && tauEnv > 0 ? tauEnv : 65,
    tauDuvida: 45,
    minBytesPdf: 15 * 1024, // 15 KB
    maxBytesPdf: 40 * 1024 * 1024, // 40 MB
    minPaginasPdf: 1, // Reduzido de 2 para capturar editais enxutos (uma página)
    maxPaginasPdf: 150,
    minPalavrasHtml: 500,
    maxPalavrasHtml: 80_000,
    limiarJaccardMinHash: 0.85,
    maxOcrPorBusca: Number.isFinite(maxOcrEnv) && maxOcrEnv >= 0 ? maxOcrEnv : 10,
    usarTavily: Boolean(process.env.TAVILY_API_KEY),
    usarOcrLlamaParse: Boolean(process.env.LLAMA_CLOUD_API_KEY),
    hojeIso: hojeLocal,
    ...overrides,
  };
}
