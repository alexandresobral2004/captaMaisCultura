import { JobRepository, TEMPO_SEM_ATUALIZACAO_MS } from './job-repository';
import { iniciarOrcamentoVarredura, iniciarFaseAnalise, encerrarOrcamentoVarredura, orcamentoVarreduraEsgotado, reservarChamadaIA, pendentesDoOrcamento } from '../ai/orcamento-ia';
import { iniciarValidacaoAutomatica, encerrarValidacaoAutomatica, temOrcamentoValidacao, reservarChamadaValidacao } from '../filtros-ti/validador-edital-jev';
import { executarComLimite } from './concorrencia';
import { executarValidacaoAutomatica } from './validacao-background';

// Análises na OpenAI em paralelo por varredura (sugestão aceita: 3, para respeitar limites de taxa)
const CONCORRENCIA_ANALISE = 3;
import { JobStatus, JobPhase, JobProgresso, JobResultado, JobRecord, ErroFase, TipoJob } from './job-types';
import { executarBuscaManual } from '../scraper/busca-manual';
import { buscaDoJobAsync, iniciarExecucaoBuscaAsync, batidaBuscaPorJobAsync } from '../scraper/controle-busca';
import { buscarEditaisPortais, filtrarComClassificador } from '../scraper/fetcher';
import { analisarEditalComIA } from '../ai/analyzer';
import { prepararEdital } from '../scraper/preparar-edital';
import { saveEdital, Edital, isEditalExcluido } from '../db/editais-store';
import crypto from 'crypto';
import { pipelineLogger } from '../scraper/pipeline-logger';
import { salvarNotificacao } from '../database/repositories/notificacao.repository';
import { resolverMotorBuscaParaJob } from '../busca-failfast/seletor-motor';
import { executarBuscaManualFailFast } from '../busca-failfast/adaptadores/busca-manual-adapter';
import { executarVarreduraSemanalFailFast } from '../busca-failfast/adaptadores/varredura-semanal-adapter';

// Intervalo do heartbeat e tempo sem heartbeat até o job ser considerado interrompido (5 min = 10 heartbeats perdidos)
const HEARTBEAT_MS = 30 * 1000;

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

export class JobRunner {
  private repository: JobRepository;

  constructor() {
    this.repository = new JobRepository();
  }

