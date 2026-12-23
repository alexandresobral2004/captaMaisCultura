import { randomUUID } from 'crypto';
import { analisarEditalComIA } from '../../ai/analyzer';
import {
  iniciarFaseAnalise,
  iniciarOrcamentoVarredura,
  orcamentoVarreduraEsgotado,
  pendentesDoOrcamento,
  reservarChamadaIA,
} from '../../ai/orcamento-ia';
import { salvarNotificacao } from '../../database/repositories/notificacao.repository';
import { saveEdital, type Edital } from '../../db/editais-store';
import { executarComLimite } from '../../jobs/concorrencia';
import { JobRepository } from '../../jobs/job-repository';
import { JobPhase, type JobProgresso } from '../../jobs/job-types';
import { carregarPadroesAtivos } from '../../scraper/padroes/carregar';
import { pipelineLogger } from '../../scraper/pipeline-logger';
import { criarContextoExecucaoFailFast } from '../contexto';
import { descobrirCandidatosPortaisAtivos } from '../fase1-discovery/descobridor-portais';
import { UrlFrontier } from '../fase2-frontier/frontier';
import { HostRateLimiter } from '../fase3-transport/rate-limiter';
import { MotorRegrasYara } from '../fase5-filtering/yara-engine';
import { criarAutomatoEditalCaptaMais } from '../fase6-evaluation/dicionarios-secoes';
import {
  carregarAssinaturasMinHashExistentes,
  consultarBloqueiosEExistentesEmLote,
  persistirEditalFailFast,
  registrarCorteFunilBanco,
  RepositorioCacheHttpBanco,
} from '../fase7-governance/repositorio-failfast';
import { processarCandidatoEmRedeFailFast } from '../index';

const CONCORRENCIA_ANALISE = 3;

/**
 * Adaptador Strategy para Varredura Semanal (`TipoJob.VARREDURA_SEMANAL`) quando
 * `MOTOR_BUSCA_EDITAIS=failfast` está habilitado.
 * Só envia à OpenAI (`analisarEditalComIA`) os editais inéditos que sobreviveram
 * às 7 fases do pipeline Fail-Fast (Zone Scoring + MinHash).
 */
