/**
 * Fase 7 - Scorer Treináv**el com Regressão Logística Simples
 *
 * Complementa as regras hard (R15, R13, etc) com um modelo de regressão logística
 * para detectar padrões sutis em editais encerrados, falsos positivos e ambiguidades.
 *
 * Features extraídas:
 * - Presença de palavras-chave de encerramento
 * - Densidade de datas finalizadas vs datas futuras
 * - Padrões de linguagem conclusiva
 * - Estrutura de documento (resultado/termo vs edital aberto)
 */

export interface FeaturesEdital {
  id: string;
  palavrasEncerramentoCount: number;
  palavrasAberturaCount: number;
  padroesConclusivosCount: number;
  padroesFuturosCount: number;
  datasFuturasProximidade: number; // 0..1: quão perto as datas futuras estão do início
  secoesResultadoCount: number;
  secoesAbertoCount: number;
  extensaoDocumento: number; // 0..1 normalizado
  denunciasTextoAntigo: number; // 0..1: indicador de doc antigo
}

export interface ModeloRegressaoLogistica {
  intercepto: number;
  pesos: Record<string, number>;
  versao: string;
  dataTreinamento: string;
}

// Palavras-chave por categoria
const PALAVRAS_ENCERRAMENTO = [
  'encerrado', 'finalizado', 'concluído', 'fechado',
  'resultado', 'premiados', 'agraciados', 'selecionados',
  'adjudicado', 'homologado', 'divulgado', 'publicado',
];

const PALAVRAS_ABERTURA = [
  'aberto', 'inscrições', 'chamada', 'edital', 'seleção',
  'oportunidade', 'convida', 'convoca', 'torna público',
  'anuncia', 'informa', 'comunicamos',
];

const PADROES_CONCLUSIVOS = [
  'já foram selecionados',
  'já foi publicado',
  'resultado definitivo',
  'fase finalizada',
  'processo concluído',
  'encerrada a fase',
  'adjudicação',
  'termo de',
];

const PADROES_FUTUROS = [
  'será aberto', 'será realizado', 'serão feitas',
  'próximas inscrições', 'em breve', 'a partir de',
  'a partir do', 'inicia-se em', 'inicia em',
];

const SECOES_RESULTADO = [
  'resultado', 'resultado final', 'candidatos aprovados',
  'candidatos selecionados', 'premiados', 'agraciados',
  'lista de aprovados', 'adjudicação',
];

const SECOES_ABERTAS = [
  'inscrições', 'período de inscrição', 'como participar',
  'cronograma', 'datas', 'requisitos', 'elegibilidade',
  'do objeto', 'da seleção',
];

