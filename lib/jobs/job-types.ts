import type { ProgressoBusca } from '../scraper/progresso-busca';

export enum JobStatus {
  PENDENTE = 'PENDENTE',
  RODANDO = 'RODANDO',
  CONCLUIDO = 'CONCLUIDO',
  ERRO = 'ERRO'
}

/** Varredura semanal automática ou busca manual disparada pela tela de editais. */
export enum TipoJob {
  VARREDURA_SEMANAL = 'varredura_semanal',
  BUSCA_MANUAL = 'busca_manual'
}

export enum JobPhase {
  BUSCA = 'BUSCA',
  DOWNLOAD = 'DOWNLOAD',
  ANALISE = 'ANALISE',
  NOTIFICACAO = 'NOTIFICACAO',
  VALIDACAO = 'VALIDACAO'
}

export interface JobProgresso {
  totalEncontrados: number;
  totalValidados: number;
  totalDownloads: number;
  totalAnalisados: number;
  totalErros: number;
}

export interface ErroFase {
  fase: JobPhase;
  mensagem: string;
  timestamp: string;
}

export interface JobRecord extends JobProgresso {
  id: string;
  status: JobStatus;
  tipo: TipoJob;
  fase: JobPhase | null;
  /** Andamento da busca manual, lido pela tela. Null nas varreduras semanais. */
  progresso: ProgressoBusca | null;
  erroDetalhes: string | null; // JSON serializado de ErroFase[]
  iniciadoEm: string;
  finalizadoEm: string | null;
  atualizadoEm: string;
}

export interface JobResultado extends JobProgresso {
  jobId: string;
  status: JobStatus;
  erros: ErroFase[];
  iniciadoEm: string;
  finalizadoEm: string | null;
  duracaoMs: number;
}
