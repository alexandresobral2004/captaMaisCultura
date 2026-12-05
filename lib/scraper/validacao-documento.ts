import { consultarJev, jevDisponivel, obterModeloJev } from '../ai/jev';
import { registrarUsoJev } from '../ai/uso-ia';
import { DOCUMENTO_ACEITAR, DOCUMENTO_DESCARTAR, DOCUMENTO_MINIMO_DE_GRUPOS, DOCUMENTO_GRUPOS_SEM_JEV } from '../triagem/limiares';

/** Termos que só aparecem em item de menu ou página institucional: valem em qualquer tamanho de título. */
const MENU_INEQUIVOCO = /\b(ouvidoria|corregedoria|dados abertos|lei de acesso|acesso [àa] informa[çc][ãa]o|perguntas frequentes|d[úu]vidas frequentes|mapa do site|fale conosco|pol[íi]tica de privacidade|termos? de uso|prote[çc][ãa]o de dados|informa[çc][õo]es classificadas|todas as parcerias|presta[çc][ãa]o de contas|receitas e despesas|dados da administra[çc][ãa]o|saiba mais sobre|central de (atendimento|conte[úu]do)|centrais de conte[úu]do|redes de atendimento|links? de compartilhamento|compartilhe|buscar servi[çc]os|minhas solicita[çc][õo]es|painel estat[íi]stico|portal gov\.?br|base jur[íi]dica|regimento interno|estatuto d[oa]|carta de servi[çc]os|certid[ãa]o negativa|agenda de autoridades|plataforma lattes|canais d[oa]|mais not[íi]cias|link para copiar|copiar para [áa]rea de transfer[êe]ncia|servi[çc]o de informa[çc][ãa]o ao cidad[ãa]o)\b/i;

/** Palavras comuns demais para valer sozinhas: só contam em títulos curtos, como os de menu. */
const MENU_SO_EM_TITULO_CURTO = /\b(diretoria|presid[êe]ncia|categorias|treinamentos?|participa[çc][ãa]o social|manual|guias?|tutoriais?|galeria|agendamento|pain[eé]is?|programas estrat[ée]gicos|biografia|governan[çc]a|servidores|acessibilidade|diretrizes|a[çc][õo]es e programas|institucional|contato|sobre o|pol[íi]tica de|servi[çc]os para|composi[çc][ãa]o|resultados|entrevistas|compet[êe]ncias|licita[çc][õo]es e contratos|san[çc][õo]es administrativas|cobran[çc]a administrativa)\b/i;

/** Manchete de notícia (verbo de anúncio ou resultado de seleção): vale mesmo com palavra de chamada no título. */
const MANCHETE_DE_NOTICIA = /(?<![0-9A-Za-zÀ-ÖØ-öø-ÿ])(divulga|divulgam|divulgou|anuncia|anunciam|anunciou|pr[éêe]-?selecionad[oa]s?|homologa|homologam|homologou)(?![0-9A-Za-zÀ-ÖØ-öø-ÿ])|(?<![0-9A-Za-zÀ-ÖØ-öø-ÿ])resultado (preliminar|final)(?![0-9A-Za-zÀ-ÖØ-öø-ÿ])/i;

/** "confira" de manchete de notícia; só decide sozinho se o título não traz palavra de edital (ver tituloInstitucional). */
const CONFIRA_NOTICIA = /(?<![0-9A-Za-zÀ-ÖØ-öø-ÿ])confiram?(?![0-9A-Za-zÀ-ÖØ-öø-ÿ])/i;

const PALAVRA_DE_EDITAL = /(?<![0-9A-Za-zÀ-ÖØ-öø-ÿ])(edital|editais|chamadas?|chamamentos?)(?![0-9A-Za-zÀ-ÖØ-öø-ÿ])/i;

/** Sinal de que o título abre inscrições (palavra de chamada ou ano): menu de portal quase nunca tem. */
const SINAL_DE_CHAMADA = /\b(edital|editais|chamada|chamamento|sele[çc][ãa]o|concurso|pr[êe]mio|fomento|bolsas?|inscri[çc][õo]es|convocat[óo]ria|cadastro)\b|\b20\d\d\b/i;

const PALAVRAS_TITULO_CURTO = 5;