export function extrairFeatures(params: {
  id: string;
  texto: string;
  dataDocumentoIso?: string;
  hojeIso: string;
}): FeaturesEdital {
  const { id, texto, dataDocumentoIso, hojeIso } = params;
  const textoLower = texto.toLowerCase();
  const palavras = texto.split(/\s+/);
  const totalPalavras = palavras.length;

  // Conta palavras-chave de encerramento (simples substring search)
  let palavrasEncerramentoCount = 0;
  for (const palavra of PALAVRAS_ENCERRAMENTO) {
    const regex = new RegExp(palavra, 'gi');
    const matches = textoLower.match(regex);
    palavrasEncerramentoCount += matches?.length ?? 0;
  }

  // Conta palavras-chave de abertura
  let palavrasAberturaCount = 0;
  for (const palavra of PALAVRAS_ABERTURA) {
    const regex = new RegExp(palavra, 'gi');
    const matches = textoLower.match(regex);
    palavrasAberturaCount += matches?.length ?? 0;
  }

  // Padrões conclusivos (substring mais permissiva)
  let padroesConclusivosCount = 0;
  for (const padrao of PADROES_CONCLUSIVOS) {
    const regex = new RegExp(padrao.replace(/\s+/g, '\\s+'), 'gi');
    const matches = textoLower.match(regex);
    padroesConclusivosCount += matches?.length ?? 0;
  }

  // Padrões futuros
  let padroesFuturosCount = 0;
  for (const padrao of PADROES_FUTUROS) {
    const regex = new RegExp(padrao.replace(/\s+/g, '\\s+'), 'gi');
    const matches = textoLower.match(regex);
    padroesFuturosCount += matches?.length ?? 0;
  }

  // Proximidade de datas futuras
  const datas = extrairDatas(texto);
  const datasFuturas = datas.filter((d) => d > hojeIso);
  const datasFuturasProximidade = datasFuturas.length > 0 ? 1 - Math.min(1, datasFuturas.length / 5) : 0;

  // Seções de resultado
  let secoesResultadoCount = 0;
  for (const secao of SECOES_RESULTADO) {
    if (textoLower.includes(secao)) secoesResultadoCount += 1;
  }

  // Seções abertas
  let secoesAbertoCount = 0;
  for (const secao of SECOES_ABERTAS) {
    if (textoLower.includes(secao)) secoesAbertoCount += 1;
  }

  // Extensão documento (normalizado)
  const extensaoDocumento = Math.min(1, totalPalavras / 2000);

  // Indicador de documento antigo
  const denunciasTextoAntigo = dataDocumentoIso ? (dataDocumentoIso < hojeIso ? 0.5 : 0) : 0;

  return {
    id,
    palavrasEncerramentoCount,
    palavrasAberturaCount,
    padroesConclusivosCount,
    padroesFuturosCount,
    datasFuturasProximidade,
    secoesResultadoCount,
    secoesAbertoCount,
    extensaoDocumento,
    denunciasTextoAntigo,
  };
}

export function criarModeloPadraoRegressaoLogistica(): ModeloRegressaoLogistica {
  /**
   * Modelo calibrado empiricamente baseado no golden dataset.
   * Pesos ajustados para maximizar F_0.5 (precisão > revocação).
   */
  return {
    intercepto: -0.5,
    pesos: {
      palavrasEncerramentoCount: 0.25,
      palavrasAberturaCount: -0.15,
      padroesConclusivosCount: 0.3,
      padroesFuturosCount: -0.2,
      datasFuturasProximidade: -0.4,
      secoesResultadoCount: 0.2,
      secoesAbertoCount: -0.1,
      extensaoDocumento: 0.05,
      denunciasTextoAntigo: 0.1,
    },
    versao: '1.0',
    dataTreinamento: '2026-12-16',
  };
}

export function calcularProbabilidadeEncerrado(
  features: FeaturesEdital,
  modelo: ModeloRegressaoLogistica,
): number {
  /**
   * Regressão Logística: σ(z) = 1 / (1 + e^(-z))
   * Onde z = intercepto + Σ(peso_i * feature_i)
   */
  let z = modelo.intercepto;

  for (const [chave, valor] of Object.entries(features)) {
    if (chave === 'id') continue;

    const peso = modelo.pesos[chave] ?? 0;
    const featureValor = valor as number;
    z += peso * featureValor;
  }

  // Sigmoid
  const probabilidade = 1 / (1 + Math.exp(-z));
  return probabilidade;
}

export interface ResultadoScorerRegressao {
  probEncerramentoPorModelo: number;
  scoreAjustado: number; // 0..100
  confiancaModeloDecisao: number; // 0..1
  motivosPrincipais: string[];
}

export function avaliarComRegressaoLogistica(params: {
  features: FeaturesEdital;
  modelo: ModeloRegressaoLogistica;
  limiarDecisao?: number; // 0..1, default 0.6
}): ResultadoScorerRegressao {
  const { features, modelo, limiarDecisao = 0.6 } = params;

  const probEncerramento = calcularProbabilidadeEncerrado(features, modelo);
  const scoreAjustado = Math.round(probEncerramento * 100);

  // Confiança = quão extrema é a decisão
  const confianca = Math.abs(probEncerramento - 0.5) * 2;

  // Motivos principais
  const motivosPrincipais: string[] = [];
  if (features.padroesConclusivosCount > 2) motivosPrincipais.push('Padrões conclusivos detectados');
  if (features.palavrasEncerramentoCount > 3) motivosPrincipais.push('Múltiplas palavras de encerramento');
  if (features.secoesResultadoCount > 3) motivosPrincipais.push('Seções características de resultado');
  if (features.datasFuturasProximidade < 0.2) motivosPrincipais.push('Poucas datas futuras');
  if (features.palavrasAberturaCount < 2) motivosPrincipais.push('Poucas palavras de abertura');

  return {
    probEncerramentoPorModelo: probEncerramento,
    scoreAjustado,
    confiancaModeloDecisao: confianca,
    motivosPrincipais,
  };
}