  /**
   * Executa o pipeline completo de varredura semanal
   */
  /**
   * @param jobReivindicadoId id de um job já reivindicado (RODANDO) pelo worker. Sem ele, cria um job novo.
   */
  async executar(jobReivindicadoId?: string): Promise<JobResultado> {
    // 0. Encerrar jobs órfãos (processo morto no meio) para não bloquearem novas buscas
    const orfaosEncerrados = await this.repository.encerrarOrfaos(TEMPO_SEM_ATUALIZACAO_MS);
    if (orfaosEncerrados > 0) {
      console.warn(`${orfaosEncerrados} job(s) órfão(s) encerrado(s) por inatividade`);
    }

    // 1. Verificar se já existe um job rodando (não se aplica a job já reivindicado pelo worker: ele mesmo está RODANDO)
    if (!jobReivindicadoId) {
      const jobAtivo = await this.repository.buscarRodando();
      if (jobAtivo) {
        throw new ConflictError(`Já existe um job rodando (ID: ${jobAtivo.id}, Fase: ${jobAtivo.fase})`);
      }
    }

    const originalLog = console.log;
    const originalWarn = console.warn;
    const originalError = console.error;

    // Redirecionar console para o pipelineLogger durante a execução do Job
    console.log = (...args: any[]) => {
      originalLog(...args);
      const message = args.map(arg => typeof arg === 'object' ? JSON.stringify(arg) : String(arg)).join(' ');
      const clean = message.replace(/^\n+|\n+$/g, '').trim();
      if (clean) {
        pipelineLogger.logBusca(clean);
      }
    };

    console.warn = (...args: any[]) => {
      originalWarn(...args);
      const message = args.map(arg => typeof arg === 'object' ? JSON.stringify(arg) : String(arg)).join(' ');
      const clean = message.replace(/^\n+|\n+$/g, '').trim();
      if (clean) {
        pipelineLogger.logBusca(`⚠️ ${clean}`);
      }
    };

    console.error = (...args: any[]) => {
      originalError(...args);
      const message = args.map(arg => typeof arg === 'object' ? JSON.stringify(arg) : String(arg)).join(' ');
      const clean = message.replace(/^\n+|\n+$/g, '').trim();
      if (clean) {
        pipelineLogger.logErro('varredura', clean);
      }
    };

    // 2. Criar novo job, ou usar o job já reivindicado pelo worker
    const jobId = jobReivindicadoId ?? crypto.randomUUID();
    pipelineLogger.iniciarJob(jobId);
    let job;
    try {
      job = jobReivindicadoId
        ? await this.repository.buscarPorId(jobId)
        : await this.repository.criar(jobId);
      if (!job) throw new Error(`Job ${jobId} não encontrado`);
    } catch (erro: any) {
      // Restaura o console antes de propagar: o redirecionamento acima ainda está ativo aqui
      console.log = originalLog;
      console.warn = originalWarn;
      console.error = originalError;
      // Unique parcial uniq_jobs_um_rodando: outra execução entrou ao mesmo tempo
      if (erro?.code === '23505') {
        throw new ConflictError('Já existe um job rodando (trava do banco)');
      }
      throw erro;
    }

    const ehBuscaManual = job.tipo === TipoJob.BUSCA_MANUAL;

    // Heartbeat: enquanto o processo estiver vivo, atualiza atualizadoEm para o job não ser marcado como órfão
    const heartbeat = setInterval(() => {
      this.repository.heartbeat(jobId).catch((erro: any) => {
        originalError(`Falha no heartbeat do job ${jobId}:`, erro?.message);
      });
      // Busca manual: o sinal de vida também vale para a linha de buscas_editais
      if (ehBuscaManual) {
        batidaBuscaPorJobAsync(jobId).catch((erro: any) => {
          originalError(`Falha no heartbeat da busca do job ${jobId}:`, erro?.message);
        });
      }
    }, HEARTBEAT_MS);

    const progresso: JobProgresso = {
      totalEncontrados: 0,
      totalValidados: 0,
      totalDownloads: 0,
      totalAnalisados: 0,
      totalErros: 0
    };

    try {
      if (ehBuscaManual) {
        return await this.executarBuscaManualJob(jobId);
      }

      const motorVarredura = await resolverMotorBuscaParaJob(jobId);
      if (motorVarredura === 'failfast') {
        console.log(`🚀 [JOB ${jobId}] Iniciando varredura semanal com motor Fail-Fast...`);
        const progFailFast = await executarVarreduraSemanalFailFast(job.id, this.repository);
        return await this.finalizarComSucesso(job.id, progFailFast);
      }

      console.log(`🚀 [JOB ${jobId}] Iniciando varredura semanal de editais...`);
      // Prazo total e teto de chamadas à IA valem da busca até a análise (ver lib/ai/orcamento-ia.ts)
      iniciarOrcamentoVarredura(Date.now());

      // ============================================
      // FASE 1: BUSCAR EDITAIS NOS PORTAIS E CLASSIFICAR
      // ============================================
      job = await this.atualizarFase(job.id, JobPhase.BUSCA);
      console.log(`📥 [JOB ${jobId}] FASE 1: Buscando e Classificando...`);
      
      let editaisValidos: any[] = [];
      try {
        const itensEncontrados = await buscarEditaisPortais();
        progresso.totalEncontrados = itensEncontrados.length;
        console.log(`✅ ${itensEncontrados.length} itens encontrados nos portais`);

        editaisValidos = await filtrarComClassificador(itensEncontrados);
        progresso.totalValidados = editaisValidos.length;
        console.log(`✅ ${editaisValidos.length} editais válidos após classificação`);
        
        await this.atualizarProgresso(job.id, JobPhase.BUSCA, progresso);
      } catch (erro: any) {
        // Se a busca falhar totalmente, é um erro fatal para o pipeline
        console.error(`Falha fatal na fase de BUSCA: ${erro.message}`);
        await this.repository.registrarErro(job.id, JobPhase.BUSCA, erro.message);
        throw erro;
      }

      if (editaisValidos.length === 0) {
        console.log(`⚠️ Nenhum edital válido encontrado. Finalizando job.`);
        return await this.finalizarComSucesso(job.id, progresso);
      }

      // ============================================
      // FASE 2: BAIXAR E LER PDFs
      // ============================================
      job = await this.atualizarFase(job.id, JobPhase.DOWNLOAD);
      iniciarFaseAnalise();
      console.log(`📄 [JOB ${jobId}] FASE 2: Baixando e lendo PDFs...`);

      const editaisProcessar: Edital[] = [];

      for (const edital of editaisValidos) {
        const motivo = orcamentoVarreduraEsgotado();
        if (motivo) {
          console.warn(`⏱️ [JOB ${jobId}] Varredura interrompida na fase de download (${motivo}); os demais ficam para a próxima.`);
          break;
        }
        try {
          if (await isEditalExcluido(edital.id, edital.link)) {
            console.log(`⏭️ [JOB] Edital [${edital.id}] já está excluído no banco de dados. Pulando download.`);
            pipelineLogger.logResultado(edital.id, edital.titulo, 'rejeitado', 'Edital excluído no banco de dados');
            continue;
          }

          console.log(`Baixando PDF para o edital: "${edital.titulo}"`);
          const preparado = await prepararEdital(edital);
          Object.assign(edital, preparado.campos);

          if (preparado.pdfEncontrado) {
            progresso.totalDownloads++;
            edital.conteudoCompleto = preparado.texto;
            editaisProcessar.push(edital);
            pipelineLogger.logResultado(edital.id, edital.titulo, 'salvo', `PDF obtido com sucesso via ${edital.fonteConteudo}`);
          } else {
            await saveEdital(edital);
            pipelineLogger.logResultado(edital.id, edital.titulo, 'rejeitado', 'Nenhum PDF ou texto extraído');
          }
        } catch (erro: any) {
          console.warn(`Erro ao baixar PDF [${edital.id}]:`, erro.message);
          edital.statusAnalise = 'erro';
          await saveEdital(edital);
          progresso.totalErros++;
          await this.repository.registrarErro(job.id, JobPhase.DOWNLOAD, `Erro no edital ${edital.id}: ${erro.message}`);
          pipelineLogger.logResultado(edital.id, edital.titulo, 'erro', erro.message);
        }
      }
      
      await this.atualizarProgresso(job.id, JobPhase.DOWNLOAD, progresso);
      console.log(`✅ ${progresso.totalDownloads} PDFs baixados com sucesso`);

      // ============================================
      // FASE 3: ANÁLISE COM IA
      // ============================================
      job = await this.atualizarFase(job.id, JobPhase.ANALISE);
      console.log(`🧠 [JOB ${jobId}] FASE 3: Analisando editais com IA...`);

      await executarComLimite(editaisProcessar, CONCORRENCIA_ANALISE, async (edital) => {
        // Cada análise conta no teto de chamadas e respeita o prazo; sem orçamento, não chama a IA
        if (!reservarChamadaIA()) return;
        try {
          console.log(`Analisando [${edital.id}]...`);
          console.log(`Enviando edital para IA: "${edital.titulo}"`);
          const editalAnalisado = await analisarEditalComIA(edital.id, edital.conteudoCompleto, { modo: 'completo' });

          if (editalAnalisado) {
            progresso.totalAnalisados++;
            editalAnalisado.statusRevisao = 'pendente';
            await saveEdital(editalAnalisado);
            
            const scoreIA = editalAnalisado.scorePontuacao || editalAnalisado.analiseIA?.scoreAdequacao || 50;
            const tech = editalAnalisado.tecnologiaFoco || 'Outro';
            pipelineLogger.logIA(editalAnalisado.id, editalAnalisado.titulo, true, tech, scoreIA);
            pipelineLogger.logResultado(editalAnalisado.id, editalAnalisado.titulo, 'salvo', `Salvo como PENDENTE. Score: ${scoreIA}`);
          }
        } catch (erro: any) {
          console.error(`Erro ao analisar [${edital.id}]:`, erro.message);
          edital.statusAnalise = 'erro';
          await saveEdital(edital);
          progresso.totalErros++;
          await this.repository.registrarErro(jobId, JobPhase.ANALISE, `Erro no edital ${edital.id}: ${erro.message}`);
          pipelineLogger.logResultado(edital.id, edital.titulo, 'erro', erro.message);
        }
      }, () => orcamentoVarreduraEsgotado() !== null);

      await this.atualizarProgresso(job.id, JobPhase.ANALISE, progresso);
      console.log(`✅ ${progresso.totalAnalisados} editais analisados`);

      // ============================================
      // FASE 4: CRIAR NOTIFICAÇÃO
      // ============================================
      job = await this.atualizarFase(job.id, JobPhase.NOTIFICACAO);
      console.log(`🔔 [JOB ${jobId}] FASE 4: Criando notificação...`);

      // Candidatos sem triagem por falta de orçamento de IA: a notificação conta, para não sumirem em silêncio
      const pendentes = pendentesDoOrcamento();
      const avisoPendentes = pendentes > 0
        ? ` ${pendentes} candidatos não foram triados (limite de IA ou prazo da varredura) e ficam para a próxima.`
        : '';

      if (progresso.totalAnalisados > 0 || pendentes > 0) {
        try {
          const { randomUUID: uuidv4 } = await import('crypto');
          const titulo = progresso.totalAnalisados > 0
            ? `${progresso.totalAnalisados} novos editais disponíveis`
            : 'Varredura sem novos editais analisados';
          await salvarNotificacao({
            id: uuidv4(),
            tipo: 'editais_novos',
            titulo,
            descricao: progresso.totalAnalisados > 0
              ? `Encontrados ${progresso.totalAnalisados} editais aguardando revisão. Acesse o painel para analisar.${avisoPendentes}`
              : `Nenhum edital novo foi analisado nesta varredura.${avisoPendentes}`,
            quantidade: progresso.totalAnalisados,
            link: '/editais?tab=review',
            urgencia: 'alta',
            lida: false,
            criadoEm: new Date()
          });
          console.log(`✅ Notificação criada: ${titulo}`);
        } catch (erro: any) {
          console.error(`Erro ao criar notificação:`, erro.message);
          progresso.totalErros++;
          await this.repository.registrarErro(job.id, JobPhase.NOTIFICACAO, erro.message);
        }
      }

      // ============================================
      // FASE 5: VALIDAÇÃO AUTOMÁTICA COM JEV (background)
      // ============================================
      job = await this.atualizarFase(job.id, JobPhase.VALIDACAO);
      console.log(`✅ [JOB ${jobId}] FASE 5: Validando editais com Jev em background...`);

      try {
        iniciarValidacaoAutomatica();
        const resultadoValidacao = await executarValidacaoAutomatica(async (validados, total) => {
          console.log(`   Validados: ${validados}/${total}`);
        });
        encerrarValidacaoAutomatica();

        console.log(`✅ Validação automática concluída: ${resultadoValidacao.validados} validados, ${resultadoValidacao.invalidos} marcados como não-editais`);
      } catch (erro: any) {
        console.error(`⚠️ Erro na validação automática:`, erro.message);
        await this.repository.registrarErro(job.id, JobPhase.VALIDACAO, erro.message);
        encerrarValidacaoAutomatica();
      }

      // ============================================
      // FINALIZAR COM SUCESSO
      // ============================================
      return await this.finalizarComSucesso(job.id, progresso);

    } catch (erro: any) {
      // Falha fatal que abortou o pipeline
      console.error(`ERRO FATAL NO PIPELINE:`, erro.message);
      
      const jobFinal = await this.repository.finalizar(job.id, JobStatus.ERRO);
      
      return this.formatarResultado(jobFinal!, erro.message);
    } finally {
      clearInterval(heartbeat);
      encerrarOrcamentoVarredura();
      // Restaurar o console original
      console.log = originalLog;
      console.warn = originalWarn;
      console.error = originalError;
      // Último lote de logs do job: não depende do timer. Falha de log não derruba o fim do job.
      try {
        await pipelineLogger.descarregar();
      } catch {
        // Log é registro: sem detalhes aqui, para não voltar ao redirecionamento do console
      }
    }
  }