/** Regra 1: o título (ou o endereço) parece um item de menu e não um edital. */
export function tituloInstitucional(titulo: string, link = ''): boolean {
  if (/\b(edital|chamada)\b.{0,6}n[ºo°]?\s*\d+/i.test(titulo) || /\.pdf(\?|$)/i.test(link)) return false;
  if (MANCHETE_DE_NOTICIA.test(titulo)) return true;
  // "confira" sozinho é chamada de edital ("confira o edital"): só vale como notícia sem essas palavras
  if (CONFIRA_NOTICIA.test(titulo) && !PALAVRA_DE_EDITAL.test(titulo)) return true;
  if (SINAL_DE_CHAMADA.test(titulo)) return false;
  if (MENU_INEQUIVOCO.test(titulo)) return true;
  const palavras = titulo.trim().split(/\s+/).length;
  return palavras <= PALAVRAS_TITULO_CURTO && MENU_SO_EM_TITULO_CURTO.test(titulo);
}

/** Grupos de palavras que um edital de verdade costuma ter. Cada grupo conta uma vez. */
const GRUPOS: Record<string, RegExp> = {
  identificacao: /\bedital\b|chamada p[úu]blica|chamamento p[úu]blico|chamada\s+(\w+\s+)?n[ºo°]\s*\d+/i,
  objeto: /\bdo objeto\b|\bobjeto\b|objetivos? d[aoe]s? (chamada|edital|programa)/i,
  inscricao: /inscri[cç][õo]es?|submiss[ãa]o de propostas|envio de propostas|apresenta[cç][ãa]o de propostas/i,
  prazo: /\bprazos?\b|cronograma|data limite|per[íi]odo de inscri/i,
  elegibilidade: /elegibilidade|requisitos? (para|de) participa|podem participar|proponentes?|quem pode/i,
  recursos: /recursos financeiros|valor (m[áa]ximo|total|global)|dota[cç][ãa]o or[çc]ament[aá]ria|itens financi[áa]veis|R\$\s*[\d.]+/i,
  selecao: /crit[ée]rios? de (sele[cç][ãa]o|avalia[cç][ãa]o|julgamento)|julgamento (das|de) propostas|an[áa]lise de m[ée]rito/i,
  finais: /disposi[cç][õo]es finais|impugna[cç][ãa]o|recursos administrativos|resultado final/i,
};

/**
 * Grupos "fortes": dizem o que o edital financia (objeto) ou como participar (inscrição).
 * Um manual ou uma notícia pode ter prazo, recursos e "edital" no texto sem nunca abrir inscrições.
 */
export const GRUPOS_FORTES = ['objeto', 'inscricao'];

/** Com menos grupos que isto o documento é descartado sem consultar o Jev. */
export const MINIMO_DE_GRUPOS = DOCUMENTO_MINIMO_DE_GRUPOS;
/** Com este número de grupos, sem Jev, o documento é aceito pela regra. */
export const GRUPOS_PARA_ACEITAR_SEM_JEV = DOCUMENTO_GRUPOS_SEM_JEV;

export interface SinaisDeEdital {
  /** Grupos presentes e a palavra que casou em cada um. */
  termos: { grupo: string; palavra: string }[];
  /** Pequenos trechos do documento ao redor das palavras, para o Jev decidir. */
  trechos: string[];
}

/** Procura no texto as palavras típicas de edital e guarda um trecho curto de cada. */
export function buscarSinaisDeEdital(texto: string, tamanhoTrecho = 90): SinaisDeEdital {
  const limpo = (texto || '').replace(/\s+/g, ' ');
  const termos: SinaisDeEdital['termos'] = [];
  const trechos: string[] = [];
  for (const [grupo, regex] of Object.entries(GRUPOS)) {
    const m = regex.exec(limpo);
    if (!m) continue;
    termos.push({ grupo, palavra: m[0].trim() });
    const ini = Math.max(0, m.index - tamanhoTrecho);
    const fim = Math.min(limpo.length, m.index + m[0].length + tamanhoTrecho);
    trechos.push(`${ini > 0 ? '…' : ''}${limpo.slice(ini, fim).trim()}${fim < limpo.length ? '…' : ''}`);
  }
  return { termos, trechos };
}

export interface ResultadoValidacao {
  /** valido: segue para análise; duvida: uma pessoa revisa; descartado: não é edital. */
  decisao: 'valido' | 'duvida' | 'descartado';
  /** 'regra' = decidido pelas palavras; 'jev' = decidido pelo Jev. */
  etapa: 'regra' | 'jev' | 'padrao';
  motivo: string;
  termos: string[];
  /** Nomes dos grupos de palavras presentes (alimentam a camada C4 da pontuação). */
  grupos: string[];
  /** Probabilidade de ser edital segundo o Jev, quando consultado. */
  probabilidade?: number;
}

