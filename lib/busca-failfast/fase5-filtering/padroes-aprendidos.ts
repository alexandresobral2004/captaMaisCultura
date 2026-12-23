/**
 * Padrões aprendidos na validação manual (tabela padroes_edital) aplicados ao documento do motor Fail-Fast.
 * Mesma regra do motor legado: só padrão que decide (modo 'aplicar', não semente) descarta; em 'observar'
 * apenas informa. Função pura: quem chama registra no funil.
 */
import type { PadraoAtivo } from '../../scraper/padroes/casar';
import { doMesmoOrgaoEDominio } from '../../scraper/padroes/casar';
import { avaliarCabecalho } from '../../scraper/padroes/documento';
import { normalizarOrgao } from '../../scraper/padroes/orgao';
import type { DecisaoCurtoCircuito } from '../tipos';

export interface ResultadoPadroesAprendidos {
  decisao: DecisaoCurtoCircuito;
  /** Texto para o funil quando um padrão em observar descartaria em aplicar. */
  observacao: string | null;
}

function dominioDe(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export function aplicarPadroesAprendidos(params: {
  url: string;
  orgao: string;
  texto: string;
  padroes: ReadonlyArray<PadraoAtivo>;
}): ResultadoPadroesAprendidos {
  const aprovado: DecisaoCurtoCircuito = { aprovado: true, motivo: 'Nenhum padrão aprendido vetou o documento' };
  if (params.padroes.length === 0) return { decisao: aprovado, observacao: null };

  const alvo = { url: params.url, orgao: normalizarOrgao(params.orgao), dominio: dominioDe(params.url) };
  const doGrupo = params.padroes.filter((p) => doMesmoOrgaoEDominio(p, alvo));
  if (doGrupo.length === 0) return { decisao: aprovado, observacao: null };

  const aplicar = avaliarCabecalho(doGrupo, params.texto, 'aplicar');
  if (aplicar.proibida) {
    const { padrao, palavra } = aplicar.proibida;
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase5_filtering',
        regra: 'R17_PADRAO_PALAVRA_PROIBIDA',
        motivo: `[PADRÃO] palavra proibida "${palavra}" no cabeçalho (padrão #${padrao.id})`,
      },
      observacao: null,
    };
  }

  const observar = avaliarCabecalho(doGrupo, params.texto, 'observar');
  const observacao = observar.proibida
    ? `[observar] palavra proibida "${observar.proibida.palavra}" no cabeçalho (padrão #${observar.proibida.padrao.id}); seria descartado em aplicar (só registro)`
    : null;
  return { decisao: aprovado, observacao };
}
