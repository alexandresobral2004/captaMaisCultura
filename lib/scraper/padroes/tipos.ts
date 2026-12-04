/**
 * Tipos do núcleo de padrões de edital. Sem I/O: quem lê e grava o banco é repositorio.ts.
 */
import type { TipoItem } from '../tipo-item';

export type ModoPadrao = 'observar' | 'aplicar';
/** 'semente': padrão criado de um único válido. Só registra e mostra selo; nunca bloqueia nem pula o Jev. */
export type OrigemPadrao = 'gerado' | 'manual' | 'semente';

/** Item já validado (valido/invalido) usado como amostra para gerar e avaliar padrões. */
export interface AmostraPadrao {
  url: string;
  cabecalho: string;
  palavrasChave: string[];
  status: 'valido' | 'invalido';
  /** Órgão normalizado (ver normalizarOrgao). Parte da chave do padrão. */
  orgao: string;
  dominio: string;
  tipoItem: TipoItem;
}

/** Regra gerada a partir das amostras válidas de um (domínio, tipo_item). */
export interface PadraoCandidato {
  orgao: string;
  dominio: string;
  tipoItem: TipoItem;
  origem: OrigemPadrao;
  regexUrl: string;
  regexCabecalho: string | null;
  palavrasObrigatorias: string[];
  palavrasProibidas: string[];
}

export interface MetricasPadrao {
  amostras: number;
  validas: number;
  invalidas: number;
  acertos: number;
  falsosPositivos: number;
  /** null quando nenhuma amostra casou. */
  precisao: number | null;
  /** null quando não há válidos. */
  recall: number | null;
}

export interface LimiaresGeracao {
  /** Mínimo de válidos no grupo para gerar qualquer regra. */
  minValidos: number;
  /** Fração mínima de válidos em que um n-grama de cabeçalho precisa aparecer. */
  suporteCabecalho: number;
  /** Máximo de n-gramas de cabeçalho na regex. */
  maxNgramasCabecalho: number;
  /** Quantos inválidos do domínio precisam ter a palavra para ela virar proibida. */
  minInvalidosProibida: number;
}

export interface LimiaresAplicacao {
  minAmostras: number;
  falsosPositivosMaximos: number;
  recallMinimo: number;
}

export const LIMIARES_PADRAO = {
  gerar: {
    minValidos: 3,
    suporteCabecalho: 0.8,
    maxNgramasCabecalho: 3,
    minInvalidosProibida: 2,
  } satisfies LimiaresGeracao,
  aplicar: {
    minAmostras: 5,
    falsosPositivosMaximos: 0,
    recallMinimo: 0.9,
  } satisfies LimiaresAplicacao,
};
