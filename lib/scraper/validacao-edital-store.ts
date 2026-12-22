/**
 * Execução da validação manual de edital. Lê o contexto do banco, chama o planejamento puro
 * (validacao-edital.ts) e grava as ações. A rota só converte HTTP em chamada daqui.
 */
import { eq } from 'drizzle-orm';
import { db } from '../database/db';
import { editais, funilDecisoes, itensBaixados, padroesEdital } from '../database/schema';
import { lerPalavrasChave } from './itens-baixados';
import { gerarPadroes } from './padroes/gerador';
import { normalizarOrgao } from './padroes/orgao';
import { ehTipoItem, lerAmostrasValidadas, listarPadroes, paraRegras, salvarCandidato } from './padroes/repositorio';
import { LIMIARES_PADRAO, type AmostraPadrao } from './padroes/tipos';
import { registrarAmostraValidacao } from '../busca-failfast/fase7-governance/amostras-validacao';
import { bloquearLinks, desbloquearLinks } from './links-bloqueados';
import {
  planejarValidacao,
  type DecisaoFunilEdital,
  type ItemDaValidacao,
  type PlanoValidacao,
} from './validacao-edital';

type LinhaItem = typeof itensBaixados.$inferSelect;

function dominioDoLink(link: string | null): string {
  try {
    return link ? new URL(link).hostname.replace(/^www\./, '') : '';
  } catch {
    return '';
  }
}

/** Itens do edital como entrada do planejamento. Edital sem item usa só o link, com tipo 'indefinido'. */
function itensDaValidacao(itens: LinhaItem[], link: string | null): ItemDaValidacao[] {
  const dominioLink = dominioDoLink(link);
  if (itens.length === 0) {
    return [{ urlDocumento: link, dominio: dominioLink, tipoItem: 'indefinido', cabecalho: '', palavrasChave: [] }];
  }
  return itens.map((item) => ({
    urlDocumento: item.urlDocumento,
    dominio: item.dominio ?? dominioLink,
    tipoItem: ehTipoItem(item.tipoItem) ? item.tipoItem : 'indefinido',
    cabecalho: item.cabecalho ?? '',
    palavrasChave: lerPalavrasChave(item.palavrasChave),
  }));
}

/** Une os planos de cada item do edital num plano só, sem repetir ações iguais. */
function unirPlanos(planos: PlanoValidacao[]): PlanoValidacao {
  const base = planos[0];
  const bloqueios = planos.flatMap((p) => p.bloqueios);
  const desbloquear = Array.from(new Set(planos.flatMap((p) => p.desbloquear)));
  const correcoes = Array.from(new Map(
    planos.flatMap((p) => p.correcoes).map((c) => [`${c.padraoId}\u0000${c.palavra}`, c]),
  ).values());
  return {
    ...base,
    bloqueios: Array.from(new Map(bloqueios.map((b) => [b.chave, b])).values()),
    desbloquear,
    correcoes,
  };
}

export interface ResultadoValidacaoEdital {
  plano: PlanoValidacao;
}

/**
 * Aplica Válido ou Inválido ao edital. Devolve null se o edital não existe.
 * Ordem: bloqueio primeiro (se falhar no meio, o link fica do lado seguro), depois edital e itens na
 * mesma transação, e por fim a semente. Repetir a chamada converge para o mesmo estado.
 */
