import { buscarEditaisPortais, type ObservadorPortais } from './fetcher';
import { prepararEdital } from './preparar-edital';
import { saveEdital, getEditalPorId, isEditalExcluido, type Edital } from '../db/editais-store';
import { criarAcumuladorBusca, resultadoDoItem, MENSAGEM_BUSCA_CANCELADA } from './progresso-busca';
import { finalizarBuscaAsync, editalJaProcessado, EstatisticasBusca } from './controle-busca';
import { registrarDecisao } from './funil';
import { pipelineLogger } from './pipeline-logger';
import { JobRepository } from '../jobs/job-repository';
import { JobPhase } from '../jobs/job-types';

/** O usuário pediu a parada. Lançada entre um passo e outro; a busca grava o que já foi salvo e encerra. */
export class BuscaCancelada extends Error {
  constructor() {
    super(MENSAGEM_BUSCA_CANCELADA);
    this.name = 'BuscaCancelada';
  }
}

/**
 * Executa uma busca manual por novos editais. Quem chama é o worker (JobRunner), e não a rota web.
 * Grava o resultado na linha de buscas_editais (buscaId) e relança o erro, para o job ficar com ERRO.
 */
export async function executarBuscaManual(jobId: string, buscaId: number): Promise<EstatisticasBusca> {
  let jaExistentes = 0;
  // Andamento só desta execução: cada busca tem o seu acumulador
  const progresso = criarAcumuladorBusca();
  // Snapshot do andamento no próprio job: a tela lê do banco, e não da memória deste processo
  // Dado só de exibição: se a gravação falhar, a busca segue (não pode virar erro por causa disso)
  const salvarSnapshot = async () => {
    try {
      await new JobRepository().gravarProgresso(jobId, progresso.ler());
    } catch (erro) {
      console.error(`[BUSCA ${jobId}] Falha ao gravar o andamento na tela:`, erro);
    }
  };
  // Pedido de parada gravado pelo usuário (rota /cancelar): a busca confere antes de cada portal e de cada item
  // Falha ao consultar o pedido não pode derrubar a busca: registra e segue (confere de novo no próximo passo)
  const verificarCancelamento = async () => {
    let pedido = false;
    try {
      pedido = await new JobRepository().cancelamentoPedido(jobId);
    } catch (erro) {
      console.warn(`[BUSCA ${jobId}] Falha ao consultar pedido de parada; a busca segue:`, erro instanceof Error ? erro.message : erro);
    }
    if (pedido) throw new BuscaCancelada();
  };
  // Contagens no escopo da função: a busca cancelada no meio grava o que já foi verificado
  const editaisAnalisados: Edital[] = [];
  let sucessoCount = 0;
  let erroCount = 0;
  const estatisticasAteAgora = (mensagem?: string): EstatisticasBusca => {
    const descartados = editaisAnalisados.filter(e => e.statusAnalise === 'descartado').length;
    return { novos: sucessoCount - descartados, jaExistentes, descartados, comErro: erroCount, ...(mensagem ? { mensagem } : {}) };
  };
  // Qual portal trouxe cada edital: para contar o andamento por portal na verificação
  const portalDoEdital = new Map<string, string>();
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
      for (const id of dados.idsEditais) portalDoEdital.set(id, nome);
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
  await salvarSnapshot();

  try {
    const tempoInicio = Date.now();
    console.log(`🚀 [BUSCA ${jobId}] Iniciando busca consolidada de editais nos portais...`);
    pipelineLogger.logBusca('Iniciando busca consolidada de editais...');
    const novosEditais = await buscarEditaisPortais(observador);

    progresso.comecarProcessamento(novosEditais.length);
    await salvarSnapshot();
    console.log(`\n📊 API: ${novosEditais.length} editais localizados. Iniciando download de PDFs e análise IA...`);
    pipelineLogger.logBusca(`Encontrados ${novosEditais.length} editais válidos nos portais. Iniciando processamento...`);

    for (const edital of novosEditais) {
      // Fora do try do item: um pedido de parada não pode virar "erro" deste edital
      await verificarCancelamento();
      const portal = portalDoEdital.get(edital.id);
      try {
        pipelineLogger.logBusca(`Processando edital: "${edital.titulo}"`);

        // Excluído pelo usuário: não baixa de novo (getEditalPorId não enxerga excluídos)
        if (await isEditalExcluido(edital.id, edital.link)) {
          jaExistentes++;
          registrarDecisao({ editalId: edital.id, titulo: edital.titulo, etapa: 'duplicado', resultado: 'duplicado', motivo: 'Excluído pelo usuário' });
          progresso.registrarItem('ja_existia', edital.titulo, portal);
          pipelineLogger.logResultado(edital.id, edital.titulo, 'rejeitado', 'Excluído pelo usuário');
          continue;
        }

        // Já baixado ou avaliado em buscas anteriores: não baixa de novo
        const existente = await getEditalPorId(edital.id);
        if (existente && editalJaProcessado(existente)) {
          jaExistentes++;
          registrarDecisao({ editalId: edital.id, titulo: edital.titulo, etapa: 'duplicado', resultado: 'duplicado', motivo: 'Já existe no banco' });
          progresso.registrarItem('ja_existia', edital.titulo, portal);
          pipelineLogger.logResultado(edital.id, edital.titulo, 'rejeitado', 'Já existe no banco');
          continue;
        }

        // Skip se edital está fora do escopo
        if (edital.foraDoEscopo === true) {
          console.log(`⏭️ [${edital.id}] Fora do escopo. Pulando.`);
          pipelineLogger.logResultado(edital.id, edital.titulo, 'rejeitado', 'Fora do escopo');
          erroCount++;
          registrarDecisao({ editalId: edital.id, titulo: edital.titulo, etapa: 'fora_escopo', resultado: 'descartado', motivo: 'Marcado fora do escopo' });
          progresso.registrarItem('descartado', edital.titulo, portal);
          continue;
        }
        const preparado = await prepararEdital(edital);

        // Salvar com status 'pendente' para análise manual: a IA só analisa quando o usuário clicar em "Analisar"
        const editalSalvo = await saveEdital({ ...edital, ...preparado.campos });

        console.log(`✅ [${edital.id}] Salvo com status PENDENTE - aguardando análise manual do usuário`);
        pipelineLogger.logResultado(edital.id, edital.titulo, 'salvo', `Salvo como PENDENTE (Score: ${preparado.scoreFinal}) | Fonte: ${preparado.campos.fonteConteudo}`);
        editaisAnalisados.push(editalSalvo);
        sucessoCount++;
        registrarDecisao({
          editalId: edital.id,
          titulo: edital.titulo,
          etapa: 'pontuacao',
          resultado: editalSalvo.statusAnalise === 'descartado' ? 'descartado' : editalSalvo.statusAnalise === 'duvida' ? 'duvida' : 'passou',
          motivo: `Score ${preparado.scoreFinal}, status ${editalSalvo.statusAnalise}`,
          probabilidade: preparado.scoreFinal / 100,
        });
        progresso.registrarItem(resultadoDoItem(editalSalvo.statusAnalise, preparado.scoreFinal), edital.titulo, portal);
      } catch (err) {
        console.error(`❌ Erro ao processar edital [${edital.id}]:`, err);
        pipelineLogger.logErro(edital.id, `Erro de processamento: ${(err as Error).message}`);
        pipelineLogger.logResultado(edital.id, edital.titulo, 'erro', (err as Error).message);
        edital.statusAnalise = 'erro';
        edital.erroAnalise = (err as Error).message;
        await saveEdital(edital);
        editaisAnalisados.push(edital);
        erroCount++;
        progresso.registrarItem('descartado', edital.titulo);
      } finally {
        // Vale também para os `continue` do laço
        await salvarSnapshot();
      }
    }

    const tempoTotal = ((Date.now() - tempoInicio) / 60000).toFixed(2);
    pipelineLogger.logBusca(`Busca concluída. Sucessos: ${sucessoCount}, Falhas: ${erroCount} em ${tempoTotal} minutos.`);

    const estatisticas = estatisticasAteAgora();
    await finalizarBuscaAsync(buscaId, estatisticas);
    progresso.terminarBusca();
    await salvarSnapshot();
    return estatisticas;
  } catch (error) {
    if (error instanceof BuscaCancelada) {
      // Pedido do usuário, não falha da busca: fica como cancelada, com a mensagem própria. O que já foi salvo fica
      progresso.cancelarBusca();
      await salvarSnapshot();
      await finalizarBuscaAsync(buscaId, estatisticasAteAgora(MENSAGEM_BUSCA_CANCELADA), true);
      // Mensagem em erroDetalhes do job: a rota de progresso a reconhece como cancelada
      await new JobRepository().registrarErro(jobId, JobPhase.BUSCA, MENSAGEM_BUSCA_CANCELADA);
      console.log(`⏹️ [BUSCA ${jobId}] Busca cancelada pelo usuário.`);
      throw error;
    }
    console.error('Erro na busca manual:', error);
    progresso.terminarBusca(true);
    await salvarSnapshot();
    // Busca que falhou não gasta o limite semanal
    await finalizarBuscaAsync(buscaId, { novos: 0, jaExistentes, descartados: 0, comErro: 0, mensagem: (error as Error).message }, true);
    throw error;
  } finally {
    // Último lote de logs da busca: sai antes de devolver o resultado ao worker
    await pipelineLogger.descarregar();
  }
}