  /** Job de busca manual: roda a busca na linha de buscas_editais ligada ao job e fecha os dois. */
  private async executarBuscaManualJob(jobId: string): Promise<JobResultado> {
    const busca = await buscaDoJobAsync(jobId);
    if (!busca) throw new Error(`Busca do job ${jobId} não encontrada`);
    await iniciarExecucaoBuscaAsync(busca.id);

    const motor = await resolverMotorBuscaParaJob(jobId);

    try {
      if (motor === 'failfast') {
        await executarBuscaManualFailFast(jobId, busca.id);
      } else {
        await executarBuscaManual(jobId, busca.id);
      }
      const jobFinal = await this.repository.finalizar(jobId, JobStatus.CONCLUIDO);
      return this.formatarResultado(jobFinal!);
    } catch (erro) {
      // executarBuscaManual já marcou a busca como erro; aqui fecha o job
      const jobFinal = await this.repository.finalizar(jobId, JobStatus.ERRO);
      return this.formatarResultado(jobFinal!, erro instanceof Error ? erro.message : String(erro));
    }
  }

  private async atualizarFase(id: string, fase: JobPhase): Promise<JobRecord> {
    const job = await this.repository.atualizarFase(id, fase);
    if (!job) throw new Error(`Job ${id} não encontrado ao atualizar fase`);
    return job;
  }

