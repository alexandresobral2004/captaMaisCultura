/**
 * Valida regex geradas antes de virarem regra. Checagem manual de ReDoS: recusa quantificador
 * não limitado dentro de grupo quantificado (ex.: (a+)+), retrovisor e fonte longa demais.
 * Função pura e sem lançar erro.
 */

export const TAMANHO_MAXIMO_REGEX = 500;

export type ResultadoRegex =
  | { ok: true; regex: RegExp }
  | { ok: false; motivo: string };

const QUANTIFICADOR_NAO_LIMITADO = /^(?:[+*]|\{\d+,\})/;

/** Tokens que tratamos aqui: quantificador não limitado ou classe de caracteres. */
function temQuantificadorNaoLimitadoAninhado(fonte: string): boolean {
  // Cada grupo aberto guarda se já contém quantificador não limitado em algum nível.
  const pilha: { contem: boolean }[] = [];
  let i = 0;

  while (i < fonte.length) {
    const c = fonte[i];

    if (c === '\\') {
      i += 2;
      continue;
    }

    if (c === '[') {
      // Dentro de classe, + e * são literais. Pula até o ']' sem escape.
      i++;
      while (i < fonte.length && fonte[i] !== ']') i += fonte[i] === '\\' ? 2 : 1;
      i++;
      continue;
    }

    if (c === '(') {
      pilha.push({ contem: false });
      i++;
      continue;
    }

    if (c === ')') {
      const grupo = pilha.pop();
      const resto = fonte.slice(i + 1);
      const quantificado = QUANTIFICADOR_NAO_LIMITADO.test(resto);
      if (grupo && quantificado && grupo.contem) return true;
      const pai = pilha[pilha.length - 1];
      if (pai && (grupo?.contem || quantificado)) pai.contem = true;
      i++;
      continue;
    }

    const limite = fonte.slice(i).match(QUANTIFICADOR_NAO_LIMITADO);
    if (limite) {
      const topo = pilha[pilha.length - 1];
      if (topo) topo.contem = true;
      i += limite[0].length;
      continue;
    }

    i++;
  }

  return false;
}

export function validarRegexSegura(fonte: string): ResultadoRegex {
  if (fonte.length > TAMANHO_MAXIMO_REGEX) {
    return { ok: false, motivo: `regex com mais de ${TAMANHO_MAXIMO_REGEX} caracteres` };
  }

  let regex: RegExp;
  try {
    regex = new RegExp(fonte);
  } catch (erro) {
    const detalhe = erro instanceof Error ? erro.message : 'erro desconhecido';
    return { ok: false, motivo: `regex não compila: ${detalhe}` };
  }

  // Retrovisor é barra ímpar seguida de 1-9 ou k<: "\\1" (barra escapada) é só texto.
  if (/(?<!\\)(?:\\\\)*\\(?:[1-9]|k<)/.test(fonte)) {
    return { ok: false, motivo: 'retrovisor (\\1 ou \\k<nome>) não é permitido' };
  }

  if (temQuantificadorNaoLimitadoAninhado(fonte)) {
    return { ok: false, motivo: 'quantificador aninhado (risco de ReDoS)' };
  }

  return { ok: true, regex };
}
