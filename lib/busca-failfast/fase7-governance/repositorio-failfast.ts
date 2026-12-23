import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../database/db';
import {
  editais as editaisTable,
  editaisAssinaturas,
  frontierHttpCache,
  linksBloqueados,
} from '../../database/schema';
import { saveEdital, type Edital } from '../../db/editais-store';
import { editalJaProcessado } from '../../scraper/controle-busca';
import { registrarItemFailFast } from './item-baixado';
import { registrarDecisao, type EtapaFunil } from '../../scraper/funil';
import { SCORE_ALTO, SCORE_MEDIO } from '../../triagem/limiares';
import { obterArmazenamento } from '../../storage/armazenamento';
import {
  gerarIdEditalDeterministico,
  hashUrlCanonica,
  normalizarUrlCanonica,
} from '../fase2-frontier/normalizador-url';
import type { EntradaCacheHttp, RepositorioCacheHttp } from '../fase3-transport/transporte-guard';
import type { ResultadoAvaliacaoProfunda } from '../fase6-evaluation/zone-scoring';
import type { CandidatoDescoberto, DocumentoExtraido } from '../tipos';
import type { AssinaturaMinHashLsh, RegistroAssinaturaExistente } from './minhash';

/**
 * Repositório de Persistência e Governança do Motor Fail-Fast.
 * - Implementa cache HTTP condicional (`frontier_http_cache`)
 * - Consulta em lote bloqueios e editais existentes (elimina N+1)
 * - Lê e grava assinaturas MinHash/LSH (`editais_assinaturas`)
 * - Salva PDFs via `obterArmazenamento()` e editais via `saveEdital()`
 */

function fatiarEmLotes<T>(itens: ReadonlyArray<T>, tamanho = 150): T[][] {
  const lotes: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) {
    lotes.push(itens.slice(i, i + tamanho));
  }
  return lotes;
}

function slugifyOrgao(input: string): string {
  return (
    input
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .toLowerCase()
      .slice(0, 40) || 'orgao'
  );
}

export class RepositorioCacheHttpBanco implements RepositorioCacheHttp {
  async obter(urlCanonica: string): Promise<EntradaCacheHttp | null> {
    const hash = hashUrlCanonica(urlCanonica);
    const [row] = await db
      .select()
      .from(frontierHttpCache)
      .where(eq(frontierHttpCache.urlHash, hash))
      .limit(1);
    if (!row) return null;
    return {
      etag: row.etag,
      lastModified: row.lastModified,
      contentLength: row.contentLength,
    };
  }

  async salvar(
    urlCanonica: string,
    dados: {
      etag?: string | null;
      lastModified?: string | null;
      contentType?: string | null;
      contentLength?: number | null;
      ultimoStatus: number;
    },
  ): Promise<void> {
    const urlHash = hashUrlCanonica(urlCanonica);
    const agora = new Date().toISOString();
    await db
      .insert(frontierHttpCache)
      .values({
        urlHash,
        urlCanonica,
        etag: dados.etag ?? null,
        lastModified: dados.lastModified ?? null,
        contentType: dados.contentType ?? null,
        contentLength: dados.contentLength ?? null,
        ultimoStatus: dados.ultimoStatus,
        atualizadoEm: agora,
      })
      .onConflictDoUpdate({
        target: frontierHttpCache.urlHash,
        set: {
          etag: dados.etag ?? null,
          lastModified: dados.lastModified ?? null,
          contentType: dados.contentType ?? null,
          contentLength: dados.contentLength ?? null,
          ultimoStatus: dados.ultimoStatus,
          atualizadoEm: agora,
        },
      });
  }
}

