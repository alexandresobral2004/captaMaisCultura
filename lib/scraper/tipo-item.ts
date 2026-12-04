/**
 * Classificação do item baixado (formato + natureza). Função pura: sem rede, sem banco.
 * Só classifica e marca a confiança; não descarta nenhum item.
 */

export type FonteTexto = 'pdf_s3' | 'pdf_link' | 'html_link' | 'descricao_api' | 'sem_pdf';

export type FormatoItem = 'pdf' | 'html' | 'descricao_api' | 'nenhum';

export type TipoItem = 'edital_pdf' | 'edital_html' | 'chamada_publica' | 'chamada_submissao' | 'indefinido';

export interface EntradaTipoItem {
  fonte: FonteTexto;
  /** O buffer começa com `%PDF-`. */
  assinaturaPdf: boolean;
  contentType?: string;
  titulo: string;
  texto: string;
}

export interface ClassificacaoTipoItem {
  formato: FormatoItem;
  formatoSuspeito: boolean;
  tipoItem: TipoItem;
  tipoConfianca: number;
  tipoMotivo: string;
}

/** Quantos caracteres do início do texto contam como cabeçalho. */
const JANELA_CABECALHO = 2000;

const REGEX = {
  frasePrecedencia: /edital de (?:chamada publica|chamamento publico)/,
  chamadaPublica: /chamada publica|chamamento publico/,
  edital: /\bedital\s+(?:n\.?\s*[º°o]?\.?\s*)?\d+\s*\/\s*20\d{2}/,
  chamadaSubmissao: /submissao de (?:projetos|propostas)|envio de propostas|chamada para (?:projetos|propostas|artigos|trabalhos)|call for/,
};

/** Minúsculas, sem acento e com espaços colapsados. Usada também pelos padrões de edital. */
export function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

interface Achado {
  trecho: string;
  origem: 'cabecalho' | 'titulo';
}

/** Procura no cabeçalho primeiro e depois no título. */
function buscar(regex: RegExp, cabecalho: string, titulo: string): Achado | null {
  const noCabecalho = cabecalho.match(regex);
  if (noCabecalho) return { trecho: noCabecalho[0], origem: 'cabecalho' };
  const noTitulo = titulo.match(regex);
  if (noTitulo) return { trecho: noTitulo[0], origem: 'titulo' };
  return null;
}

type Natureza = 'chamada_publica' | 'chamada_submissao' | 'edital';

interface ResultadoNatureza {
  natureza: Natureza | null;
  confianca: number;
  motivo: string;
}

function classificarNatureza(cabecalho: string, titulo: string): ResultadoNatureza {
  const frase = buscar(REGEX.frasePrecedencia, cabecalho, titulo);
  if (frase) {
    return {
      natureza: 'chamada_publica',
      confianca: 0.9,
      motivo: `frasePrecedencia "${frase.trecho}" (${frase.origem})`,
    };
  }

  const candidatos: Array<{ natureza: Natureza; nome: string; achado: Achado }> = [];
  const publica = buscar(REGEX.chamadaPublica, cabecalho, titulo);
  if (publica) candidatos.push({ natureza: 'chamada_publica', nome: 'chamadaPublica', achado: publica });
  const edital = buscar(REGEX.edital, cabecalho, titulo);
  if (edital) candidatos.push({ natureza: 'edital', nome: 'edital', achado: edital });
  // Submissão é só o último recurso: não vale se já há chamada pública ou edital numerado
  if (!edital && !publica) {
    const submissao = buscar(REGEX.chamadaSubmissao, cabecalho, titulo);
    if (submissao) candidatos.push({ natureza: 'chamada_submissao', nome: 'chamadaSubmissao', achado: submissao });
  }

  if (candidatos.length === 0) {
    return { natureza: null, confianca: 0, motivo: 'nenhuma regra de natureza casou' };
  }
  if (candidatos.length > 1) {
    const casou = candidatos.map(c => `${c.nome} "${c.achado.trecho}"`).join(', ');
    return { natureza: null, confianca: 0.3, motivo: `ambíguo: ${casou}` };
  }

  const unico = candidatos[0];
  return {
    natureza: unico.natureza,
    confianca: unico.achado.origem === 'cabecalho' ? 0.9 : 0.7,
    motivo: `${unico.nome} "${unico.achado.trecho}" (${unico.achado.origem})`,
  };
}

function formatoDe(entrada: EntradaTipoItem): FormatoItem {
  if (entrada.fonte === 'descricao_api') return 'descricao_api';
  if (entrada.fonte === 'sem_pdf') return 'nenhum';
  return entrada.assinaturaPdf ? 'pdf' : 'html';
}

export function classificarTipoItem(entrada: EntradaTipoItem): ClassificacaoTipoItem {
  const formato = formatoDe(entrada);
  const formatoSuspeito = !!entrada.contentType?.toLowerCase().includes('pdf') && !entrada.assinaturaPdf;

  if (formato === 'descricao_api' || formato === 'nenhum') {
    return {
      formato,
      formatoSuspeito,
      tipoItem: 'indefinido',
      tipoConfianca: 0,
      tipoMotivo: `formato ${formato}: sem classificação de natureza`,
    };
  }

  const cabecalho = normalizar(entrada.texto).slice(0, JANELA_CABECALHO);
  const titulo = normalizar(entrada.titulo);
  const natureza = classificarNatureza(cabecalho, titulo);

  let tipoItem: TipoItem = 'indefinido';
  if (natureza.natureza === 'edital') {
    tipoItem = formato === 'pdf' ? 'edital_pdf' : 'edital_html';
  } else if (natureza.natureza === 'chamada_publica' || natureza.natureza === 'chamada_submissao') {
    tipoItem = natureza.natureza;
  }

  return {
    formato,
    formatoSuspeito,
    tipoItem,
    tipoConfianca: natureza.confianca,
    tipoMotivo: natureza.motivo,
  };
}
