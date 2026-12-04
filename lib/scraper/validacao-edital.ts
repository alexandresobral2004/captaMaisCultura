/**
 * Validação manual de edital: diagnóstico de por que ele passou, sugestão de correção e plano das ações.
 * Função pura: sem I/O. Quem grava no banco é a rota de validação, que só executa o plano.
 */
import { normalizar, type TipoItem } from './tipo-item';
import { casaAmostra, type RegrasAvaliadas } from './padroes/avaliador';
import { validarRegexSegura } from './padroes/regex-segura';
import type { AmostraPadrao } from './padroes/tipos';
import { normalizarUrlBloqueio } from './url-bloqueio';

export type EtapaLiberou =
  | 'triagem' | 'link_direto' | 'pdf_no_html' | 'pdf_s3' | 'descricao_api'
  | 'documento_palavras' | 'documento_jev' | 'padrao';

/** Linha do funil de um edital, com só o que o diagnóstico usa. */
export interface DecisaoFunilEdital {
  etapa: string;
  resultado: string;
  probabilidade: number | null;
}

export interface DiagnosticoPassagem {
  etapaLiberou: EtapaLiberou;
}

export interface SugestaoCorrecao {
  /** Palavras do título que nenhum válido do grupo tem. */
  palavrasAusentes: string[];
  /** Regex do prefixo do caminho, se ele não aparece em nenhum válido. Null quando não há como sugerir. */
  regexExclusao: string | null;
}

const FONTE_PARA_ETAPA: Record<string, EtapaLiberou> = {
  pdf_s3: 'pdf_s3',
  pdf_link: 'link_direto',
  html_link: 'pdf_no_html',
  descricao_api: 'descricao_api',
};

const escapar = (texto: string): string => texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function diagnosticarPassagem(entrada: {
  fonteConteudo: string | null;
  funil: DecisaoFunilEdital[];
  amostra: AmostraPadrao;
  padroes: RegrasAvaliadas[];
}): DiagnosticoPassagem {
  if (entrada.padroes.some((p) => casaAmostra(p, entrada.amostra))) {
    return { etapaLiberou: 'padrao' };
  }
  const documento = entrada.funil.find((d) => d.etapa === 'documento' && d.resultado === 'passou');
  if (documento) {
    return { etapaLiberou: documento.probabilidade !== null ? 'documento_jev' : 'documento_palavras' };
  }
  return { etapaLiberou: (entrada.fonteConteudo && FONTE_PARA_ETAPA[entrada.fonteConteudo]) || 'triagem' };
}

/** Regex de exclusão pelo primeiro segmento do caminho, se nenhum válido estiver sob ele. */
function regexDePrefixo(url: string, validos: AmostraPadrao[]): string | null {
  let caminho: URL;
  try {
    caminho = new URL(url);
  } catch {
    return null;
  }
  const segmento = caminho.pathname.split('/').filter(Boolean)[0];
  if (!segmento) return null;
  const prefixo = `/${segmento}/`;
  if (validos.some((v) => v.url.includes(prefixo))) return null;

  const fonte = `^https?://(www\\.)?${escapar(caminho.hostname.replace(/^www\./, ''))}${escapar(prefixo)}`;
  return validarRegexSegura(fonte).ok ? fonte : null;
}

export function sugerirCorrecao(entrada: {
  titulo: string;
  url: string;
  validos: AmostraPadrao[];
}): SugestaoCorrecao {
  const presentes = new Set(
    entrada.validos.flatMap((v) => [...v.palavrasChave, ...v.cabecalho.split(/\s+/)]).map(normalizar),
  );
  const palavrasAusentes = Array.from(new Set(
    normalizar(entrada.titulo)
      .split(/[^a-z0-9]+/)
      .filter((p) => p.length >= 4 && !presentes.has(p)),
  )).sort();

  return { palavrasAusentes, regexExclusao: regexDePrefixo(entrada.url, entrada.validos) };
}

export interface ItemDaValidacao {
  urlDocumento: string | null;
  dominio: string;
  tipoItem: TipoItem;
  cabecalho: string;
  palavrasChave: string[];
}

