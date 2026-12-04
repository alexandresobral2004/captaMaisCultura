/**
 * Mede um padrão contra amostras validadas e decide se pode sair de 'observar'. Função pura: sem I/O.
 */
import { normalizar } from '../tipo-item';
import { textoDoCabecalho } from './gerador';
import { validarRegexSegura } from './regex-segura';
import { LIMIARES_PADRAO, type AmostraPadrao, type LimiaresAplicacao, type MetricasPadrao } from './tipos';

/** Regras de um padrão, como estão no banco. Regex nula significa "sem essa regra". */
export interface RegrasAvaliadas {
  orgao: string;
  dominio: string;
  regexUrl: string | null;
  regexCabecalho: string | null;
  palavrasObrigatorias: string[];
  palavrasProibidas: string[];
}

type Teste = (amostra: AmostraPadrao) => boolean;

/** Regex que não compila nunca casa. Assim um padrão quebrado não é aplicável por engano. */
function testarRegex(fonte: string | null, alvo: (a: AmostraPadrao) => string): Teste {
  if (fonte === null) return () => true;
  const checagem = validarRegexSegura(fonte);
  if (!checagem.ok) return () => false;
  return (a) => checagem.regex.test(alvo(a));
}

function palavrasDaAmostra(a: AmostraPadrao): string[] {
  return a.palavrasChave.map(normalizar);
}

function casaComPadrao(padrao: RegrasAvaliadas): Teste {
  const testeUrl = testarRegex(padrao.regexUrl, (a) => a.url);
  const testeCabecalho = testarRegex(padrao.regexCabecalho, (a) => textoDoCabecalho(a.cabecalho));
  return (a) =>
    testeUrl(a) &&
    testeCabecalho(a) &&
    padrao.palavrasObrigatorias.every((p) => palavrasDaAmostra(a).includes(p)) &&
    !padrao.palavrasProibidas.some((p) => palavrasDaAmostra(a).includes(p));
}

/** Diz se um padrão casa uma amostra (URL, cabeçalho e palavras). Usado para o selo de reconhecimento. */
export function casaAmostra(padrao: RegrasAvaliadas, amostra: AmostraPadrao): boolean {
  return casaComPadrao(padrao)(amostra);
}

export function avaliarPadrao(padrao: RegrasAvaliadas, amostras: AmostraPadrao[]): MetricasPadrao {
  const doDominio = amostras.filter((a) => a.dominio === padrao.dominio && a.orgao === padrao.orgao);
  const casa = casaComPadrao(padrao);

  const validas = doDominio.filter((a) => a.status === 'valido');
  const invalidas = doDominio.filter((a) => a.status === 'invalido');
  const acertos = validas.filter(casa).length;
  const falsosPositivos = invalidas.filter(casa).length;
  const casamentos = acertos + falsosPositivos;

  return {
    amostras: doDominio.length,
    validas: validas.length,
    invalidas: invalidas.length,
    acertos,
    falsosPositivos,
    precisao: casamentos === 0 ? null : acertos / casamentos,
    recall: validas.length === 0 ? null : acertos / validas.length,
  };
}

/** Regra de aplicação: amostras suficientes, pelo menos 1 inválido, zero falso positivo e recall mínimo. */
export function podeAplicar(m: MetricasPadrao, limiares: LimiaresAplicacao = LIMIARES_PADRAO.aplicar): boolean {
  return (
    m.amostras >= limiares.minAmostras &&
    m.invalidas >= 1 &&
    m.falsosPositivos <= limiares.falsosPositivosMaximos &&
    m.recall !== null &&
    m.recall >= limiares.recallMinimo
  );
}
