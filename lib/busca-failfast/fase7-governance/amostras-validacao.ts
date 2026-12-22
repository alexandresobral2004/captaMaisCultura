/**
 * Amostras de treinamento vindas da validação manual (Válido/Inválido).
 * Cada validação acrescenta uma linha em data/treinamento/amostras-validacao.jsonl; o script
 * scripts/retreinar-scorer.ts junta essas linhas ao golden dataset e recalibra o modelo.
 */
import { appendFile, mkdir, readFile } from 'fs/promises';
import path from 'path';

export const ARQUIVO_AMOSTRAS = path.join(process.cwd(), 'data', 'treinamento', 'amostras-validacao.jsonl');
const MAX_TEXTO = 30_000;

export interface AmostraValidacao {
  id: string;
  esperadoEditalValido: boolean;
  titulo: string;
  url: string;
  orgao: string;
  texto: string;
  motivo: string | null;
  validadoEm: string;
}

/** Nunca lança: falha de gravação não pode desfazer a validação do usuário. */
export async function registrarAmostraValidacao(amostra: AmostraValidacao): Promise<void> {
  if (!amostra.texto.trim()) return; // sem texto não há o que treinar
  try {
    await mkdir(path.dirname(ARQUIVO_AMOSTRAS), { recursive: true });
    const linha = JSON.stringify({ ...amostra, texto: amostra.texto.slice(0, MAX_TEXTO) });
    await appendFile(ARQUIVO_AMOSTRAS, linha + '\n', 'utf8');
  } catch (erro) {
    console.warn('[amostras-validacao] não gravou amostra:', erro);
  }
}

/** Última validação de cada edital vence (o usuário pode ter corrigido). */
export async function carregarAmostrasValidacao(arquivo = ARQUIVO_AMOSTRAS): Promise<AmostraValidacao[]> {
  let bruto: string;
  try {
    bruto = await readFile(arquivo, 'utf8');
  } catch {
    return [];
  }
  const porId = new Map<string, AmostraValidacao>();
  for (const linha of bruto.split('\n')) {
    if (!linha.trim()) continue;
    try {
      const a = JSON.parse(linha) as AmostraValidacao;
      porId.set(a.id, a);
    } catch {
      /* linha truncada: ignora */
    }
  }
  return Array.from(porId.values());
}
