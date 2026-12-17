import type { DecisaoCurtoCircuito } from '../tipos';

/**
 * Fase 2 - Regra 3: Análise Heurística de URL (Allowlist / Blocklist) em O(1).
 * Avalia exclusivamente a string da URL antes de qualquer conexão TCP/TLS.
 */

const EXTENSOES_BLOQUEADAS =
  /\.(?:jpg|jpeg|png|gif|webp|svg|ico|bmp|mp3|mp4|avi|mov|wmv|flv|css|js|mjs|map|woff|woff2|ttf|eot|exe|dmg|apk|iso|rar|7z|tar|gz|xlsx|xls|csv|pptx|ppt)(?:$|[?#])/i;

const SEGMENTOS_CAMINHO_BLOQUEADOS =
  /\/(?:noticias?|imprensa|sala-de-imprensa|assessoria|registros|blog|galeria|fotos|videos|eventos|agenda|ouvidoria|fale-conosco|contato|quem-somos|quem-e-quem|composicao|equipe|servidores|folha-de-pagamento|receitas-e-despesas|convenios-e-transferencias|licitacoes-e-contratos|acoes-e-programas\/programas-financiados|assuntos\/editais-e-resultados-capes|licitacoes\/pregao|pregao-eletronico|atas-de-registro|contratos-firmados|centrais-de-conteudo\/revista|modelos-de-documentos|search\?(?:[^#]*&)?(?:origem=termos|searchabletext=)|login|wp-login|wp-admin|feed\/comments|tag\/|author\/)(?:\/|$|[?#]|[-_&])/i;

const SEGMENTO_INSTITUCIONAL_PURO = /\/institucional(?:\/|$|[?#])/i;

const ARQUIVO_POS_CERTAME_NA_URL =
  /(?:^|[/_-])(?:resultado[-_]?final|resultado[-_]?preliminar|termo[-_]?de[-_]?homologacao|ata[-_]?de[-_]?julgamento|ata[-_]?registro[-_]?precos|extrato[-_]?de[-_]?contrato|lista[-_]?aprovados|errata[-_]?\d*|gabarito)(?:[/_.-]|$)/i;

const SEGMENTOS_ALLOWLIST_FORTE =
  /\/(?:editais?|chamadas?|chamamentos?|chamadas-publicas|chamadas-abertas|fomento|selecoes|oportunidades|financiamento|bolsas)(?:\/|$|[._-])/i;

export interface ResultadoHeuristicaUrl {
  decisao: DecisaoCurtoCircuito;
  bonusScoreUrl: number;
  apontaParaPdf: boolean;
}

export function avaliarUrlHeuristica(urlCanonica: string): ResultadoHeuristicaUrl {
  if (!/^https?:\/\//i.test(urlCanonica)) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase2_frontier',
        regra: 'R3_PROTOCOLO_INVALIDO',
        motivo: 'Protocolo não-HTTP(S)',
      },
      bonusScoreUrl: 0,
      apontaParaPdf: false,
    };
  }

  if (EXTENSOES_BLOQUEADAS.test(urlCanonica)) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase2_frontier',
        regra: 'R3_EXTENSAO_NAO_DOCUMENTAL',
        motivo: 'URL aponta para mídia, asset estático ou planilha',
      },
      bonusScoreUrl: 0,
      apontaParaPdf: false,
    };
  }

  let pathname = urlCanonica;
  try {
    const parsed = new URL(urlCanonica);
    pathname = `${parsed.pathname}${parsed.search}`;
    if (pathname === '' || pathname === '/') {
      return {
        decisao: {
          aprovado: false,
          faseCorte: 'fase2_frontier',
          regra: 'R3_URL_RAIZ_PORTAL',
          motivo: 'URL aponta para a homepage raiz do domínio, não para um edital',
        },
        bonusScoreUrl: 0,
        apontaParaPdf: false,
      };
    }
  } catch {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase2_frontier',
        regra: 'R3_URL_MALFORMADA',
        motivo: 'URL inválida',
      },
      bonusScoreUrl: 0,
      apontaParaPdf: false,
    };
  }

  const apontaParaPdf = /\.pdf(?:$|[?#])/i.test(pathname);
  const temCaminhoForte = SEGMENTOS_ALLOWLIST_FORTE.test(pathname);

  if (
    SEGMENTOS_CAMINHO_BLOQUEADOS.test(pathname) ||
    (SEGMENTO_INSTITUCIONAL_PURO.test(pathname) && !temCaminhoForte && !apontaParaPdf)
  ) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase2_frontier',
        regra: 'R3_URL_SEGMENTO_BLOQUEADO',
        motivo: `Segmento de ruído na URL (${pathname.slice(0, 80)})`,
      },
      bonusScoreUrl: 0,
      apontaParaPdf: false,
    };
  }

  if (ARQUIVO_POS_CERTAME_NA_URL.test(pathname)) {
    return {
      decisao: {
        aprovado: false,
        faseCorte: 'fase2_frontier',
        regra: 'R3_URL_ARQUIVO_POS_CERTAME',
        motivo: `Nome do recurso indica fase pós-certame/errata (${pathname.slice(-70)})`,
      },
      bonusScoreUrl: 0,
      apontaParaPdf: false,
    };
  }

  let bonusScoreUrl = 10;
  if (temCaminhoForte) bonusScoreUrl += 25;
  if (apontaParaPdf) bonusScoreUrl += 20;

  return {
    decisao: { aprovado: true, motivo: 'URL aprovada na heurística O(1)' },
    bonusScoreUrl,
    apontaParaPdf,
  };
}