export async function consultarBloqueiosEExistentesEmLote(
  urlsCanonicas: string[],
  idsSugeridos: string[],
): Promise<{
  urlsBloqueadasOuExcluidas: Set<string>;
  urlsJaProcessadas: Set<string>;
  idsJaProcessados: Set<string>;
}> {
  const urlsBloqueadasOuExcluidas = new Set<string>();
  const urlsJaProcessadas = new Set<string>();
  const idsJaProcessados = new Set<string>();

  // A chave gravada no bloqueio (normalizarUrlBloqueio) guarda mais parâmetros que a canônica do
  // motor; comparar só a chave crua deixava o link inválido passar. Registramos as duas formas.
  // shortcut: lê todos os bloqueios ativos por chamada, trocar por consulta em lote se a tabela passar de ~10 mil.
  const bloqueados = await db
    .select({ chave: linksBloqueados.chave })
    .from(linksBloqueados)
    .where(eq(linksBloqueados.ativo, true));
  for (const b of bloqueados) {
    urlsBloqueadasOuExcluidas.add(b.chave);
    const canonica = normalizarUrlCanonica(b.chave);
    if (canonica) urlsBloqueadasOuExcluidas.add(canonica);
  }

  for (const lote of fatiarEmLotes(urlsCanonicas)) {
    if (lote.length === 0) continue;
    const edsPorLink = await db
      .select({
        id: editaisTable.id,
        link: editaisTable.link,
        bloqueado: editaisTable.bloqueado,
        deletedAt: editaisTable.deletedAt,
        pdfPath: editaisTable.pdfPath,
        statusAnalise: editaisTable.statusAnalise,
      })
      .from(editaisTable)
      .where(inArray(editaisTable.link, lote));

    for (const e of edsPorLink) {
      const can = normalizarUrlCanonica(e.link) ?? e.link;
      if (e.bloqueado) {
        urlsBloqueadasOuExcluidas.add(can);
      } else if (!e.deletedAt && editalJaProcessado({ pdfSalvoEm: e.pdfPath, statusAnalise: e.statusAnalise })) {
        urlsJaProcessadas.add(can);
        idsJaProcessados.add(e.id);
      }
    }
  }

  for (const loteIds of fatiarEmLotes(idsSugeridos)) {
    if (loteIds.length === 0) continue;
    const edsPorId = await db
      .select({
        id: editaisTable.id,
        link: editaisTable.link,
        bloqueado: editaisTable.bloqueado,
        deletedAt: editaisTable.deletedAt,
        pdfPath: editaisTable.pdfPath,
        statusAnalise: editaisTable.statusAnalise,
      })
      .from(editaisTable)
      .where(inArray(editaisTable.id, loteIds));

    for (const e of edsPorId) {
      const can = normalizarUrlCanonica(e.link) ?? e.link;
      if (e.bloqueado) {
        urlsBloqueadasOuExcluidas.add(can);
      } else if (!e.deletedAt && editalJaProcessado({ pdfSalvoEm: e.pdfPath, statusAnalise: e.statusAnalise })) {
        idsJaProcessados.add(e.id);
        urlsJaProcessadas.add(can);
      }
    }
  }

  return { urlsBloqueadasOuExcluidas, urlsJaProcessadas, idsJaProcessados };
}

export async function carregarAssinaturasMinHashExistentes(): Promise<RegistroAssinaturaExistente[]> {
  try {
    const linhas = await db.select().from(editaisAssinaturas);
    const registros: RegistroAssinaturaExistente[] = [];
    for (const l of linhas) {
      try {
        const assinatura = JSON.parse(l.assinaturaMinhash) as number[];
        const bandasLsh = JSON.parse(l.bandasLsh) as string[];
        if (Array.isArray(assinatura) && Array.isArray(bandasLsh)) {
          registros.push({ editalId: l.editalId, assinatura, bandasLsh });
        }
      } catch {
        continue;
      }
    }
    return registros;
  } catch {
    return [];
  }
}

export async function salvarAssinaturaMinHashBanco(
  editalId: string,
  dados: AssinaturaMinHashLsh,
): Promise<void> {
  const agora = new Date().toISOString();
  const assinaturaMinhash = JSON.stringify(dados.assinatura);
  const bandasLsh = JSON.stringify(dados.bandasLsh);
  await db
    .insert(editaisAssinaturas)
    .values({
      editalId,
      shingleK: dados.shingleK,
      assinaturaMinhash,
      bandasLsh,
      criadoEm: agora,
    })
    .onConflictDoUpdate({
      target: editaisAssinaturas.editalId,
      set: {
        shingleK: dados.shingleK,
        assinaturaMinhash,
        bandasLsh,
      },
    });
}

