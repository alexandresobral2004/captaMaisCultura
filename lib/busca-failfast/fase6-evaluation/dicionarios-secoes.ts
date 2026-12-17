import { loadBlacklist, loadCultura, loadWhitelist } from '../../scraper/filtros/loaders';
import { AutomatoAhoCorasick, type PadraoAhoCorasick } from './aho-corasick';

/**
 * Dicionário unificado para o Autômato Aho-Corasick da Fase 6:
 * - Seções normativas obrigatórias de um edital brasileiro (Regra 11)
 * - Termos dos eixos Cultura e Pesquisa/TI carregados dos filtros ativos do CaptaMais
 * - Marcadores negativos/veto de primeira página
 */

export type CategoriaDicionarioEdital =
  | 'SEC_IDENTIFICACAO'
  | 'SEC_OBJETO'
  | 'SEC_INSCRICAO'
  | 'SEC_CRONOGRAMA'
  | 'SEC_RECURSOS'
  | 'SEC_ELEGIBILIDADE'
  | 'SEC_SELECAO'
  | 'EIXO_CULTURA'
  | 'EIXO_TI_TECNOLOGIA'
  | 'EIXO_TI_INSTITUCIONAL'
  | 'PENALIDADE_CULTURA_EXCLUIR'
  | 'PENALIDADE_TI_BLACKLIST';

const SECOES_NORMATIVAS: ReadonlyArray<{ categoria: CategoriaDicionarioEdital; termos: string[] }> = [
  {
    categoria: 'SEC_IDENTIFICACAO',
    termos: [
      'edital n',
      'edital de chamamento',
      'edital de selecao',
      'chamada publica',
      'chamamento publico',
      'selecao publica',
      'processo seletivo',
      'termo de fomento',
      'premio cultural',
    ],
  },
  {
    categoria: 'SEC_OBJETO',
    termos: [
      'do objeto',
      'objeto deste edital',
      'objeto da chamada',
      'objetivo deste edital',
      'dos objetivos',
      'da finalidade',
      'tem por objeto',
      'constitui objeto',
    ],
  },
  {
    categoria: 'SEC_INSCRICAO',
    termos: [
      'das inscricoes',
      'periodo de inscricao',
      'inscricoes abertas',
      'submissao de propostas',
      'envio de propostas',
      'apresentacao de propostas',
      'como se inscrever',
      'credenciamento',
    ],
  },
  {
    categoria: 'SEC_CRONOGRAMA',
    termos: [
      'do cronograma',
      'cronograma',
      'dos prazos',
      'calendario',
      'data limite',
      'prazo final',
      'encerramento das inscricoes',
    ],
  },
  {
    categoria: 'SEC_RECURSOS',
    termos: [
      'dos recursos financeiros',
      'recursos financeiros',
      'dotacao orcamentaria',
      'valor global',
      'valor total',
      'valor maximo',
      'premiacao',
      'bolsas',
      'subvencao economica',
    ],
  },
  {
    categoria: 'SEC_ELEGIBILIDADE',
    termos: [
      'das condicoes de participacao',
      'condicoes de participacao',
      'quem pode participar',
      'da elegibilidade',
      'elegibilidade',
      'dos proponentes',
      'da habilitacao',
      'publico-alvo',
    ],
  },
  {
    categoria: 'SEC_SELECAO',
    termos: [
      'dos criterios de avaliacao',
      'criterios de avaliacao',
      'criterios de selecao',
      'da selecao',
      'do julgamento',
      'comissao de selecao',
      'comissao julgadora',
      'etapas de selecao',
    ],
  },
];

export function criarAutomatoEditalCaptaMais(): AutomatoAhoCorasick<CategoriaDicionarioEdital> {
  const padroes: Array<PadraoAhoCorasick<CategoriaDicionarioEdital>> = [];

  for (const grupo of SECOES_NORMATIVAS) {
    for (const termo of grupo.termos) {
      padroes.push({ termo, categoria: grupo.categoria });
    }
  }

  try {
    const cultura = loadCultura();
    for (const termo of cultura.termos) {
      if (termo.trim().length >= 3) {
        padroes.push({ termo, categoria: 'EIXO_CULTURA' });
      }
    }
    for (const termo of cultura.excluir) {
      if (termo.trim().length >= 3) {
        padroes.push({ termo, categoria: 'PENALIDADE_CULTURA_EXCLUIR' });
      }
    }
  } catch {
    // Em testes unitários isolados sem disco, segue com dicionário base
  }

  try {
    const whitelist = loadWhitelist();
    for (const termo of whitelist.tecnologia) {
      if (termo.trim().length >= 2) {
        padroes.push({ termo, categoria: 'EIXO_TI_TECNOLOGIA' });
      }
    }
    for (const termo of whitelist.contexto_institucional) {
      if (termo.trim().length >= 3) {
        padroes.push({ termo, categoria: 'EIXO_TI_INSTITUCIONAL' });
      }
    }
  } catch {
    // Fallback gracioso
  }

  try {
    const blacklist = loadBlacklist();
    for (const termo of blacklist.blacklist) {
      if (termo.trim().length >= 3) {
        padroes.push({ termo, categoria: 'PENALIDADE_TI_BLACKLIST' });
      }
    }
  } catch {
    // Fallback gracioso
  }

  return new AutomatoAhoCorasick(padroes);
}