export async function executarValidacaoEdital(
  editalId: string,
  status: 'valido' | 'invalido',
  motivo: string | null,
  usuarioId: string,
): Promise<ResultadoValidacaoEdital | null> {
  const [edital] = await db.select().from(editais).where(eq(editais.id, editalId)).limit(1);
  if (!edital) return null;

  const itens: LinhaItem[] = await db.select().from(itensBaixados).where(eq(itensBaixados.editalId, editalId));
  const funil: DecisaoFunilEdital[] = await db
    .select({ etapa: funilDecisoes.etapa, resultado: funilDecisoes.resultado, probabilidade: funilDecisoes.probabilidade })
    .from(funilDecisoes)
    .where(eq(funilDecisoes.editalId, editalId));

  const orgao = normalizarOrgao(edital.orgao);
  const linhasPadrao = await listarPadroes();
  const todasAmostras = (await lerAmostrasValidadas()).amostras;
  const itensPlanejados = itensDaValidacao(itens, edital.link);

  const planos = itensPlanejados.map((item) => {
    const doGrupo = (p: { orgao: string; dominio: string; tipoItem: string }) =>
      p.orgao === orgao && p.dominio === item.dominio && p.tipoItem === item.tipoItem;
    return planejarValidacao({
      status,
      motivo,
      edital: { id: edital.id, titulo: edital.titulo, link: edital.link, fonteConteudo: edital.fonteConteudo, orgao },
      item,
      funil,
      padroes: linhasPadrao.filter(doGrupo).map((linha) => {
        const regras = paraRegras(linha);
        return { id: linha.id, modo: linha.modo, regras, palavrasProibidas: regras.palavrasProibidas };
      }),
      validos: todasAmostras.filter((a) => a.status === 'valido' && doGrupo(a)),
    });
  });
  const plano = unirPlanos(planos);

  const agora = new Date().toISOString();
  if (status === 'invalido') {
    await bloquearLinks(plano.bloqueios, usuarioId, agora);
  } else {
    await desbloquearLinks(plano.desbloquear, agora);
  }

  await db.transaction(async (tx: typeof db) => {
    await tx
      .update(editais)
      .set({
        validacaoEdital: status,
        validacaoEditalPor: usuarioId,
        validacaoEditalEm: agora,
        validacaoEditalMotivo: status === 'invalido' ? motivo : null,
        atualizadoEm: agora,
      })
      .where(eq(editais.id, editalId));
    await tx
      .update(itensBaixados)
      .set({ statusValidacao: status, validadoPor: usuarioId, validadoEm: agora, motivoValidacao: motivo, atualizadoEm: agora })
      .where(eq(itensBaixados.editalId, editalId));
  });

  // Alimenta o treinamento do motor Fail-Fast: toda validação manual vira amostra rotulada.
  await registrarAmostraValidacao({
    id: edital.id,
    esperadoEditalValido: status === 'valido',
    titulo: edital.titulo ?? '',
    url: edital.link,
    orgao: edital.orgao ?? '',
    texto: edital.conteudoCompleto ?? edital.descricao ?? '',
    motivo,
    validadoEm: agora,
  });

  for (const { padraoId, palavra } of plano.correcoes) {
    const linha = linhasPadrao.find((p) => p.id === padraoId);
    if (!linha) continue;
    const atuais = lerPalavrasChave(linha.palavrasProibidas);
    if (atuais.includes(palavra)) continue;
    await db
      .update(padroesEdital)
      .set({ palavrasProibidas: JSON.stringify([...atuais, palavra]), atualizadoEm: agora })
      .where(eq(padroesEdital.id, padraoId));
  }

  // Sem órgão ou com item 'indefinido' não há grupo (órgão, domínio, tipo) confiável para a semente.
  if (plano.recalcularSemente && orgao) {
    // Semente só com os válidos deste edital: um padrão por (órgão, domínio, tipo), origem 'semente'.
    const amostras: AmostraPadrao[] = [];
    for (const item of itensPlanejados) {
      if (item.urlDocumento && item.dominio && item.tipoItem !== 'indefinido') {
        amostras.push({
          url: item.urlDocumento,
          cabecalho: item.cabecalho,
          palavrasChave: item.palavrasChave,
          status: 'valido',
          orgao,
          dominio: item.dominio,
          tipoItem: item.tipoItem,
        });
      }
    }
    const { candidatos } = gerarPadroes(amostras, { ...LIMIARES_PADRAO.gerar, minValidos: 1 }, 'semente');
    for (const candidato of candidatos) {
      await salvarCandidato(candidato, agora);
    }
  }

  return { plano };
}
