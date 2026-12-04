/** Órgão na forma usada como chave de padrão: minúsculas, sem acento, espaços simples. Função pura. */
export function normalizarOrgao(orgao: string): string {
  return orgao
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}
