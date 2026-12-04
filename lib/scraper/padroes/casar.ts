/**
 * Reconhecimento: quais padrões ativos casam uma URL de um órgão e domínio. Função pura: sem I/O.
 * Só informa. Quem chama registra no funil e nunca usa isto para decidir.
 */
import { validarRegexSegura } from './regex-segura';
import type { ModoPadrao, OrigemPadrao } from './tipos';
import type { RegrasAvaliadas } from './avaliador';

export interface PadraoAtivo {
  id: number;
  origem: OrigemPadrao;
  modo: ModoPadrao;
  /** Acertos validados (métrica). Usado para decidir se o padrão pode dispensar o Jev. */
  acertos: number;
  orgao: string;
  dominio: string;
  regras: RegrasAvaliadas;
}

/**
 * Só um padrão em `aplicar` e não semente muda a decisão. Semente só registra (regra do usuário),
 * mesmo promovida. Função pura.
 */
export function padraoDecide(padrao: PadraoAtivo): boolean {
  return padrao.modo === 'aplicar' && padrao.origem !== 'semente';
}

/** `www.` não diferencia o domínio para casar padrão (o gerador já ignora `www.` na regex). */
function semWww(dominio: string): string {
  return dominio.replace(/^www\./, '');
}

export interface AlvoReconhecimento {
  url: string;
  orgao: string;
  dominio: string;
}

/** Padrões ativos do mesmo órgão e domínio cuja regra de URL casa a URL. Regex inválida nunca casa. */
/** Padrão do mesmo órgão e domínio (sem olhar a URL). Função pura. */
export function doMesmoOrgaoEDominio(p: PadraoAtivo, alvo: Pick<AlvoReconhecimento, 'orgao' | 'dominio'>): boolean {
  return p.orgao === alvo.orgao && semWww(p.dominio) === semWww(alvo.dominio);
}

export function casarPadroes(alvo: AlvoReconhecimento, padroesAtivos: PadraoAtivo[]): PadraoAtivo[] {
  return padroesAtivos.filter((p) => {
    if (!doMesmoOrgaoEDominio(p, alvo)) return false;
    if (p.regras.regexUrl === null) return false;
    const checagem = validarRegexSegura(p.regras.regexUrl);
    return checagem.ok && checagem.regex.test(alvo.url);
  });
}
