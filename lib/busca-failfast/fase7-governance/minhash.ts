/**
 * Fase 7 - Regra 14: Deduplicação Algorítmica via Shingling (k=5) + MinHash (128 hashes) + LSH (16 bandas).
 * Detecta editais espelhados / republicados em portais agregadores (Prosas, Capta, Diários, Portais)
 * mesmo com pequenas diferenças de formatação ou rodapé (Jaccard >= 0.85), evitando duplicatas
 * no banco e economizando 100% das chamadas subsequentes de IA.
 */

export const NUM_HASHES_MINHASH = 128;
export const NUM_BANDAS_LSH = 16;
export const LINHAS_POR_BANDA_LSH = 8; // 16 * 8 = 128
const PRIMO_MERSENNE_32 = 4294967291; // Maior primo < 2^32
const MAX_UINT32 = 0xffffffff;

interface CoeficientesHash {
  a: number[];
  b: number[];
}

function gerarCoeficientesDeterministicos(): CoeficientesHash {
  const a: number[] = [];
  const b: number[] = [];
  // SplitMix32 determinístico com semente fixa para que assinaturas salvas no banco sejam sempre comparáveis
  let seed = 0x9e3779b9;
  const nextUint32 = (): number => {
    seed = (seed + 0x9e3779b9) | 0;
    let z = seed;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    return (z ^ (z >>> 16)) >>> 0;
  };

  for (let i = 0; i < NUM_HASHES_MINHASH; i++) {
    // 'a' ímpar de 20 bits (1..1048575) garante que a*x + b <= 2^52 < Number.MAX_SAFE_INTEGER (sem overflow!)
    const ai = ((nextUint32() & 0xfffff) | 1) >>> 0;
    const bi = nextUint32() >>> 0;
    a.push(ai);
    b.push(bi);
  }
  return { a, b };
}

const COEFICIENTES = gerarCoeficientesDeterministicos();

function fnv1a32(str: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function extrairTokensNormalizados(texto: string): string[] {
  const limpo = texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return limpo.match(/[a-z0-9]{2,}/g) ?? [];
}

export function gerarShingles32(texto: string, k = 5): Uint32Array {
  const tokens = extrairTokensNormalizados(texto);
  if (tokens.length === 0) return new Uint32Array(0);
  if (tokens.length < k) {
    return new Uint32Array([fnv1a32(tokens.join(' '))]);
  }

  const set = new Set<number>();
  for (let i = 0; i <= tokens.length - k; i++) {
    const shingle = `${tokens[i]} ${tokens[i + 1]} ${tokens[i + 2]} ${tokens[i + 3] ?? ''} ${tokens[i + 4] ?? ''}`.trim();
    set.add(fnv1a32(shingle));
  }
  return Uint32Array.from(set);
}

export interface AssinaturaMinHashLsh {
  shingleK: number;
  assinatura: number[]; // 128 uint32
  bandasLsh: string[];  // 16 chaves "b0:hex".."b15:hex"
}

export function calcularAssinaturaMinHash(texto: string, k = 5): AssinaturaMinHashLsh {
  const shingles = gerarShingles32(texto, k);
  const minimos = new Uint32Array(NUM_HASHES_MINHASH);
  minimos.fill(MAX_UINT32);

  for (let s = 0; s < shingles.length; s++) {
    const x = shingles[s];
    for (let i = 0; i < NUM_HASHES_MINHASH; i++) {
      const h = ((COEFICIENTES.a[i] * x + COEFICIENTES.b[i]) % PRIMO_MERSENNE_32) >>> 0;
      if (h < minimos[i]) {
        minimos[i] = h;
      }
    }
  }

  const assinatura = Array.from(minimos);
  const bandasLsh: string[] = [];
  for (let banda = 0; banda < NUM_BANDAS_LSH; banda++) {
    const inicio = banda * LINHAS_POR_BANDA_LSH;
    const fatia = assinatura.slice(inicio, inicio + LINHAS_POR_BANDA_LSH).join(',');
    bandasLsh.push(`b${banda}:${fnv1a32(fatia).toString(16)}`);
  }

  return {
    shingleK: k,
    assinatura,
    bandasLsh,
  };
}

export function estimarSimilaridadeJaccard(
  assinaturaA: ReadonlyArray<number>,
  assinaturaB: ReadonlyArray<number>,
): number {
  const n = Math.min(assinaturaA.length, assinaturaB.length);
  if (n === 0) return 0;
  let iguais = 0;
  for (let i = 0; i < n; i++) {
    if (assinaturaA[i] === assinaturaB[i]) iguais += 1;
  }
  return iguais / n;
}

export interface RegistroAssinaturaExistente {
  editalId: string;
  assinatura: number[];
  bandasLsh: string[];
}

export interface ResultadoBuscaEspelho {
  duplicado: boolean;
  editalOriginalId?: string;
  similaridadeJaccard: number;
}

export function encontrarEspelhoLsh(
  alvo: AssinaturaMinHashLsh,
  existentes: ReadonlyArray<RegistroAssinaturaExistente>,
  limiarJaccard = 0.85,
): ResultadoBuscaEspelho {
  const bandasAlvo = new Set(alvo.bandasLsh);
  let melhorJaccard = 0;
  let melhorId: string | undefined;

  for (const reg of existentes) {
    // Pré-filtro LSH O(b): só compara os 128 hashes se colidir em ao menos 1 banda
    const colideBanda = reg.bandasLsh.some((b) => bandasAlvo.has(b));
    if (!colideBanda) continue;

    const jaccard = estimarSimilaridadeJaccard(alvo.assinatura, reg.assinatura);
    if (jaccard > melhorJaccard) {
      melhorJaccard = jaccard;
      melhorId = reg.editalId;
    }
  }

  if (melhorId !== undefined && melhorJaccard >= limiarJaccard) {
    return {
      duplicado: true,
      editalOriginalId: melhorId,
      similaridadeJaccard: melhorJaccard,
    };
  }

  return {
    duplicado: false,
    similaridadeJaccard: melhorJaccard,
  };
}
