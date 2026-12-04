/**
 * Decisão de padrão sobre o cabeçalho de um documento baixado. Função pura: sem I/O.
 * Só padrão que decide (ver padraoDecide) entra aqui. Semente nunca confirma nem descarta.
 */
import { validarRegexSegura } from './regex-segura';
import type { PadraoAtivo } from './casar';
import type { ModoPadrao } from './tipos';

/** Quantos caracteres do início do texto formam o cabeçalho. */
export const JANELA_CABECALHO = 2000;

/** Padrão só dispensa o Jev depois de acertar mais que isto (decisão do usuário: opção conservadora). */
export const ACERTOS_PARA_PULAR_JEV = 20;

export interface DecisaoDePadrao {
  /** Padrão que confirma o documento e pode dispensar o Jev. */
  confirma: PadraoAtivo | null;
  /** Palavra proibida achada no cabeçalho de um padrão que decide: o documento é descartado. */
  proibida: { padrao: PadraoAtivo; palavra: string } | null;
}

function normalizar(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * Avalia o cabeçalho contra os padrões que decidem.
 * Conflito: se um padrão confirma e outro proíbe uma palavra, nenhum vale (volta ao fluxo normal, com o Jev).
 */
export function avaliarCabecalho(
  padroes: PadraoAtivo[],
  cabecalho: string,
  modo: ModoPadrao = 'aplicar',
): DecisaoDePadrao {
  const janela = cabecalho.slice(0, JANELA_CABECALHO);
  const cabNormalizado = normalizar(janela);
  // Em observar só os padrões do próprio modo entram: a decisão real (aplicar) nunca usa esses.
  const decisores = padroes.filter((p) => p.origem !== 'semente' && p.modo === modo);

  const palavraProibidaDe = (p: PadraoAtivo): string | undefined =>
    p.regras.palavrasProibidas.find((w) => cabNormalizado.includes(normalizar(w)));

  let proibida: DecisaoDePadrao['proibida'] = null;
  for (const padrao of decisores) {
    const palavra = palavraProibidaDe(padrao);
    if (palavra) { proibida = { padrao, palavra }; break; }
  }

  // A regex de cabeçalho é testada no texto original, como a de URL é testada na URL original.
  // Um padrão que proíbe o próprio cabeçalho não confirma; o conflito é entre padrões diferentes.
  const confirma = decisores.find((p) => {
    if (palavraProibidaDe(p)) return false;
    if (p.acertos <= ACERTOS_PARA_PULAR_JEV) return false;
    const regex = p.regras.regexCabecalho;
    if (regex === null) return false;
    const checagem = validarRegexSegura(regex);
    return checagem.ok && checagem.regex.test(janela);
  }) ?? null;

  if (confirma && proibida) return { confirma: null, proibida: null };
  return { confirma, proibida };
}