export type JulgarEdital = (entrada: {
  titulo: string;
  orgao: string;
  termos: string[];
  trechos: string[];
  /** Só para o registro de custo; não vai ao Jev. */
  editalId?: string;
}) => Promise<number>;

/** Pergunta ao Jev, com as palavras e os trechos encontrados, se o documento é mesmo um edital. */
export const julgarComJev: JulgarEdital = async ({ editalId, ...estado }) => {
  const { answers, usage, model } = await consultarJev(estado, {
    edital: {
      type: 'noul',
      instructions:
        'O documento é um edital, chamada pública ou chamamento que abre inscrições para quem quer submeter uma proposta, projeto ou candidatura, com regras de participação? Use o título, as palavras encontradas e os trechos.',
      criteria: {
        true: 'Define objeto, quem pode participar, prazo ou forma de inscrição e regras de seleção de propostas.',
        false: 'É manual, guia, notícia, resultado, página institucional, relatório ou outro texto que não abre inscrições.',
      },
    },
  });
  void registrarUsoJev({ origem: 'validacao_documento', editalId }, model || obterModeloJev(), usage);
  return answers.edital.noul;
};

/** Aceita acima deste valor; descarta só abaixo do segundo; entre os dois vai para revisão. */
export const CORTE_ACEITAR = DOCUMENTO_ACEITAR;
export const CORTE_DESCARTAR = DOCUMENTO_DESCARTAR;

/**
 * Número do edital no formato N/AAAA (ex.: "Edital 02/2026" -> "2/2026").
 * Não casa dentro de datas: em "30/11/2026" o "11/2026" vem precedido de "/".
 */
const NUMERO_EDITAL = /(?<![\d/])(\d{1,4})\s*\/\s*(20\d\d)(?![\d/])/g;
const TAMANHO_CABECALHO = 800;

function normalizarNumero(m: RegExpExecArray): string {
  return `${Number(m[1])}/${m[2]}`;
}

function numerosEmTrecho(trecho: string): string[] {
  return Array.from(trecho.matchAll(NUMERO_EDITAL), normalizarNumero);
}

export type SituacaoPertinencia = 'confirmada' | 'nao_cita' | 'outro_edital' | 'sem_numero';

/**
 * Verifica se o documento é do edital do título, pelo número N/AAAA.
 * - outro_edital: o cabeçalho do documento traz outro número (é resultado ou anexo de outro edital);
 * - nao_cita: o título tem número, mas o documento nunca o menciona;
 * - confirmada: o número do título aparece no documento;
 * - sem_numero: o título não traz número, então não há como conferir.
 */
export function verificarPertinencia(titulo: string, texto: string): { situacao: SituacaoPertinencia; numeroDoEdital?: string } {
  const m = /(?<![\d/])(\d{1,4})\s*\/\s*(20\d\d)(?![\d/])/.exec(titulo || '');
  if (!m) return { situacao: 'sem_numero' };
  const numeroDoEdital = normalizarNumero(m);

  const limpo = (texto || '').replace(/\s+/g, ' ');
  const numerosNoCabecalho = numerosEmTrecho(limpo.slice(0, TAMANHO_CABECALHO));
  if (numerosNoCabecalho.length > 0) {
    return numerosNoCabecalho.includes(numeroDoEdital)
      ? { situacao: 'confirmada', numeroDoEdital }
      : { situacao: 'outro_edital', numeroDoEdital: numerosNoCabecalho[0] };
  }
  return numerosEmTrecho(limpo).includes(numeroDoEdital)
    ? { situacao: 'confirmada', numeroDoEdital }
    : { situacao: 'nao_cita', numeroDoEdital };
}

/**
 * Segunda etapa da triagem: valida o texto de um documento já baixado.
 * 0) Pertinência: se o cabeçalho é de outro edital, descarta; se nunca cita o número do edital, não aceita sozinho.
 * 1) Regra: precisa ter palavras de pelo menos MINIMO_DE_GRUPOS grupos.
 * 2) Jev: recebe título, palavras e trechos e decide, com três saídas (válido, dúvida, descartado).
 *    Sem Jev, vale só a regra: muitos grupos aceita, poucos vai para revisão.
 */
