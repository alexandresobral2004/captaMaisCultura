import type { DecisaoCurtoCircuito } from '../tipos';

/**
 * Fase 5 - Regra 9: Heurísticas Lexicais de Qualidade (estilo DeepMind Gopher / Google C4)
 * adaptadas para documentos normativos e editais em Português Brasileiro.
 */

const STOPWORDS_GOPHER_PT = new Set([
  'a', 'ao', 'aos', 'as', 'ate', 'com', 'como', 'da', 'das', 'de', 'do', 'dos',
  'e', 'em', 'entre', 'essa', 'esse', 'esta', 'este', 'foi', 'foram', 'mais',
  'mas', 'na', 'nas', 'nao', 'no', 'nos', 'o', 'os', 'ou', 'para', 'pela',
  'pelas', 'pelo', 'pelos', 'por', 'qual', 'quando', 'que', 'se', 'sem', 'ser',
  'sera', 'serao', 'seu', 'seus', 'sobre', 'sua', 'suas', 'sao', 'tambem',
  'tem', 'ter', 'um', 'uma',
]);

const LINHA_TABELA_RESULTADO =
  /^(?:\d{2,}\s*[-–|.;]\s*|\*{2,3}\.\d{3}\.\d{3}|\d{3}\.\d{3}\.\d{3}-\d{2}|\d+\s+[A-ZÀ-Ý\s]{6,}\s+\d{1,3}[,.]\d{1,2}\s*(?:aprovad|classificad|suplente|desclassificad|inabilitad)?)/i;

export interface MetricasGopherC4 {
  totalPalavras: number;
  stopwordRatio: number;
  symbolToWordRatio: number;
  lineDuplicationRatio: number;
  numericListRatio: number;
  shortLinesRatio: number;
}

export interface ResultadoGopherC4 {
  decisao: DecisaoCurtoCircuito;
  textoLimpoC4: string;
  metricas: MetricasGopherC4;
}

function normalizarToken(t: string): string {
  return t
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function aplicarFiltroGopherC4(texto: string): ResultadoGopherC4 {
  const linhasBrutas = texto
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0);

  // Deduplicação C4 de linhas repetidas (cabeçalhos/rodapés de PDF repetidos em cada página)
  const contagemLinhas = new Map<string, number>();
  for (const l of linhasBrutas) {
    const chave = l.toLowerCase();
    contagemLinhas.set(chave, (contagemLinhas.get(chave) ?? 0) + 1);
  }

  const linhasUnicas: string[] = [];
  const jaEmitidas = new Set<string>();
  let linhasDuplicadas = 0;
  let linhasTabelaResultado = 0;
  let linhasCurtas = 0;

  for (const l of linhasBrutas) {
    const chave = l.toLowerCase();
    if ((contagemLinhas.get(chave) ?? 0) > 1 && jaEmitidas.has(chave)) {
      linhasDuplicadas += 1;
      continue;
    }
    jaEmitidas.add(chave);
    linhasUnicas.push(l);

    if (LINHA_TABELA_RESULTADO.test(l)) {
      linhasTabelaResultado += 1;
    }
    const qtdPalavrasLinha = (l.match(/[A-Za-zÀ-ÖØ-öø-ÿ0-9]+/g) ?? []).length;
    if (qtdPalavrasLinha > 0 && qtdPalavrasLinha < 3) {
      linhasCurtas += 1;
    }
  }

  const textoLimpoC4 = linhasUnicas.join('\n');
  const palavras = textoLimpoC4.match(/[A-Za-zÀ-ÖØ-öø-ÿ0-9]+/g) ?? [];
  const totalPalavras = palavras.length;

  let stopwords = 0;
  for (const p of palavras) {
    if (STOPWORDS_GOPHER_PT.has(normalizarToken(p))) {
      stopwords += 1;
    }
  }

  // Símbolos suspeitos (exclui letras, dígitos, espaços e pontuação gramatical básica . , ; : ( ) - /)
  const simbolosEstranhos = (textoLimpoC4.match(/[^A-Za-zÀ-ÖØ-öø-ÿ0-9\s.,;:()\-/'"ºª°R$%]/g) ?? []).length;

  const stopwordRatio = totalPalavras > 0 ? stopwords / totalPalavras : 0;
  const symbolToWordRatio = totalPalavras > 0 ? simbolosEstranhos / totalPalavras : 1;
  const lineDuplicationRatio =
    linhasBrutas.length > 0 ? linhasDuplicadas / linhasBrutas.length : 0;
  const numericListRatio =
    linhasUnicas.length > 0 ? linhasTabelaResultado / linhasUnicas.length : 0;
  const shortLinesRatio =
    linhasUnicas.length > 0 ? linhasCurtas / linhasUnicas.length : 0;

  const metricas: MetricasGopherC4 = {
    totalPalavras,
    stopwordRatio,
    symbolToWordRatio,
    lineDuplicationRatio,
    numericListRatio,
    shortLinesRatio,
  };

  if (linhasBrutas.length >= 20 && lineDuplicationRatio > 0.65) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase5_filtering',
        regra: 'R9_GOPHER_DUPLICACAO_C4',
        motivo: `Proporção excessiva de linhas duplicadas/boilerplate (${(lineDuplicationRatio * 100).toFixed(0)}%)`,
      },
      textoLimpoC4,
      metricas,
    };
  }

  if (linhasUnicas.length >= 10 && numericListRatio >= 0.35) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase5_filtering',
        regra: 'R9_GOPHER_TABELA_RESULTADOS',
        motivo: `Documento estruturado como listagem/tabela de resultados (${(numericListRatio * 100).toFixed(0)}% das linhas)`,
      },
      textoLimpoC4,
      metricas,
    };
  }

  if (totalPalavras >= 80 && (stopwordRatio < 0.15 || stopwordRatio > 0.72)) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase5_filtering',
        regra: 'R9_GOPHER_STOPWORD_RATIO',
        motivo: `Proporção lexical de stopwords fora da faixa natural PT-BR (${(stopwordRatio * 100).toFixed(1)}%)`,
      },
      textoLimpoC4,
      metricas,
    };
  }

  if (totalPalavras >= 50 && symbolToWordRatio > 0.45) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase5_filtering',
        regra: 'R9_GOPHER_SIMBOLOS',
        motivo: `Razão símbolo/palavra anômala (${symbolToWordRatio.toFixed(2)}) — ruído tabular ou OCR corrompido`,
      },
      textoLimpoC4,
      metricas,
    };
  }

  if (linhasUnicas.length >= 25 && shortLinesRatio > 0.80 && stopwordRatio < 0.22) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase5_filtering',
        regra: 'R9_GOPHER_FRAGMENTADO',
        motivo: `Texto excessivamente fragmentado (${(shortLinesRatio * 100).toFixed(0)}% de linhas curtas)`,
      },
      textoLimpoC4,
      metricas,
    };
  }

  return {
    decisao: { aprovado: true, motivo: 'Aprovado nas heurísticas lexicais Gopher/C4' },
    textoLimpoC4,
    metricas,
  };
}