  private async atualizarProgresso(id: string, fase: JobPhase, progresso: JobProgresso): Promise<JobRecord> {
    const job = await this.repository.atualizarFase(id, fase, progresso);
    if (!job) throw new Error(`Job ${id} não encontrado ao atualizar progresso`);
    return job;
  }

  private async finalizarComSucesso(id: string, progresso: JobProgresso): Promise<JobResultado> {
    // Garantir que os últimos contadores foram salvos
    const jobAtualizado = await this.repository.atualizarFase(id, JobPhase.NOTIFICACAO, progresso);
    
    // Marcar como CONCLUIDO (mesmo que haja erros parciais registrados)
    const jobFinal = await this.repository.finalizar(id, JobStatus.CONCLUIDO);
    
    console.log(`\n✅ [JOB ${id}] FINALIZADO COM SUCESSO.`);
    console.log(`   📊 Estatísticas finais:`);
    console.log(`      • Encontrados: ${progresso.totalEncontrados}`);
    console.log(`      • Validados:   ${progresso.totalValidados}`);
    console.log(`      • Downloads:   ${progresso.totalDownloads}`);
    console.log(`      • Analisados:  ${progresso.totalAnalisados}`);
    console.log(`      • Erros Parc.: ${progresso.totalErros}`);
    
    pipelineLogger.logBusca(`Varredura concluída com sucesso. Estatísticas: Encontrados: ${progresso.totalEncontrados}, Validados: ${progresso.totalValidados}, Downloads: ${progresso.totalDownloads}, Analisados: ${progresso.totalAnalisados}, Erros: ${progresso.totalErros}`);
    
    return this.formatarResultado(jobFinal!);
  }

  private formatarResultado(job: JobRecord, erroFatal?: string): JobResultado {
    const inicio = new Date(job.iniciadoEm).getTime();
    const fim = job.finalizadoEm ? new Date(job.finalizadoEm).getTime() : Date.now();
    
    const errosSalvos: ErroFase[] = job.erroDetalhes ? JSON.parse(job.erroDetalhes) : [];
    
    if (erroFatal && job.fase) {
      errosSalvos.push({
        fase: job.fase,
        mensagem: `FATAL: ${erroFatal}`,
        timestamp: new Date().toISOString()
      });
    }

    return {
      jobId: job.id,
      status: job.status,
      totalEncontrados: job.totalEncontrados,
      totalValidados: job.totalValidados,
      totalDownloads: job.totalDownloads,
      totalAnalisados: job.totalAnalisados,
      totalErros: job.totalErros,
      erros: errosSalvos,
      iniciadoEm: job.iniciadoEm,
      finalizadoEm: job.finalizadoEm,
      duracaoMs: fim - inicio
    };
  }
}
