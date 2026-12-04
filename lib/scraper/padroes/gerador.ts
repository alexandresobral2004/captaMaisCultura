/**
 * Gera padrões candidatos a partir de amostras já validadas. Função pura: sem I/O.
 * Agrupa por (domínio, tipo_item). Grupo com poucos válidos não gera nada, e o motivo aparece no retorno.
 */
import { normalizar, type TipoItem } from '../tipo-item';
import { validarRegexSegura } from './regex-segura';
import { LIMIARES_PADRAO, type AmostraPadrao, type LimiaresGeracao, type OrigemPadrao, type PadraoCandidato } from './tipos';

export interface GrupoIgnorado {
  orgao: string;
  dominio: string;
  tipoItem: TipoItem;
  validos: number;
  invalidos: number;
  motivo: string;
}

export interface ResultadoGeracao {
  candidatos: PadraoCandidato[];
  ignorados: GrupoIgnorado[];
}

type Parcial<T> = { ok: true; valor: T } | { ok: false; motivo: string };

const escapar = (texto: string): string => texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const ANO = /^20\d{2}$/;

/** Caminho da URL como lista de segmentos, sem query nem fragmento. */
function segmentosDoCaminho(url: string): string[] {
  const semQuery = url.split(/[?#]/)[0];
  const caminho = semQuery.match(/^https?:\/\/[^/]+(\/.*)?$/)?.[1] ?? '/';
  return caminho.slice(1).split('/');
}

/** Um segmento da regex a partir dos valores que as válidas têm nessa posição (mesmo esqueleto). */
function fragmentoSegmento(valores: string[]): string {
  const modelo = valores[0];
  if (!/\d/.test(modelo)) return escapar(modelo);
  if (valores.every((v) => ANO.test(v))) return '20\\d\\d';
  return modelo
    .split(/(\d+)/)
    .map((parte) => (/^\d+$/.test(parte) ? '\\d+' : escapar(parte)))
    .join('');
}

/**
 * Prefixo literal e segmentos com dígitos viram \d+ (ano vira 20\d\d). A partir do primeiro
 * segmento que diverge, o resto do caminho vira [^?#]*.
 */
function montarRegexUrl(dominio: string, urls: string[]): Parcial<string> {
  const caminhos = urls.map(segmentosDoCaminho);
  const temQuery = urls.some((u) => /[?#]/.test(u));

  let corpo = '';
  let fim = false;
  for (let k = 0; ; k++) {
    const valores = caminhos.map((c) => c[k]).filter((v): v is string => v !== undefined);
    if (valores.length === 0) {
      fim = true;
      break;
    }
    if (valores.length < caminhos.length) break;
    const esqueletos = valores.map((v) => v.replace(/\d+/g, '#'));
    if (!esqueletos.every((e) => e === esqueletos[0])) break;
    corpo += '/' + fragmentoSegmento(valores);
  }

  const cauda = fim ? '' : '[^?#]*';
  const sufixo = temQuery ? '(?:[?#].*)?$' : '$';
  const fonte = `^https?://(www\\.)?${escapar(dominio.replace(/^www\./, ''))}${corpo}${cauda}${sufixo}`;

  const checagem = validarRegexSegura(fonte);
  if (!checagem.ok) return { ok: false, motivo: `regex de URL reprovada: ${checagem.motivo}` };
  if (!urls.every((u) => checagem.regex.test(u))) {
    return { ok: false, motivo: 'regex de URL não casa todas as válidas do grupo' };
  }
  return { ok: true, valor: fonte };
}

/** Palavras (normalizadas) do cabeçalho. */
function palavrasDoCabecalho(cabecalho: string): string[] {
  return normalizar(cabecalho).split(/[^a-z0-9]+/).filter(Boolean);
}

/** Texto do cabeçalho na forma em que as regex de cabeçalho são testadas (palavras separadas por espaço). */
export function textoDoCabecalho(cabecalho: string): string {
  return palavrasDoCabecalho(cabecalho).join(' ');
}

/** Bigramas e trigramas que aparecem em pelo menos `suporte` dos cabeçalhos. Máximo de `maxNgramas`. */
function montarRegexCabecalho(cabecalhos: string[], limiares: LimiaresGeracao): Parcial<string | null> {
  const contagem = new Map<string, number>();
  for (const cabecalho of cabecalhos) {
    const palavras = palavrasDoCabecalho(cabecalho);
    const ngramas = new Set<string>();
    for (const n of [2, 3]) {
      for (let i = 0; i + n <= palavras.length; i++) ngramas.add(palavras.slice(i, i + n).join(' '));
    }
    Array.from(ngramas).forEach((g) => contagem.set(g, (contagem.get(g) ?? 0) + 1));
  }

  const total = cabecalhos.length;
  const escolhidos = Array.from(contagem.entries())
    .filter(([, c]) => c / total >= limiares.suporteCabecalho)
    .sort(([ga, ca], [gb, cb]) => cb - ca || gb.length - ga.length || ga.localeCompare(gb))
    .slice(0, limiares.maxNgramasCabecalho)
    .map(([g]) => g);

  if (escolhidos.length === 0) return { ok: true, valor: null };

  const fonte = escolhidos.map(escapar).join('|');
  const checagem = validarRegexSegura(fonte);
  if (!checagem.ok) return { ok: false, motivo: `regex de cabeçalho reprovada: ${checagem.motivo}` };
  return { ok: true, valor: fonte };
}

/** Palavras-chave (normalizadas) de um conjunto de amostras. */
function palavrasDe(amostras: AmostraPadrao[]): Set<string> {
  return new Set(amostras.flatMap((a) => a.palavrasChave.map(normalizar)));
}

function montarPalavras(validos: AmostraPadrao[], invalidos: AmostraPadrao[], limiares: LimiaresGeracao) {
  const obrigatorias = Array.from(palavrasDe(validos))
    .filter((p) => validos.every((a) => a.palavrasChave.map(normalizar).includes(p)))
    .sort();

  const presentesNoValido = palavrasDe(validos);
  const proibidas = Array.from(palavrasDe(invalidos))
    .filter((p) => !presentesNoValido.has(p))
    .filter((p) => invalidos.filter((a) => a.palavrasChave.map(normalizar).includes(p)).length >= limiares.minInvalidosProibida)
    .sort();

  return { obrigatorias, proibidas };
}

function gerarGrupo(
  orgao: string,
  dominio: string,
  tipoItem: TipoItem,
  amostras: AmostraPadrao[],
  limiares: LimiaresGeracao,
  origem: OrigemPadrao,
): { candidato: PadraoCandidato } | { motivo: string } {
  const validos = amostras.filter((a) => a.status === 'valido');
  const invalidos = amostras.filter((a) => a.status === 'invalido');
  if (validos.length < limiares.minValidos) return { motivo: 'amostras insuficientes' };

  const url = montarRegexUrl(dominio, validos.map((a) => a.url));
  if (!url.ok) return { motivo: url.motivo };

  // Cabeçalho e palavras só fazem sentido como consenso de pelo menos dois válidos.
  // Com um único válido (semente), o padrão fica só na URL, para casar outro edital do mesmo formato.
  const consenso = validos.length >= 2;

  const cabecalho = consenso
    ? montarRegexCabecalho(validos.map((a) => a.cabecalho), limiares)
    : { ok: true as const, valor: null };
  if (!cabecalho.ok) return { motivo: cabecalho.motivo };

  const { obrigatorias, proibidas } = consenso
    ? montarPalavras(validos, invalidos, limiares)
    : { obrigatorias: [], proibidas: [] };
  return {
    candidato: {
      orgao,
      dominio,
      tipoItem,
      origem,
      regexUrl: url.valor,
      regexCabecalho: cabecalho.valor,
      palavrasObrigatorias: obrigatorias,
      palavrasProibidas: proibidas,
    },
  };
}

/**
 * Agrupa por (órgão, domínio, tipo_item) e gera um padrão por grupo com válidos suficientes.
 * `origem` é 'gerado' (padrão normal) ou 'semente' (um válido, com minValidos 1).
 */
export function gerarPadroes(
  amostras: AmostraPadrao[],
  limiares: LimiaresGeracao = LIMIARES_PADRAO.gerar,
  origem: OrigemPadrao = 'gerado',
): ResultadoGeracao {
  const grupos = new Map<string, { orgao: string; dominio: string; tipoItem: TipoItem; itens: AmostraPadrao[] }>();
  for (const a of amostras) {
    const chave = `${a.orgao}\u0000${a.dominio}\u0000${a.tipoItem}`;
    const grupo = grupos.get(chave) ?? { orgao: a.orgao, dominio: a.dominio, tipoItem: a.tipoItem, itens: [] };
    grupo.itens.push(a);
    grupos.set(chave, grupo);
  }

  const candidatos: PadraoCandidato[] = [];
  const ignorados: GrupoIgnorado[] = [];
  for (const { orgao, dominio, tipoItem, itens } of Array.from(grupos.values())) {
    const resultado = gerarGrupo(orgao, dominio, tipoItem, itens, limiares, origem);
    if ('candidato' in resultado) {
      candidatos.push(resultado.candidato);
    } else {
      ignorados.push({
        orgao,
        dominio,
        tipoItem,
        validos: itens.filter((a) => a.status === 'valido').length,
        invalidos: itens.filter((a) => a.status === 'invalido').length,
        motivo: resultado.motivo,
      });
    }
  }
  return { candidatos, ignorados };
}
