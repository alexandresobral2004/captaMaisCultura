import { JobRepository } from '../../jobs/job-repository';
import { JobPhase } from '../../jobs/job-types';
import { BuscaCancelada } from '../../scraper/busca-manual';
import {
  finalizarBuscaAsync,
  type EstatisticasBusca,
} from '../../scraper/controle-busca';
import type { ObservadorPortais } from '../../scraper/fetcher';
import { carregarPadroesAtivos } from '../../scraper/padroes/carregar';
import { pipelineLogger } from '../../scraper/pipeline-logger';
import {
  criarAcumuladorBusca,
  MENSAGEM_BUSCA_CANCELADA,
  resultadoDoItem,
  type ProgressoBusca,
} from '../../scraper/progresso-busca';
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
import { limparMotorBuscaDoJob } from '../seletor-motor';

/**
 * Adaptador Strategy para Busca Manual (`TipoJob.BUSCA_MANUAL`).
 * Implementa exatamente o mesmo contrato de `executarBuscaManual(jobId, buscaId)` de
 * `lib/scraper/busca-manual.ts`, alimentando `jobs.progresso`, `buscas_editais`,
 * `funil_decisoes` e `pipelineLogger`, enriquecendo o snapshot com `funilFailFast`.
 */

export async function executarBuscaManualFailFast(
  jobId: string,
  buscaId: number,
): Promise<EstatisticasBusca> {
  const progresso = criarAcumuladorBusca();
  let jaExistentes = 0;
  let novosAprovados = 0;
  let descartados = 0;
  let comErro = 0;

  const verificarCancelamento = async (): Promise<void> => {
    let pedido = false;
    try {
      pedido = await new JobRepository().cancelamentoPedido(jobId);
    } catch {
      // Falha transitória de leitura não derruba a busca
    }
    if (pedido) throw new BuscaCancelada();
  };

  const ctx = criarContextoExecucaoFailFast({
    jobId,
    padroes: await carregarPadroesAtivos(),
    verificarCancelamento,
  });

  const salvarSnapshot = async (): Promise<void> => {
    try {
      const base = progresso.ler();
      const enriquecido: ProgressoBusca = {
        ...base,
        motor: 'failfast',
        funilFailFast: ctx.telemetria.resumo(),
      };
      await new JobRepository().gravarProgresso(jobId, enriquecido);
    } catch (erro) {
      console.error(`[FAILFAST ${jobId}] Falha ao gravar snapshot de progresso:`, erro);
    }
  };

  const estatisticasAteAgora = (mensagem?: string): EstatisticasBusca => ({
    novos: novosAprovados,
    jaExistentes,
    descartados,
    comErro,
    ...(mensagem ? { mensagem } : {}),
  });

  const observador: ObservadorPortais = {
    async aoDefinirPortais(nomes) {
      progresso.definirPortais(nomes);
      await salvarSnapshot();
    },
    async aoIniciarPortal(nome) {
      await verificarCancelamento();
      progresso.iniciarPortal(nome);
      await salvarSnapshot();
    },
    async aoConcluirPortal(nome, dados) {
      progresso.concluirPortal(nome, dados.encontrados, dados.segundos);
      await salvarSnapshot();
    },
    async aoFalharPortal(nome, erro, segundos) {
      progresso.falharPortal(nome, erro, segundos);
      await salvarSnapshot();
    },
  };

  pipelineLogger.iniciarJob(jobId);
  progresso.comecarColeta();
  progresso.registrarEvento('Motor Fail-Fast iniciado (curto-circuito em 7 fases)', 'info');
  await salvarSnapshot();

  try {
    const t0 = Date.now();
    pipelineLogger.logBusca('[Fail-Fast] Fase 1: Descoberta nos portais habilitados...');
    const brutos = await descobrirCandidatosPortaisAtivos({ ctx, observador });

    // Fase 2: URL Frontier O(1) + Batch DB lookup + Contexto Âncora
    pipelineLogger.logBusca(
      `[Fail-Fast] Fase 2: Triando ${brutos.length} candidatos na URL Frontier O(1)...`,
    );
    const frontier = new UrlFrontier();
    const triagemFrontier = await frontier.selecionar(
      brutos,
      ctx,
      consultarBloqueiosEExistentesEmLote,
    );

    jaExistentes += triagemFrontier.jaExistentesCount;
    descartados += triagemFrontier.descartadosCount;

    const filaPrioritaria = triagemFrontier.aprovadosOrdenados;
    progresso.comecarProcessamento(filaPrioritaria.length);
    progresso.registrarEvento(
      `Frontier O(1): ${filaPrioritaria.length} aprovados de ${brutos.length} (${triagemFrontier.descartadosCount} cortados sem rede, ${triagemFrontier.jaExistentesCount} já existiam)`,
      'ok',
    );
    await salvarSnapshot();

    // Instancia motores locais da execução (zero estado global)
    const rateLimiter = new HostRateLimiter(300, 2);
    const cacheHttp = new RepositorioCacheHttpBanco();
    const motorYara = new MotorRegrasYara();
    const automato = criarAutomatoEditalCaptaMais();
    const assinaturasConhecidas = await carregarAssinaturasMinHashExistentes();

    for (const candidato of filaPrioritaria) {
      await verificarCancelamento();
      const tituloExibicao = candidato.tituloInferido ?? candidato.urlCanonica;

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

        if (res.status === 'nao_modificado_304' || res.status === 'espelho_minhash') {
          jaExistentes += 1;
          registrarCorteFunilBanco(candidato, res.decisao);
          progresso.registrarItem('ja_existia', tituloExibicao, candidato.portalNome);
          continue;
        }

        if (res.status === 'descartado' || !res.documento || !res.avaliacao) {
          descartados += 1;
          registrarCorteFunilBanco(candidato, res.decisao);
          progresso.registrarItem('descartado', tituloExibicao, candidato.portalNome);
          continue;
        }

        const salvo = await persistirEditalFailFast({
          candidato,
          documento: res.documento,
          avaliacao: res.avaliacao,
          assinaturaMinHash: res.assinaturaMinHash,
        });

        if (salvo.deletedAt) {
          jaExistentes += 1;
          progresso.registrarItem('ja_existia', salvo.titulo, candidato.portalNome);
          continue;
        }

        if (res.assinaturaMinHash) {
          assinaturasConhecidas.push({
            editalId: salvo.id,
            assinatura: res.assinaturaMinHash.assinatura,
            bandasLsh: res.assinaturaMinHash.bandasLsh,
          });
        }

        novosAprovados += 1;
        pipelineLogger.logResultado(
          salvo.id,
          salvo.titulo,
          'salvo',
          `[Fail-Fast] Salvo (${salvo.statusAnalise}) | Zone Score: ${res.avaliacao.scoreTotal}`,
        );
        progresso.registrarItem(
          resultadoDoItem(salvo.statusAnalise, res.avaliacao.scoreTotal),
          salvo.titulo,
          candidato.portalNome,
        );
      } catch (err) {
        if (err instanceof BuscaCancelada) throw err;
        comErro += 1;
        const msg = err instanceof Error ? err.message : String(err);
        pipelineLogger.logErro(candidato.idSugerido ?? candidato.portalId, msg);
        progresso.registrarItem('descartado', tituloExibicao, candidato.portalNome);
      } finally {
        await salvarSnapshot();
      }
    }

    const minutos = ((Date.now() - t0) / 60000).toFixed(2);
    const resumo = ctx.telemetria.resumo();
    pipelineLogger.logBusca(
      `Busca concluída (Fail-Fast). Novos: ${novosAprovados}, Já existentes/espelhos: ${jaExistentes}, Cortados: ${descartados}, Banda poupada: ${(resumo.bytesEconomizados / (1024 * 1024)).toFixed(2)} MB em ${minutos} min.`,
    );

    const estatisticas = estatisticasAteAgora();
    await finalizarBuscaAsync(buscaId, estatisticas);
    progresso.terminarBusca();
    await salvarSnapshot();
    return estatisticas;
  } catch (error) {
    if (error instanceof BuscaCancelada) {
      progresso.cancelarBusca();
      await salvarSnapshot();
      await finalizarBuscaAsync(buscaId, estatisticasAteAgora(MENSAGEM_BUSCA_CANCELADA), true);
      await new JobRepository().registrarErro(jobId, JobPhase.BUSCA, MENSAGEM_BUSCA_CANCELADA);
      throw error;
    }

    progresso.terminarBusca(true);
    await salvarSnapshot();
    await finalizarBuscaAsync(
      buscaId,
      {
        novos: 0,
        jaExistentes,
        descartados: 0,
        comErro: 0,
        mensagem: error instanceof Error ? error.message : String(error),
      },
      true,
    );
    throw error;
  } finally {
    await limparMotorBuscaDoJob(jobId);
    await pipelineLogger.descarregar();
  }
}
