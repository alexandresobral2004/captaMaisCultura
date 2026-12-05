/**
 * Caminhos de notícia, comunicado ou listagem de notícias em portais gov.br.
 * Um link desses aponta para uma matéria sobre o edital, não para o edital.
 */
const CAMINHO_DE_NOTICIA = /\/(noticias?|comunicados?|imprensa)(\/|$|\?|#)/i;

/** True quando o link é de notícia ou comunicado, e não de uma página de edital. */
export function linkEhPaginaDeNoticia(link: string): boolean {
  return CAMINHO_DE_NOTICIA.test(link);
}

/**
 * Páginas institucionais e anexos de chamada que não são edital nem chamada pública.
 * Ex.: "Olimpíadas Científicas" (popularização da ciência) e "Anexo I - Critérios...".
 */
const PAGINA_NAO_EDITAL = /(popularizacao-da-ciencia|olimpiadas?-cientificas?|\/anexo[-_\s]|critérios|criterios)/i;

/** True quando link ou título indica página institucional ou anexo, e não edital. */
export function linkEhPaginaNaoEdital(link: string, titulo = ''): boolean {
  return PAGINA_NAO_EDITAL.test(link) || PAGINA_NAO_EDITAL.test(titulo);
}

/**
 * Páginas de listagem que reúnem chamadas abertas (ex.: "Chamadas em Análise").
 * Não são editais: o coletor abre a página e usa os links de chamada que ela contém.
 */
const PAGINA_DE_LISTAGEM = /\/(analise-em-andamento|chamadas-abertas|chamadas-publicas|todas-as-chamadas)\/?(\?|#|$)/i;

/** True quando o link aponta para uma listagem de chamadas, e não para uma chamada. */
export function linkEhListagemDeChamadas(link: string): boolean {
  return PAGINA_DE_LISTAGEM.test(link);
}

/** Texto que indica chamada ou edital de fato. Usado para filtrar os links de dentro de uma listagem. */
const TEXTO_DE_CHAMADA = /(chamada|edital|credenciamento|sele[cç][aã]o|inscri[cç][õo]es|aberta)/i;

/** True quando um link de listagem tem texto de chamada e não é página institucional nem notícia. */
export function linkEhChamadaDaListagem(link: string, texto: string): boolean {
  return TEXTO_DE_CHAMADA.test(texto) && !linkEhPaginaDeNoticia(link) && !linkEhPaginaNaoEdital(link, texto);
}

/** True quando o texto de uma página HTML tem vocabulário de edital ou chamada. */
export function textoTemVocabularioDeEdital(texto: string): boolean {
  return /(chamada\s+(p[uú]blica|aberta)|edital|sele[cç][aã]o p[uú]blica|credenciamento|inscri[cç][õo]es abertas)/i.test(texto);
}
