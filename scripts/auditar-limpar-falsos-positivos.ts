/**
 * Auditoria e Limpeza Segura de Falsos Positivos já baixados usando o motor Fail-Fast.
 *
 * Modos de uso:
 *   npm run limpeza:auditar                      # Dry-Run (somente leitura, padrão)
 *   npm run limpeza:aplicar                      # Backup do banco + marca inválido (bloqueia URL) + exclui PDFs/registros
 *   npm run limpeza:aplicar -- --apenas-novos    # Aplica só nos novos detectados pelo Fail-Fast (ignora já inválidos/descartados)
 *
 * Itens validados manualmente como "válido" nunca são tocados.
 */
import fs from 'fs';
import path from 'path';
import { isNull } from 'drizzle-orm';
import { avaliarAmostraOfflineFailFast } from '../lib/busca-failfast';
import { criarConfigPadraoFailFast } from '../lib/busca-failfast/tipos';
import { avaliarContextoAncora } from '../lib/busca-failfast/fase2-frontier/contexto-ancora';
import { avaliarUrlHeuristica } from '../lib/busca-failfast/fase2-frontier/filtro-url';
import { normalizarUrlCanonica } from '../lib/busca-failfast/fase2-frontier/normalizador-url';
import { contarPalavrasTexto } from '../lib/busca-failfast/fase4-parsing/boilerplate-html';
import { normalizarDataParaIso } from '../lib/busca-failfast/fase6-evaluation/validador-temporal';
import { db } from '../lib/database/db';
import { editais } from '../lib/database/schema';
import { EditalService } from '../lib/database/services/edital.service';
import { executarValidacaoEdital } from '../lib/scraper/validacao-edital-store';
import { restritoAOutraRegiao } from '../lib/triagem/regiao';

interface CandidatoRemocao {
  id: string;
  titulo: string;
  orgao: string;
  link: string;
  origem: 'ja_invalido' | 'ja_descartado' | 'failfast_detectado';
  regra: string;
  motivo: string;
}

function auditarItemSemValidacao(
  item: typeof editais.$inferSelect,
  hojeIso: string,
): { falsoPositivo: boolean; regra: string; motivo: string; score?: number } {
  const titulo = (item.titulo || '').trim();
  const orgao = (item.orgao || '').trim();
  const descricao = (item.descricao || '').trim();
  const textoCompleto = (item.conteudoCompleto || '').trim();
  const urlCanonica = normalizarUrlCanonica(item.pdfUrl || item.link) ?? normalizarUrlCanonica(item.link);

  // 1. Veto territorial (Ceará / Nordeste / Brasil)
  const regiao = restritoAOutraRegiao({ titulo, orgao, descricao });
  if (regiao.restrito) {
    return {
      falsoPositivo: true,
      regra: 'R13_VETO_TERRITORIAL',
      motivo: regiao.motivo ?? 'Restrito a outro estado/município',
    };
  }

  // 2. Prazo explícito já vencido
  const dataIso = normalizarDataParaIso(item.dataLimite);
  if (dataIso && dataIso < hojeIso) {
    return {
      falsoPositivo: true,
      regra: 'R12_PRAZO_EXPIRADO',
      motivo: `Data limite expirada (${dataIso} < ${hojeIso})`,
    };
  }

  // 3. URL Blocklist O(1)
  if (urlCanonica) {
    const heurUrl = avaliarUrlHeuristica(urlCanonica);
    if (!heurUrl.decisao.aprovado) {
      return {
        falsoPositivo: true,
        regra: heurUrl.decisao.regra ?? 'R3_URL_BLOCKLIST',
        motivo: heurUrl.decisao.motivo,
      };
    }
  }

  // 4. Contexto do título / descrição (menus institucionais, resultados, atas, erratas, homologações)
  const ctxAncora = avaliarContextoAncora({
    textoAncora: titulo,
    contextoPai: descricao,
    url: urlCanonica ?? item.link,
    hojeIso,
  });
  if (!ctxAncora.decisao.aprovado) {
    return {
      falsoPositivo: true,
      regra: ctxAncora.decisao.regra ?? 'R4_TITULO_POS_CERTAME',
      motivo: ctxAncora.decisao.motivo,
    };
  }

  // 5. Se já possui texto extraído suficiente (>= 120 palavras), aplica Fases 4, 5 e 6 completas
  const textoParaAnalise = textoCompleto || descricao;
  const qtdPalavras = contarPalavrasTexto(textoParaAnalise);
  if (qtdPalavras >= 120 && urlCanonica) {
    const formato = item.pdfPath || item.fonteConteudo?.startsWith('pdf') ? 'pdf' : 'html';
    const res = avaliarAmostraOfflineFailFast({
      url: urlCanonica,
      titulo,
      orgao,
      contextoAncora: descricao,
      formato,
      textoOuHtml: textoParaAnalise,
      eixoPortal:
        item.categoriaArea === 'Pesquisa'
          ? 'Pesquisa'
          : item.categoriaArea === 'Cultura'
            ? 'Cultura'
            : 'auto',
      config: {
        hojeIso,
        minPalavrasHtml: 120,
      },
    });

    if (res.status === 'descartado') {
      return {
        falsoPositivo: true,
        regra: res.decisao.regra ?? 'FAILFAST_DESCARTADO',
        motivo: res.decisao.motivo,
        score: res.avaliacao?.scoreTotal,
      };
    }

    return {
      falsoPositivo: false,
      regra: res.status === 'duvida' ? 'ZONA_DUVIDA' : 'APROVADO',
      motivo: res.decisao.motivo,
      score: res.avaliacao?.scoreTotal,
    };
  }

  // Item pendente ainda sem texto completo baixado, mas que passou nos filtros O(1) de URL/Título/Prazo/Região
  return {
    falsoPositivo: false,
    regra: 'SEM_TEXTO_COMPLETO_MAS_LIMPO',
    motivo: `Aprovado na triagem preliminar (${qtdPalavras} palavras disponíveis)`,
  };
}

