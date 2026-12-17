/**
 * Fase 6 - Regra 11: Autômato Finito Multi-Padrão Aho-Corasick puro em TypeScript.
 * Realiza busca simultânea de centenas de termos (seções obrigatórias, vocabulário
 * de Cultura, Whitelist/Blacklist de TI e termos de veto) em uma única varredura O(n + m + z),
 * com normalização NFD sem acentos e checagem de fronteira de palavra.
 */

export interface PadraoAhoCorasick<TMeta = string> {
  termo: string;
  categoria: TMeta;
  fronteiraPalavra?: boolean;
}

export interface MatchAhoCorasick<TMeta = string> {
  termo: string;
  categoria: TMeta;
  inicio: number;
  fim: number;
}

interface NoTrie<TMeta> {
  filhos: Map<string, number>;
  falha: number;
  saidas: Array<{ termoNorm: string; termoOriginal: string; categoria: TMeta; fronteira: boolean }>;
}

function normalizarParaAutomato(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function ehCaracterePalavra(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 97 && code <= 122) || // a-z
    (code >= 48 && code <= 57)     // 0-9
  );
}

export class AutomatoAhoCorasick<TMeta = string> {
  private readonly nos: Array<NoTrie<TMeta>> = [
    { filhos: new Map(), falha: 0, saidas: [] },
  ];

  constructor(padroes: ReadonlyArray<PadraoAhoCorasick<TMeta>>) {
    for (const p of padroes) {
      const termoNorm = normalizarParaAutomato(p.termo).trim();
      if (!termoNorm) continue;

      let estado = 0;
      for (let i = 0; i < termoNorm.length; i++) {
        const ch = termoNorm[i];
        let prox = this.nos[estado].filhos.get(ch);
        if (prox === undefined) {
          prox = this.nos.length;
          this.nos.push({ filhos: new Map(), falha: 0, saidas: [] });
          this.nos[estado].filhos.set(ch, prox);
        }
        estado = prox;
      }
      this.nos[estado].saidas.push({
        termoNorm,
        termoOriginal: p.termo,
        categoria: p.categoria,
        fronteira: p.fronteiraPalavra !== false,
      });
    }

    this.construirLinksDeFalha();
  }

  private construirLinksDeFalha(): void {
    const fila: number[] = [];
    for (const prox of Array.from(this.nos[0].filhos.values())) {
      this.nos[prox].falha = 0;
      fila.push(prox);
    }

    let head = 0;
    while (head < fila.length) {
      const atual = fila[head++];
      for (const [ch, filho] of Array.from(this.nos[atual].filhos.entries())) {
        fila.push(filho);
        let f = this.nos[atual].falha;
        while (f !== 0 && !this.nos[f].filhos.has(ch)) {
          f = this.nos[f].falha;
        }
        const destinoFalha = this.nos[f].filhos.get(ch) ?? 0;
        this.nos[filho].falha = destinoFalha === filho ? 0 : destinoFalha;
        if (this.nos[this.nos[filho].falha].saidas.length > 0) {
          this.nos[filho].saidas = [
            ...this.nos[filho].saidas,
            ...this.nos[this.nos[filho].falha].saidas,
          ];
        }
      }
    }
  }

  buscar(texto: string): Array<MatchAhoCorasick<TMeta>> {
    const textoNorm = normalizarParaAutomato(texto);
    const resultados: Array<MatchAhoCorasick<TMeta>> = [];
    let estado = 0;

    for (let i = 0; i < textoNorm.length; i++) {
      const ch = textoNorm[i];
      while (estado !== 0 && !this.nos[estado].filhos.has(ch)) {
        estado = this.nos[estado].falha;
      }
      estado = this.nos[estado].filhos.get(ch) ?? 0;

      const saidas = this.nos[estado].saidas;
      if (saidas.length > 0) {
        for (const s of saidas) {
          const inicio = i - s.termoNorm.length + 1;
          const fim = i + 1;
          if (s.fronteira) {
            const antes = inicio > 0 ? textoNorm[inicio - 1] : undefined;
            const depois = fim < textoNorm.length ? textoNorm[fim] : undefined;
            if (ehCaracterePalavra(antes) || ehCaracterePalavra(depois)) {
              continue;
            }
          }
          resultados.push({
            termo: s.termoOriginal,
            categoria: s.categoria,
            inicio,
            fim,
          });
        }
      }
    }

    return resultados;
  }
}
