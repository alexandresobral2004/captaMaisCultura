/**
 * Registra o item baixado do edital aprovado pelo motor Fail-Fast (tabela itens_baixados), como o motor legado.
 * Sem item, a validação manual não gera semente de padrão (tipo 'indefinido'). Nunca lança.
 */
import { createHash } from 'crypto';
import { registrarItemBaixado } from '../../scraper/itens-baixados';
import { JANELA_CABECALHO } from '../../scraper/padroes/documento';
import type { DetalhesTipoItem } from '../../scraper/pipeline-logger';
import { classificarTipoItem } from '../../scraper/tipo-item';
import { buscarSinaisDeEdital } from '../../scraper/validacao-documento';
import type { DocumentoExtraido } from '../tipos';

export function montarItemFailFast(params: {
  editalId: string;
  orgao: string;
  titulo: string;
  link: string;
  fonteConteudo: 'pdf_s3' | 'pdf_link' | 'html_link';
  documento: DocumentoExtraido;
}): { detalhes: DetalhesTipoItem; cabecalho: string | null; palavrasChave: string[] } {
  const { documento: doc, fonteConteudo } = params;
  const texto = doc.textoLimpo;
  const classificacao = classificarTipoItem({
    fonte: fonteConteudo,
    assinaturaPdf: doc.formato === 'pdf',
    contentType: doc.contentType,
    titulo: params.titulo,
    texto,
  });
  const urlDocumento = doc.formato === 'pdf' ? doc.urlFinalDocumento : null;
  let dominio: string | null = null;
  try {
    dominio = new URL(urlDocumento ?? params.link).hostname;
  } catch {
    /* link inválido: sem domínio */
  }
  const origemHash: Buffer | string = doc.bufferPdf && doc.bufferPdf.length > 0 ? doc.bufferPdf : texto;
  return {
    detalhes: {
      editalId: params.editalId,
      portal: params.orgao,
      titulo: params.titulo,
      urlOrigem: params.link,
      urlDocumento,
      dominio,
      fonte: fonteConteudo,
      formato: classificacao.formato,
      formatoSuspeito: classificacao.formatoSuspeito,
      tipoItem: classificacao.tipoItem,
      tipoConfianca: classificacao.tipoConfianca,
      tipoMotivo: classificacao.tipoMotivo,
      tamanhoBytes: doc.tamanhoBytes,
      hashSha256: origemHash.length > 0 ? createHash('sha256').update(origemHash).digest('hex') : null,
    },
    cabecalho: texto.slice(0, JANELA_CABECALHO) || null,
    palavrasChave: Array.from(new Set(buscarSinaisDeEdital(texto).termos.map((t) => t.palavra))),
  };
}

export async function registrarItemFailFast(
  params: Parameters<typeof montarItemFailFast>[0],
  jobId: string | null = null,
): Promise<void> {
  try {
    const { detalhes, cabecalho, palavrasChave } = montarItemFailFast(params);
    await registrarItemBaixado(detalhes, jobId, { cabecalho, palavrasChave });
  } catch (erro) {
    console.warn('[failfast] não registrou o item baixado:', erro instanceof Error ? erro.name : 'desconhecido');
  }
}