export interface EntradaPlanejamento {
  status: 'valido' | 'invalido';
  motivo: string | null;
  /** Órgão já normalizado (ver normalizarOrgao). */
  edital: { id: string; titulo: string; link: string | null; fonteConteudo: string | null; orgao: string };
  item: ItemDaValidacao;
  funil: DecisaoFunilEdital[];
  /** Padrões do órgão+domínio+tipo, com id e modo. */
  padroes: { id: number; modo: string; regras: RegrasAvaliadas; palavrasProibidas: string[] }[];
  /** Válidos do mesmo grupo (órgão+domínio+tipo), para a sugestão. */
  validos: AmostraPadrao[];
}

export interface BloqueioPlanejado {
  chave: string;
  urlOriginal: string;
  dominio: string;
  editalId: string;
  titulo: string;
  motivo: string | null;
  etapaLiberou: EtapaLiberou;
  diagnostico: DiagnosticoPassagem;
  sugestao: SugestaoCorrecao;
}

export interface PlanoValidacao {
  editalId: string;
  status: 'valido' | 'invalido';
  statusItens: 'valido' | 'invalido';
  bloqueios: BloqueioPlanejado[];
  /** Chaves a desbloquear (só no Válido). */
  desbloquear: string[];
  /** Palavras a acrescentar em palavras_proibidas, só de padrões em 'observar'. */
  correcoes: { padraoId: number; palavra: string }[];
  recalcularSemente: boolean;
}

function amostraDoItem(item: ItemDaValidacao, url: string, orgao: string): AmostraPadrao {
  return {
    url,
    cabecalho: item.cabecalho,
    palavrasChave: item.palavrasChave,
    status: 'invalido',
    orgao,
    dominio: item.dominio,
    tipoItem: item.tipoItem,
  };
}

/** Chaves de bloqueio das URLs do edital e do documento, sem repetição. Nunca inclui a chave de domínio. */
function chavesDoEdital(edital: EntradaPlanejamento['edital'], item: ItemDaValidacao): { chave: string; url: string }[] {
  const urls = [edital.link, item.urlDocumento].filter((u): u is string => u !== null && u !== '');
  const vistos = new Map<string, string>();
  for (const url of urls) {
    const chave = normalizarUrlBloqueio(url);
    if (chave !== null && !vistos.has(chave)) vistos.set(chave, url);
  }
  return Array.from(vistos, ([chave, url]) => ({ chave, url }));
}

export function planejarValidacao(entrada: EntradaPlanejamento): PlanoValidacao {
  const chaves = chavesDoEdital(entrada.edital, entrada.item);
  const base = {
    editalId: entrada.edital.id,
    status: entrada.status,
    statusItens: entrada.status,
  };

  if (entrada.status === 'valido') {
    return {
      ...base,
      bloqueios: [],
      desbloquear: chaves.map((c) => c.chave),
      correcoes: [],
      recalcularSemente: true,
    };
  }

  const url = entrada.item.urlDocumento ?? entrada.edital.link ?? '';
  const amostra = amostraDoItem(entrada.item, url, entrada.edital.orgao);
  const diagnostico = diagnosticarPassagem({
    fonteConteudo: entrada.edital.fonteConteudo,
    funil: entrada.funil,
    amostra,
    padroes: entrada.padroes.map((p) => p.regras),
  });
  const sugestao = sugerirCorrecao({ titulo: entrada.edital.titulo, url, validos: entrada.validos });

  const bloqueios: BloqueioPlanejado[] = chaves.map(({ chave, url: urlOriginal }) => ({
    chave,
    urlOriginal,
    dominio: entrada.item.dominio,
    editalId: entrada.edital.id,
    titulo: entrada.edital.titulo,
    motivo: entrada.motivo,
    etapaLiberou: diagnostico.etapaLiberou,
    diagnostico,
    sugestao,
  }));

  // Palavras do item que nenhum válido tem e que ainda não são proibidas: só em padrões que casaram o item.
  const palavrasDoItem = new Set(entrada.item.palavrasChave.map(normalizar));
  const candidatas = sugestao.palavrasAusentes.filter((p) => palavrasDoItem.has(p));
  const correcoes = entrada.padroes
    .filter((p) => p.modo === 'observar' && casaAmostra(p.regras, amostra))
    .flatMap((p) => candidatas
      .filter((palavra) => !p.palavrasProibidas.includes(palavra))
      .map((palavra) => ({ padraoId: p.id, palavra })));

  return {
    ...base,
    bloqueios,
    desbloquear: [],
    correcoes,
    recalcularSemente: false,
  };
}