async function main() {
  const aplicar = process.argv.includes('--aplicar');
  const apenasFailFast = process.argv.includes('--apenas-novos');
  const config = criarConfigPadraoFailFast();
  const hojeIso = config.hojeIso;

  const ativos = await db.select().from(editais).where(isNull(editais.deletedAt));

  const paraRemover: CandidatoRemocao[] = [];
  const mantidosNaoAvaliados: Array<{ id: string; titulo: string; orgao: string; regra: string; score?: number }> = [];
  let validosConfirmados = 0;

  for (const item of ativos) {
    if (item.validacaoEdital === 'valido') {
      validosConfirmados += 1;
      continue;
    }

    if (item.validacaoEdital === 'invalido') {
      if (!apenasFailFast) {
        paraRemover.push({
          id: item.id,
          titulo: item.titulo,
          orgao: item.orgao,
          link: item.link,
          origem: 'ja_invalido',
          regra: 'VALIDACAO_MANUAL_INVALIDO',
          motivo: item.validacaoEditalMotivo || 'Marcado manualmente como inválido',
        });
      }
      continue;
    }

    if (item.statusAnalise === 'descartado' || item.foraDoEscopo) {
      if (!apenasFailFast) {
        paraRemover.push({
          id: item.id,
          titulo: item.titulo,
          orgao: item.orgao,
          link: item.link,
          origem: 'ja_descartado',
          regra: 'STATUS_DESCARTADO',
          motivo: item.motivoRejeicao || 'Marcado como descartado/fora do escopo',
        });
      }
      continue;
    }

    // Não avaliado: audita pelo motor Fail-Fast
    const aud = auditarItemSemValidacao(item, hojeIso);
    if (aud.falsoPositivo) {
      paraRemover.push({
        id: item.id,
        titulo: item.titulo,
        orgao: item.orgao,
        link: item.link,
        origem: 'failfast_detectado',
        regra: aud.regra,
        motivo: aud.motivo,
      });
    } else {
      mantidosNaoAvaliados.push({
        id: item.id,
        titulo: item.titulo,
        orgao: item.orgao,
        regra: aud.regra,
        score: aud.score,
      });
    }
  }

  const jaInvalidos = paraRemover.filter((x) => x.origem === 'ja_invalido');
  const jaDescartados = paraRemover.filter((x) => x.origem === 'ja_descartado');
  const novosDetectados = paraRemover.filter((x) => x.origem === 'failfast_detectado');

  console.log(`\n=== AUDITORIA FAIL-FAST DO BANCO ATUAL (Data ref: ${hojeIso}) ===`);
  console.log(`Total de registros ativos no banco: ${ativos.length}`);
  console.log(`  • Já validados como VÁLIDOS (preservados):     ${validosConfirmados}`);
  console.log(`  • Já marcados como INVÁLIDOS (a remover):      ${jaInvalidos.length}`);
  console.log(`  • Já marcados como DESCARTADOS (a remover):    ${jaDescartados.length}`);
  console.log(`  • NOVOS falsos positivos detectados Fail-Fast: ${novosDetectados.length}`);
  console.log(`  • Não avaliados APROVADOS/MANTIDOS:            ${mantidosNaoAvaliados.length}`);
  console.log(`---------------------------------------------------------------`);
  console.log(`TOTAL CANDIDATOS À REMOÇÃO + BLOQUEIO DE URL:    ${paraRemover.length}\n`);

  if (novosDetectados.length > 0) {
    console.log(`--- DETALHAMENTO DOS ${novosDetectados.length} FALSOS POSITIVOS DETECTADOS ENTRE OS NÃO AVALIADOS ---`);
    for (const [idx, fp] of Array.from(novosDetectados.entries())) {
      console.log(
        `${String(idx + 1).padStart(2, '0')}. [${fp.regra}] ${fp.orgao} — "${fp.titulo.slice(0, 85)}"\n    Motivo: ${fp.motivo}\n    Link:   ${fp.link}`,
      );
    }
    console.log('');
  }

  if (mantidosNaoAvaliados.length > 0) {
    console.log(`--- AMOSTRA DOS ${mantidosNaoAvaliados.length} ITENS NÃO AVALIADOS QUE PASSARAM (PRESERVADOS) ---`);
    for (const [idx, ok] of Array.from(mantidosNaoAvaliados.slice(0, 15).entries())) {
      const scoreTxt = ok.score !== undefined ? ` | Score=${ok.score}` : '';
      console.log(
        `${String(idx + 1).padStart(2, '0')}. [${ok.regra}${scoreTxt}] ${ok.orgao} — "${ok.titulo.slice(0, 80)}"`,
      );
    }
    if (mantidosNaoAvaliados.length > 15) {
      console.log(`... e mais ${mantidosNaoAvaliados.length - 15} itens preservados.\n`);
    } else {
      console.log('');
    }
  }

  if (!aplicar) {
    console.log('ℹ️ Modo DRY-RUN concluído: nenhum registro ou PDF foi alterado.');
    console.log('Para aplicar o bloqueio de URL + exclusão dos PDFs, execute com --aplicar\n');
    return;
  }

  if (paraRemover.length === 0) {
    console.log('Nada a remover.');
    return;
  }

  // Backup do banco SQLite local antes de qualquer alteração (no Postgres, use o backup do provedor)
  const ehPostgres = (process.env.DATABASE_URL ?? '').startsWith('postgres');
  if (!ehPostgres) {
    const caminhoDb = process.env.DATABASE_PATH || path.join(process.cwd(), 'data', 'db', 'editais.db');
    if (fs.existsSync(caminhoDb)) {
      const carimbo = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const destino = `${caminhoDb}.bak-limpeza-${carimbo}`;
      fs.copyFileSync(caminhoDb, destino);
      console.log(`💾 Backup do banco salvo em ${destino}`);
    }
  } else {
    console.log('⚠️ Banco Postgres: confirme que existe backup recente antes de prosseguir.');
  }

  console.log(`🧹 Aplicando bloqueio de links e exclusão em ${paraRemover.length} itens...`);
  let bloqueadosUrl = 0;
  for (const item of paraRemover) {
    if (item.origem !== 'ja_invalido') {
      try {
        await executarValidacaoEdital(
          item.id,
          'invalido',
          `[Limpeza Fail-Fast: ${item.regra}] ${item.motivo}`,
          'sistema-failfast',
        );
        bloqueadosUrl += 1;
      } catch {
        // Segue para o soft-delete com bloqueio
      }
    }
  }

  const service = new EditalService();
  const resDelete = await service.deletarVarios(paraRemover.map((p) => p.id));
  console.log(
    `✅ Limpeza concluída: ${resDelete.excluidos.length} removidos e bloqueados (${bloqueadosUrl} novos links adicionados a links_bloqueados), ${resDelete.falhas.length} falhas.\n`,
  );
}

main().catch((err) => {
  console.error('Erro na auditoria/limpeza:', err);
  process.exit(1);
});
