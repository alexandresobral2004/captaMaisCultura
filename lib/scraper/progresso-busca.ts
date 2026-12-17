import { SCORE_MEDIO } from '../triagem/limiares';
import type { MotorBusca, ResumoFunilFailFast } from '../busca-failfast/tipos';

/**
 * Andamento da busca por novos editais. Cada busca tem o seu acumulador (criarAcumuladorBusca);
 * quem lê o andamento de fora (tela, outra réplica) lê o snapshot gravado no job, não a memória.
 */
export type EtapaBusca = 'ociosa' | 'coletando' | 'processando' | 'concluida' | 'erro' | 'cancelada';

/** Mensagem gravada quando o usuário para a busca. A tela e a rota de progresso a reconhecem por ela. */
export const MENSAGEM_BUSCA_CANCELADA = 'Cancelada pelo usuário';

export type SituacaoPortal = 'aguardando' | 'consultando' | 'concluido' | 'falhou';

export type NivelEvento = 'info' | 'ok' | 'erro';

/** Linha do log da busca, para acompanhar o andamento em cada portal. */
export interface EventoBusca {
  /** Momento em ISO. */
  hora: string;
  /** Portal ao qual o evento se refere; ausente para eventos da busca toda. */
  portal?: string;
  nivel: NivelEvento;
  mensagem: string;
}

/** Limite de linhas guardadas no progresso (o job grava esse snapshot). */
export const MAX_EVENTOS_LOG = 200;

export interface AndamentoPortal {
  nome: string;
  situacao: SituacaoPortal;
  /** Itens que o portal devolveu. */
  encontrados: number;
  /** Itens desse portal que viraram edital novo (útil, para revisar ou edital comum). */
  novos: number;
  jaExistiam: number;
  descartados: number;
  /** Tempo de consulta; null enquanto não terminou. */
  segundos: number | null;
  erro: string | null;
}

export interface ProgressoBusca {
  etapa: EtapaBusca;
  /** Itens encontrados nos portais que serão verificados. */
  total: number;
  /** Itens já verificados (novos, descartados ou que já existiam). */
  verificados: number;
  /** Itens novos que são edital de verdade (passaram pela triagem e pela leitura do documento). */
  saoEditais: number;
  /** Editais novos úteis: nota alta ou média e prontos para análise. */
  uteis: number;
  /** Editais novos em dúvida, para uma pessoa revisar. */
  paraRevisar: number;
  /** Itens que não eram edital. */
  descartados: number;
  /** Já estavam no sistema e não foram baixados de novo. */
  jaExistentes: number;
  atual: string | null;
  /** 0 a 100; null enquanto ainda não se sabe o total. */
  percentual: number | null;
  atualizadoEm: string;
  /*
   * Campos abaixo são opcionais: snapshots gravados antes desta versão não os têm.
   * A tela só mostra a tabela por portal quando `portais` existe.
   */
  /** Andamento de cada portal na coleta (e, depois, as contagens dos itens que vieram dele). */
  portais?: AndamentoPortal[];
  /** Portal em consulta agora, na coleta ("portal 12 de 51"). */
  portalAtual?: { indice: number; total: number } | null;
  /** Tempo restante estimado da etapa atual, em segundos; null quando ainda não há base para estimar. */
  estimativaSegundos?: number | null;
  /** Log da busca: eventos por portal e da etapa, do mais antigo para o mais novo. */
  log?: EventoBusca[];
  /** Motor utilizado na busca ('legado' padrão ou 'failfast' plugável). */
  motor?: MotorBusca;
  /** Telemetria em tempo real das 7 fases quando executada pelo motor Fail-Fast. */
  funilFailFast?: ResumoFunilFailFast;
}

const vazio = (): ProgressoBusca => ({
  etapa: 'ociosa', total: 0, verificados: 0, saoEditais: 0, uteis: 0, paraRevisar: 0,
  descartados: 0, jaExistentes: 0, atual: null, percentual: null, atualizadoEm: new Date().toISOString(),
});

/** Progresso de uma busca que ainda não começou (ou não existe). */
export const progressoInicial = vazio;

/** Mínimo de itens verificados para estimar o processamento: antes disso o ritmo ainda é um chute. */
const MINIMO_ITENS_PARA_ESTIMAR = 3;