export async function executarVarreduraSemanalFailFast(
  jobId: string,
  repo: JobRepository,
): Promise<JobProgresso> {
  const progresso: JobProgresso = {
    totalEncontrados: 0,
    totalValidados: 0,
    totalDownloads: 0,
    totalAnalisados: 0,
    totalErros: 0,
  };

  iniciarOrcamentoVarredura(Date.now());
  const ctx = criarContextoExecucaoFailFast({ jobId, padroes: await carregarPadroesAtivos() });

  // FASE 1 & 2 DO JOB: Discovery + URL Frontier O(1)
  await repo.atualizarFase(jobId, JobPhase.BUSCA, progresso);
  const brutos = await descobrirCandidatosPortaisAtivos({ ctx });
  progresso.totalEncontrados = brutos.length;

  const frontier = new UrlFrontier();
  const triagem = await frontier.selecionar(
    brutos,
    ctx,
    consultarBloqueiosEExistentesEmLote,
  );
  progresso.totalValidados = triagem.aprovadosOrdenados.length;
  await repo.atualizarFase(jobId, JobPhase.BUSCA, progresso);

  if (triagem.aprovadosOrdenados.length === 0) {
    return progresso;
  }

  // FASE DOWNLOAD & AVALIAÇÃO FAIL-FAST (Fases 3 a 7)
  await repo.atualizarFase(jobId, JobPhase.DOWNLOAD, progresso);
  iniciarFaseAnalise();

  const rateLimiter = new HostRateLimiter(300, 2);
  const cacheHttp = new RepositorioCacheHttpBanco();
  const motorYara = new MotorRegrasYara();
  const automato = criarAutomatoEditalCaptaMais();
  const assinaturasConhecidas = await carregarAssinaturasMinHashExistentes();
  const aprovadosParaIA: Edital[] = [];

  for (const candidato of triagem.aprovadosOrdenados) {
    if (orcamentoVarreduraEsgotado()) break;

    try {
      const res = await processarCandidatoEmRedeFailFast({
        candidato,
        ctx,
        rateLimiter,
        motorYara,
        automato,
        assinaturasConhecidas,
        cacheHttp,
      });

      if (
        res.status === 'descartado' ||
        res.status === 'espelho_minhash' ||
        res.status === 'nao_modificado_304' ||
        !res.documento ||
        !res.avaliacao
      ) {
        if (res.status !== 'nao_modificado_304') {
          registrarCorteFunilBanco(candidato, res.decisao);
        }
        continue;
      }

      const salvo = await persistirEditalFailFast({
        candidato,
        documento: res.documento,
        avaliacao: res.avaliacao,
        assinaturaMinHash: res.assinaturaMinHash,
      });

      if (salvo.deletedAt) continue;

      progresso.totalDownloads += 1;
      if (res.assinaturaMinHash) {
        assinaturasConhecidas.push({
          editalId: salvo.id,
          assinatura: res.assinaturaMinHash.assinatura,
          bandasLsh: res.assinaturaMinHash.bandasLsh,
        });
      }

      if (res.status === 'aprovado' && salvo.conteudoCompleto) {
        aprovadosParaIA.push(salvo);
      }
    } catch (erro) {
      progresso.totalErros += 1;
      const msg = erro instanceof Error ? erro.message : String(erro);
      await repo.registrarErro(jobId, JobPhase.DOWNLOAD, msg);
    }
  }

  await repo.atualizarFase(jobId, JobPhase.DOWNLOAD, progresso);

  // FASE ANÁLISE IA (Apenas pós-aprovação no Zone Scoring + MinHash!)
  await repo.atualizarFase(jobId, JobPhase.ANALISE, progresso);

  await executarComLimite(
    aprovadosParaIA,
    CONCORRENCIA_ANALISE,
    async (edital) => {
      if (!reservarChamadaIA()) return;
      try {
        const analisado = await analisarEditalComIA(edital.id, edital.conteudoCompleto, {
          modo: 'completo',
        });
        if (analisado) {
          progresso.totalAnalisados += 1;
          analisado.statusRevisao = 'pendente';
          await saveEdital(analisado);
          const scoreIA =
            analisado.scorePontuacao || analisado.analiseIA?.scoreAdequacao || 50;
          pipelineLogger.logIA(
            analisado.id,
            analisado.titulo,
            true,
            analisado.tecnologiaFoco || 'Outro',
            scoreIA,
          );
        }
      } catch (erro) {
        progresso.totalErros += 1;
        const msg = erro instanceof Error ? erro.message : String(erro);
        await repo.registrarErro(jobId, JobPhase.ANALISE, `Erro no edital ${edital.id}: ${msg}`);
      }
    },
    () => orcamentoVarreduraEsgotado() !== null,
  );

  await repo.atualizarFase(jobId, JobPhase.ANALISE, progresso);

  // FASE NOTIFICAÇÃO
  await repo.atualizarFase(jobId, JobPhase.NOTIFICACAO, progresso);
  const pendentes = pendentesDoOrcamento();
  if (progresso.totalDownloads > 0 || pendentes > 0) {
    try {
      const qtd = progresso.totalAnalisados || progresso.totalDownloads;
      await salvarNotificacao({
        id: randomUUID(),
        tipo: 'editais_novos',
        titulo: `${qtd} novos editais disponíveis (Fail-Fast)`,
        descricao: `Encontrados ${progresso.totalDownloads} editais inéditos aprovados pelo funil Fail-Fast (${progresso.totalAnalisados} analisados por IA).`,
        quantidade: qtd,
        link: '/editais?tab=review',
        urgencia: 'alta',
        lida: false,
        criadoEm: new Date(),
      });
    } catch (erro) {
      progresso.totalErros += 1;
      await repo.registrarErro(
        jobId,
        JobPhase.NOTIFICACAO,
        erro instanceof Error ? erro.message : String(erro),
      );
    }
  }

  return progresso;
}