export async function validarDocumentoEdital(
  doc: { titulo: string; orgao: string; texto: string; editalId?: string },
  julgar: JulgarEdital | null = jevDisponivel() ? julgarComJev : null,
  opcoes: { padraoConfirma?: { id: number } } = {}
): Promise<ResultadoValidacao> {
  const pertinencia = verificarPertinencia(doc.titulo, doc.texto);
  if (pertinencia.situacao === 'outro_edital') {
    return {
      decisao: 'descartado',
      etapa: 'regra',
      motivo: `Documento é de outro edital (nº ${pertinencia.numeroDoEdital}), não do título`,
      termos: [],
      grupos: [],
    };
  }

  // Padrão que confirma dispensa o Jev, mas só depois de passar pela regra de grupos (sem ela, cai no fluxo normal)
  const confirmadoPorPadrao = opcoes.padraoConfirma ? aceitarPorPadrao(doc, opcoes.padraoConfirma.id) : null;
  const resultado = confirmadoPorPadrao ?? (await classificarDocumento(doc, julgar));
  if (pertinencia.situacao === 'nao_cita' && resultado.decisao === 'valido') {
    return {
      ...resultado,
      decisao: 'duvida',
      motivo: `${resultado.motivo}; documento não cita o nº ${pertinencia.numeroDoEdital} do edital, vai para revisão`,
    };
  }
  return resultado;
}

/** Válido por padrão, sem Jev. Devolve null quando não há grupos suficientes (a regra decide). */
function aceitarPorPadrao(doc: { texto: string }, padraoId: number): ResultadoValidacao | null {
  const { termos } = buscarSinaisDeEdital(doc.texto);
  if (termos.length < MINIMO_DE_GRUPOS) return null;
  const palavras = termos.map(t => t.palavra);
  return {
    decisao: 'valido',
    etapa: 'padrao',
    motivo: `Padrão #${padraoId} confirmou o cabeçalho; Jev não consultado`,
    termos: palavras,
    grupos: termos.map(t => t.grupo),
  };
}

async function classificarDocumento(
  doc: { titulo: string; orgao: string; texto: string; editalId?: string },
  julgar: JulgarEdital | null
): Promise<ResultadoValidacao> {
  const { termos, trechos } = buscarSinaisDeEdital(doc.texto);
  const palavras = termos.map(t => t.palavra);
  const grupos = termos.map(t => t.grupo);

  if (termos.length < MINIMO_DE_GRUPOS) {
    return {
      decisao: 'descartado',
      etapa: 'regra',
      motivo: `Quase nenhuma palavra de edital no documento (${termos.length} grupo${termos.length === 1 ? '' : 's'} de palavras)`,
      termos: palavras,
      grupos,
    };
  }
  // Grupos suficientes, mas nenhum forte (objeto ou inscrição): combinação frouxa, não decide sozinha
  const temGrupoForte = termos.some(t => GRUPOS_FORTES.includes(t.grupo));

  const pelaRegra = (aviso: string): ResultadoValidacao => ({
    decisao: termos.length >= GRUPOS_PARA_ACEITAR_SEM_JEV && temGrupoForte ? 'valido' : 'duvida',
    etapa: 'regra',
    motivo: `${termos.length} grupos de palavras de edital${temGrupoForte ? '' : ', sem objeto nem inscrição'} (${aviso})`,
    termos: palavras,
    grupos,
  });
  if (!julgar) return pelaRegra('Jev indisponível');

  try {
    const probabilidade = await julgar({ titulo: doc.titulo, orgao: doc.orgao, termos: palavras, trechos, editalId: doc.editalId });
    const pct = Math.round(probabilidade * 100);
    const decisao = probabilidade >= CORTE_ACEITAR ? 'valido' : probabilidade <= CORTE_DESCARTAR ? 'descartado' : 'duvida';
    return {
      decisao,
      etapa: 'jev',
      probabilidade,
      motivo:
        decisao === 'valido' ? `Jev confirmou que é edital (${pct}%)`
        : decisao === 'descartado' ? `Jev indicou que não é edital (${pct}%)`
        : `Jev ficou em dúvida se é edital (${pct}%)`,
      termos: palavras,
      grupos,
    };
  } catch {
    return pelaRegra('Jev não respondeu');
  }
}