function comPercentual(p: ProgressoBusca): ProgressoBusca {
  const percentual = p.etapa === 'concluida' ? 100 : p.etapa === 'processando' && p.total > 0 ? Math.min(99, Math.round((p.verificados / p.total) * 100)) : null;
  return { ...p, percentual, atualizadoEm: new Date().toISOString() };
}

export type ResultadoItem = 'ja_existia' | 'descartado' | 'edital_util' | 'edital_revisar' | 'edital';

export interface AcumuladorBusca {
  ler(): ProgressoBusca;
  comecarColeta(): void;
  definirPortais(nomes: string[]): void;
  iniciarPortal(nome: string): void;
  concluirPortal(nome: string, encontrados: number, segundos: number): void;
  falharPortal(nome: string, erro: string, segundos: number): void;
  comecarProcessamento(total: number): void;
  registrarItem(resultado: ResultadoItem, titulo?: string | null, portal?: string): void;
  terminarBusca(falhou?: boolean): void;
  cancelarBusca(): void;
  registrarEvento(mensagem: string, nivel?: NivelEvento, portal?: string): void;
}

/**
 * Contagem de uma busca. Cada execução cria o seu, então duas buscas nunca dividem números.
 * `agora` é o relógio em milissegundos; injetável para o teste da estimativa.
 */
export function criarAcumuladorBusca(agora: () => number = Date.now): AcumuladorBusca {
  let atual = vazio();
  // Início do processamento, para medir o ritmo dos itens
  let inicioProcessamento: number | null = null;

  /** Coleta: média dos portais já terminados × portais que faltam. Processamento: ritmo medido × itens que faltam. */
  const estimar = (p: ProgressoBusca): number | null => {
    if (p.etapa === 'coletando' && p.portais) {
      const terminados = p.portais.filter((x): x is AndamentoPortal & { segundos: number } =>
        (x.situacao === 'concluido' || x.situacao === 'falhou') && x.segundos !== null);
      if (terminados.length === 0) return null;
      const media = terminados.reduce((soma, x) => soma + x.segundos, 0) / terminados.length;
      const faltam = p.portais.length - terminados.length;
      return Math.round(media * Math.max(0, faltam));
    }
    if (p.etapa === 'processando' && inicioProcessamento !== null && p.verificados >= MINIMO_ITENS_PARA_ESTIMAR) {
      const decorridoSeg = (agora() - inicioProcessamento) / 1000;
      return Math.round((decorridoSeg / p.verificados) * Math.max(0, p.total - p.verificados));
    }
    return null;
  };

  /** Acrescenta uma linha ao log, mantendo só as últimas MAX_EVENTOS_LOG. */
  const comEvento = (p: ProgressoBusca, mensagem: string, nivel: NivelEvento = 'info', portal?: string): ProgressoBusca => {
    const evento: EventoBusca = { hora: new Date(agora()).toISOString(), mensagem, nivel, ...(portal !== undefined ? { portal } : {}) };
    return { ...p, log: [...(p.log ?? []), evento].slice(-MAX_EVENTOS_LOG) };
  };

  const gravar = (p: ProgressoBusca) => {
    const comPorcentagem = comPercentual(p);
    atual = { ...comPorcentagem, estimativaSegundos: estimar(comPorcentagem) };
  };

  /** Altera um portal pelo nome; nome desconhecido é ignorado (portal fora da lista não quebra a busca). */
  const alterarPortal = (nome: string, mudar: (portal: AndamentoPortal) => AndamentoPortal): AndamentoPortal[] | undefined =>
    atual.portais?.map((portal) => (portal.nome === nome ? mudar(portal) : portal));

  return {
    ler: () => ({ ...atual, portais: atual.portais?.map((portal) => ({ ...portal })), portalAtual: atual.portalAtual ? { ...atual.portalAtual } : atual.portalAtual, log: atual.log?.slice() }),
    comecarColeta: () => gravar(comEvento({ ...vazio(), etapa: 'coletando', log: [] }, 'Coleta iniciada nos portais')),
    definirPortais(nomes) {
      const portais: AndamentoPortal[] = nomes.map((nome) => ({
        nome, situacao: 'aguardando', encontrados: 0, novos: 0, jaExistiam: 0, descartados: 0, segundos: null, erro: null,
      }));
      gravar(comEvento({ ...atual, portais }, `${nomes.length} portais na fila`));
    },
    iniciarPortal(nome) {
      const indice = (atual.portais ?? []).findIndex((portal) => portal.nome === nome);
      const total = atual.portais?.length ?? 0;
      gravar(comEvento({
        ...atual,
        portais: alterarPortal(nome, (portal) => ({ ...portal, situacao: 'consultando' })),
        portalAtual: indice >= 0 ? { indice: indice + 1, total } : atual.portalAtual,
      }, 'Consultando o portal', 'info', nome));
    },
    concluirPortal(nome, encontrados, segundos) {
      gravar(comEvento({ ...atual, portais: alterarPortal(nome, (portal) => ({ ...portal, situacao: 'concluido', encontrados, segundos, erro: null })) },
        `${encontrados} itens encontrados em ${segundos.toFixed(1)} s`, 'ok', nome));
    },
    falharPortal(nome, erro, segundos) {
      gravar(comEvento({ ...atual, portais: alterarPortal(nome, (portal) => ({ ...portal, situacao: 'falhou', erro, segundos })) },
        `Falhou: ${erro}`, 'erro', nome));
    },
    comecarProcessamento(total) {
      inicioProcessamento = agora();
      gravar(comEvento({ ...atual, etapa: 'processando', total, portalAtual: null }, `Coleta concluída: ${total} itens para verificar`));
    },
    registrarItem(resultado, titulo = null, portal) {
      const p = { ...atual, atual: titulo, verificados: atual.verificados + 1 };
      if (resultado === 'ja_existia') p.jaExistentes++;
      else if (resultado === 'descartado') p.descartados++;
      else {
        p.saoEditais++;
        if (resultado === 'edital_util') p.uteis++;
        if (resultado === 'edital_revisar') p.paraRevisar++;
      }
      if (portal !== undefined) {
        p.portais = alterarPortal(portal, (x) => {
          if (resultado === 'ja_existia') return { ...x, jaExistiam: x.jaExistiam + 1 };
          if (resultado === 'descartado') return { ...x, descartados: x.descartados + 1 };
          return { ...x, novos: x.novos + 1 };
        });
      }
      gravar(p);
    },
    terminarBusca: (falhou = false) => gravar(comEvento(
      { ...atual, etapa: falhou ? 'erro' : 'concluida', atual: null, portalAtual: null },
      falhou ? 'Busca terminou com erro' : 'Busca concluída', falhou ? 'erro' : 'ok')),
    cancelarBusca: () => gravar(comEvento({ ...atual, etapa: 'cancelada', atual: null, portalAtual: null }, 'Busca cancelada pelo usuário', 'erro')),
    registrarEvento: (mensagem, nivel = 'info', portal) => gravar(comEvento(atual, mensagem, nivel, portal)),
  };
}

