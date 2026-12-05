export interface Edital {
  id: string;
  titulo: string;
  orgao: string;
  valor: string;
  dataLimite: string;
  status: string;
  descricao: string;
  conteudoCompleto?: string;
  link: string;
  codigo?: string;
  criadoEm?: string;
  statusAnalise?: 'pendente' | 'pdf_baixado' | 'analisado' | 'sem_pdf' | 'descartado' | 'erro';
  /** Validação manual (admin/editor). Inválido sai da lista padrão. NULL = não avaliado. */
  validacaoEdital?: 'valido' | 'invalido' | null;
  validacaoEditalMotivo?: string | null;
  /** Fora do escopo do Capta+: some da lista padrão, como o inválido. */
  foraDoEscopo?: boolean | number | null;
  erroAnalise?: string;
  fonteConteudo?: string;
  analiseIA?: {
    resumo: string;
    objetivo?: string;
    requisitos: string[];
    elegibilidade: string;
    itensFinanciáveis: string[];
    documentosNecessarios?: string[];
    criteriosAvaliacao?: string[];
    pontosFracos?: string[];
    contatoEdital?: string;
    scoreAdequacao?: number;
  };
  areasTematicas?: string[];
  tipoProponente?: string[];
  tipoEdital?: 'chamada_publica' | 'evento_cientifico' | 'outro';
  modalidade?: string;
  abrangencia?: string;
  tecnologiaFoco?: string;
  categoriaArea?: string;
}