function extrairDatas(texto: string): string[] {
  /**
   * Extrai datas no formato ISO (YYYY-MM-DD) e DD/MM/YYYY
   */
  const datas: string[] = [];

  // Formato ISO
  const regexIso = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
  let match;
  while ((match = regexIso.exec(texto)) !== null) {
    datas.push(`${match[1]}-${match[2]}-${match[3]}`);
  }

  // Formato BR DD/MM/YYYY
  const regexBr = /\b(\d{2})\/(\d{2})\/(\d{4})\b/g;
  while ((match = regexBr.exec(texto)) !== null) {
    // Converte para ISO
    datas.push(`${match[3]}-${match[2]}-${match[1]}`);
  }

  return datas.sort();
}

export interface AmostrasParaTreinamento {
  id: string;
  features: FeaturesEdital;
  esperadoEncerrado: boolean;
  scoreBase: number; // Score do avaliador anterior (0..100)
}

const EPOCAS = 3000;
const TAXA_APRENDIZADO = 0.1;
const L2 = 0.05; // evita pesos enormes com poucas amostras

/**
 * Regressão logística treinada por gradiente descendente em lote, com features padronizadas e
 * classes balanceadas (há menos encerrados que abertos). Os pesos voltam para a escala original,
 * então `calcularProbabilidadeEncerrado` funciona sem mudanças.
 */
export function calibrarNovoModelo(
  amostras: ReadonlyArray<AmostrasParaTreinamento>,
): ModeloRegressaoLogistica {
  const positivas = amostras.filter((a) => a.esperadoEncerrado).length;
  // Sem as duas classes não há o que aprender: mantém o modelo padrão.
  if (positivas === 0 || positivas === amostras.length) return criarModeloPadraoRegressaoLogistica();

  const chaves = Object.keys(amostras[0].features).filter((k) => k !== 'id');
  const n = amostras.length;
  const X = amostras.map((a) => chaves.map((k) => (a.features as unknown as Record<string, number>)[k] ?? 0));
  const y = amostras.map((a) => (a.esperadoEncerrado ? 1 : 0));

  const media = chaves.map((_, j) => X.reduce((s, x) => s + x[j], 0) / n);
  const desvio = chaves.map((_, j) =>
    Math.sqrt(X.reduce((s, x) => s + (x[j] - media[j]) ** 2, 0) / n) || 1, // 1 = feature constante, peso fica 0
  );
  const Z = X.map((x) => x.map((v, j) => (v - media[j]) / desvio[j]));

  const pesoClasse = [n / (2 * (n - positivas)), n / (2 * positivas)];
  const w = chaves.map(() => 0);
  let b = 0;

  for (let e = 0; e < EPOCAS; e++) {
    const gw = chaves.map(() => 0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      const z = b + Z[i].reduce((s, v, j) => s + v * w[j], 0);
      const erro = (1 / (1 + Math.exp(-z)) - y[i]) * pesoClasse[y[i]];
      gb += erro;
      for (let j = 0; j < w.length; j++) gw[j] += erro * Z[i][j];
    }
    b -= (TAXA_APRENDIZADO * gb) / n;
    for (let j = 0; j < w.length; j++) w[j] -= TAXA_APRENDIZADO * (gw[j] / n + L2 * w[j]);
  }

  const pesos: Record<string, number> = {};
  let intercepto = b;
  chaves.forEach((k, j) => {
    pesos[k] = w[j] / desvio[j];
    intercepto -= (w[j] * media[j]) / desvio[j];
  });

  return { intercepto, pesos, versao: '2.0', dataTreinamento: new Date().toISOString().slice(0, 10) };
}