// Compatibilidade: API antiga de módulo (usada só pelo teste progresso-busca.test.ts).
// Estado num acumulador do processo, sem globalThis. Código de produção usa criarAcumuladorBusca.
const acumuladorPadrao = criarAcumuladorBusca();
/** @deprecated Use criarAcumuladorBusca(). */
export const lerProgresso = () => acumuladorPadrao.ler();
/** @deprecated Use criarAcumuladorBusca(). */
export const comecarColeta = () => acumuladorPadrao.comecarColeta();
/** @deprecated Use criarAcumuladorBusca(). */
export const comecarProcessamento = (total: number) => acumuladorPadrao.comecarProcessamento(total);
/** @deprecated Use criarAcumuladorBusca(). */
export const registrarItem = (resultado: ResultadoItem, titulo: string | null = null) => acumuladorPadrao.registrarItem(resultado, titulo);
/** @deprecated Use criarAcumuladorBusca(). */
export const terminarBusca = (falhou = false) => acumuladorPadrao.terminarBusca(falhou);

/** Classifica um item novo já processado para a contagem da barra. */
export function resultadoDoItem(statusAnalise: string | undefined, score: number): ResultadoItem {
  if (statusAnalise === 'descartado') return 'descartado';
  if (statusAnalise === 'duvida') return 'edital_revisar';
  return score >= SCORE_MEDIO && statusAnalise !== 'sem_pdf' ? 'edital_util' : 'edital';
}
