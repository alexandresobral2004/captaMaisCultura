export type TipoItemUi = 'edital_pdf' | 'edital_html' | 'chamada_publica' | 'chamada_submissao' | 'indefinido';
export type StatusItemUi = 'pendente' | 'valido' | 'invalido';

/** Item como a API /api/v1/itens-baixados devolve (campos já convertidos: palavras_chave é lista). */
export interface ItemBaixadoResposta {
  id: number;
  editalId: string;
  portal: string | null;
  titulo: string | null;
  urlOrigem: string | null;
  urlDocumento: string | null;
  dominio: string | null;
  formato: string | null;
  tipoItem: TipoItemUi;
  tipoConfianca: number | null;
  tipoMotivo: string | null;
  cabecalho: string | null;
  palavrasChave: string[];
  decisaoDocumento: string | null;
  motivoDocumento: string | null;
  statusValidacao: StatusItemUi;
  validadoEm: string | null;
  motivoValidacao: string | null;
  criadoEm: string | null;
}

export interface ListaItensBaixadosResposta {
  success: boolean;
  data: ItemBaixadoResposta[];
  pagination: { page: number; limit: number; total: number; pages: number };
}

export const TIPOS_ITEM: TipoItemUi[] = ['edital_pdf', 'edital_html', 'chamada_publica', 'chamada_submissao', 'indefinido'];

export type FiltroStatusUi = StatusItemUi | 'todos';
const FILTROS_STATUS: FiltroStatusUi[] = ['pendente', 'valido', 'invalido', 'todos'];

/** Guard para o valor vindo do select: sem cast. */
export function ehFiltroStatus(valor: string): valor is FiltroStatusUi {
  return FILTROS_STATUS.some((f) => f === valor);
}

export const TIPO_ITEM_LABEL: Record<TipoItemUi, string> = {
  edital_pdf: 'Edital em PDF',
  edital_html: 'Edital em página',
  chamada_publica: 'Chamada pública',
  chamada_submissao: 'Chamada de submissão',
  indefinido: 'Não identificado',
};

export const STATUS_LABEL: Record<StatusItemUi, string> = {
  pendente: 'Pendente',
  valido: 'Válido',
  invalido: 'Inválido',
};

export const STATUS_BADGE: Record<StatusItemUi, 'warning' | 'success' | 'danger'> = {
  pendente: 'warning',
  valido: 'success',
  invalido: 'danger',
};

/** Só http(s) vira link clicável; qualquer outro esquema (javascript:, data:) é ignorado. */
export function ehLinkExterno(url: string | null): url is string {
  return url !== null && /^https?:\/\//i.test(url);
}
