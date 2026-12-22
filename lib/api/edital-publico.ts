import type { editais } from '../database/schema';

type EditalLinha = typeof editais.$inferSelect;

/** Aberto (prazo não vencido), não excluído e não rejeitado na validação manual. Mesmas regras do filtro SQL do repositório. */
export function editalPublicoVisivel(
  edital: Pick<EditalLinha, 'dataLimite' | 'validacaoEdital' | 'deletedAt'>,
  hoje = new Date().toLocaleDateString('sv-SE'),
): boolean {
  return !edital.deletedAt && edital.validacaoEdital !== 'invalido' && edital.dataLimite >= hoje;
}

function listaJson(texto: string | null): string[] {
  if (!texto) return [];
  try {
    const valor: unknown = JSON.parse(texto);
    return Array.isArray(valor) ? valor : [];
  } catch {
    return [];
  }
}

/** Lista branca dos campos expostos à API pública. Não inclui conteúdo, análise de IA, pdfPath nem status interno. */
export function paraEditalPublico(edital: EditalLinha) {
  return {
    id: edital.id,
    titulo: edital.titulo,
    orgao: edital.orgao,
    link: edital.link,
    pdfUrl: edital.pdfUrl,
    dataLimite: edital.dataLimite,
    dataPublicacao: edital.dataPublicacao,
    valor: edital.valor,
    valorMin: edital.valorMin,
    valorMax: edital.valorMax,
    modalidade: edital.modalidade,
    abrangencia: edital.abrangencia,
    areasTematicas: listaJson(edital.areasTematicas),
    tipoProponente: listaJson(edital.tipoProponente),
    atualizadoEm: edital.atualizadoEm,
  };
}