export async function persistirEditalFailFast(params: {
  candidato: CandidatoDescoberto;
  documento: DocumentoExtraido;
  avaliacao: ResultadoAvaliacaoProfunda;
  assinaturaMinHash?: AssinaturaMinHashLsh;
}): Promise<Edital> {
  const { candidato, documento, avaliacao, assinaturaMinHash } = params;
  const idEdital =
    candidato.idSugerido ?? gerarIdEditalDeterministico(candidato.portalId, candidato.urlCanonica);

  let pdfPathSalvo = '';
  if (documento.formato === 'pdf' && documento.bufferPdf && documento.bufferPdf.length > 0) {
    const prefixo = new Date().toISOString().slice(0, 10);
    const sufixoHash = hashUrlCanonica(documento.urlFinalDocumento).slice(0, 8);
    const chave = `downloads/${prefixo}-${slugifyOrgao(candidato.orgao)}-${avaliacao.scoreTotal}-${sufixoHash}.pdf`;
    await obterArmazenamento().salvar(chave, documento.bufferPdf);
    pdfPathSalvo = chave;
  }

  const nivelPontuacao: 'alto' | 'medio' | 'baixo' =
    avaliacao.scoreTotal >= SCORE_ALTO
      ? 'alto'
      : avaliacao.scoreTotal >= SCORE_MEDIO
        ? 'medio'
        : 'baixo';

  const statusAnalise =
    avaliacao.statusSugerido === 'duvida' ? 'duvida' : 'pendente';

  const titulo =
    (candidato.tituloInferido && candidato.tituloInferido.length >= 6
      ? candidato.tituloInferido
      : documento.forensePdf?.title) || `Edital ${candidato.orgao}`;

  const dataLimite =
    avaliacao.dataLimiteIso ??
    candidato.dataLimiteExplicita ??
    'A confirmar no edital';

  const edital: Edital = {
    id: idEdital,
    titulo,
    orgao: candidato.orgao || candidato.portalNome,
    valor: candidato.valorTexto ?? 'A confirmar no edital',
    valorMax: candidato.valorMax,
    dataLimite,
    status: 'Aberto',
    statusAnalise,
    erroAnalise: documento.forensePdf?.ocrIndisponivel
      ? '[OCR] PDF escaneado sem camada de texto; aguardando OCR ou revisão manual'
      : undefined,
    abrangencia: avaliacao.abrangencia,
    categoriaArea: avaliacao.eixoDetectado,
    descricao:
      candidato.descricaoOriginal ||
      candidato.trechoContexto ||
      documento.textoLimpo.slice(0, 800),
    link: candidato.urlCanonica,
    pdfUrl: documento.formato === 'pdf' ? documento.urlFinalDocumento : candidato.pdfUrlDireta,
    pdfSalvoEm: pdfPathSalvo || undefined,
    conteudoCompleto: documento.textoLimpo,
    fonteConteudo:
      documento.formato === 'pdf'
        ? candidato.fonteTipo === 'prosas_api'
          ? 'pdf_s3'
          : 'pdf_link'
        : 'html_link',
    arquivosAnexos: candidato.arquivosAnexos,
    scoreRelevancia: avaliacao.scoreTotal,
    scorePontuacao: avaliacao.scoreTotal,
    nivelPontuacao,
    motivosPontuacao: avaliacao.motivos,
    modoAnaliseIA: avaliacao.statusSugerido === 'duvida' ? 'simplificado' : 'completo',
    foraDoEscopo: false,
    criadoEm: new Date().toISOString(),
  };

  const salvo = await saveEdital(edital);

  if (assinaturaMinHash && !salvo.deletedAt) {
    await salvarAssinaturaMinHashBanco(salvo.id, assinaturaMinHash).catch(() => {});
  }

  if (!salvo.deletedAt) {
    await registrarItemFailFast({
      editalId: salvo.id,
      orgao: salvo.orgao,
      titulo: salvo.titulo,
      link: salvo.link,
      fonteConteudo: edital.fonteConteudo as 'pdf_s3' | 'pdf_link' | 'html_link',
      documento,
    });
  }

  registrarDecisao({
    portal: candidato.portalNome,
    editalId: salvo.id,
    titulo: salvo.titulo,
    etapa: 'pontuacao',
    resultado: statusAnalise === 'duvida' ? 'duvida' : 'passou',
    motivo: `[Fail-Fast] Score ${avaliacao.scoreTotal} (${avaliacao.secoesEncontradas.join(', ') || 'OCR'})`,
    probabilidade: avaliacao.scoreTotal / 100,
  });

  return salvo;
}

export function registrarCorteFunilBanco(
  candidato: CandidatoDescoberto,
  decisao: import('../tipos').DecisaoCurtoCircuito,
): void {
  const ehDuplicado =
    decisao.regra?.includes('DUPLICAD') || decisao.regra?.includes('EXISTENTE');
  const etapaFunil: EtapaFunil = ehDuplicado
    ? 'duplicado'
    : decisao.regra === 'R13_VETO_TERRITORIAL'
      ? 'fora_escopo'
      : decisao.faseCorte === 'fase2_frontier' || decisao.faseCorte === 'fase3_transport'
        ? 'triagem'
        : decisao.faseCorte === 'fase4_parsing' || decisao.faseCorte === 'fase5_filtering'
          ? 'documento'
          : 'pontuacao';

  registrarDecisao({
    portal: candidato.portalNome,
    editalId: candidato.idSugerido ?? candidato.urlCanonica.slice(0, 48),
    titulo: candidato.tituloInferido ?? candidato.urlCanonica,
    etapa: etapaFunil,
    resultado: ehDuplicado ? 'duplicado' : 'descartado',
    motivo: `[${decisao.regra ?? 'FAILFAST'}] ${decisao.motivo}`,
  });
}
