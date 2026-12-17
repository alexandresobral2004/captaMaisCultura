import { z } from 'zod';
import { validarRegexSegura } from '../../scraper/padroes/regex-segura';
import type { DecisaoCurtoCircuito } from '../tipos';
import regrasPadraoJson from './regras-yara.json';

/**
 * Fase 5 - Regra 10: Motor Declarativo inspirado em YARA para triagem de assinatura
 * binária, faixa de tamanho e vetos de cabeçalho em O(n) sobre janela curta.
 */

const RegraYaraSchema = z.object({
  id: z.string().min(1),
  descricao: z.string(),
  acao: z.enum(['exigir_formato', 'vetar']),
  formatoAlvo: z.enum(['pdf', 'html', 'qualquer']).optional().default('qualquer'),
  janelaTextoChars: z.number().int().min(0).default(4000),
  magicBytesAscii: z.string().optional(),
  tamanhoMinBytes: z.number().int().min(0).optional(),
  tamanhoMaxBytes: z.number().int().min(1).optional(),
  padroesLiteral: z.array(z.string()).optional().default([]),
  padroesRegex: z.array(z.string()).optional().default([]),
  excecoesLiteral: z.array(z.string()).optional().default([]),
});

const ConjuntoRegrasYaraSchema = z.object({
  versao: z.string(),
  regras: z.array(RegraYaraSchema),
});

export type RegraYaraDeclarativa = z.infer<typeof RegraYaraSchema>;

interface RegraYaraCompilada extends RegraYaraDeclarativa {
  literaisNorm: string[];
  excecoesNorm: string[];
  regexesCompiladas: RegExp[];
}

function normalizarSemAcento(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export interface EntradaAvaliacaoYara {
  formato: 'pdf' | 'html';
  texto: string;
  bufferPdf?: Buffer;
  tamanhoBytes: number;
}

export class MotorRegrasYara {
  private readonly regras: RegraYaraCompilada[];

  constructor(fonteJson: unknown = regrasPadraoJson) {
    const validado = ConjuntoRegrasYaraSchema.parse(fonteJson);
    this.regras = validado.regras.map((r) => {
      const regexesCompiladas: RegExp[] = [];
      for (const padrao of r.padroesRegex) {
        const res = validarRegexSegura(padrao);
        if (!res.ok) {
          throw new Error(`Regra YARA ${r.id} possui regex insegura: ${res.motivo}`);
        }
        regexesCompiladas.push(new RegExp(padrao, 'i'));
      }
      return {
        ...r,
        literaisNorm: r.padroesLiteral.map(normalizarSemAcento),
        excecoesNorm: r.excecoesLiteral.map(normalizarSemAcento),
        regexesCompiladas,
      };
    });
  }

  avaliar(entrada: EntradaAvaliacaoYara): DecisaoCurtoCircuito {
    for (const regra of this.regras) {
      if (regra.formatoAlvo !== 'qualquer' && regra.formatoAlvo !== entrada.formato) {
        continue;
      }

      if (regra.acao === 'exigir_formato') {
        if (
          regra.tamanhoMinBytes !== undefined &&
          entrada.tamanhoBytes > 0 &&
          entrada.tamanhoBytes < regra.tamanhoMinBytes
        ) {
          return {
            aprovado: false,
            faseCorte: 'fase5_filtering',
            regra: regra.id,
            motivo: `${regra.descricao} (tamanho ${entrada.tamanhoBytes}B < ${regra.tamanhoMinBytes}B)`,
          };
        }
        if (
          regra.tamanhoMaxBytes !== undefined &&
          entrada.tamanhoBytes > regra.tamanhoMaxBytes
        ) {
          return {
            aprovado: false,
            faseCorte: 'fase5_filtering',
            regra: regra.id,
            motivo: `${regra.descricao} (tamanho ${entrada.tamanhoBytes}B > ${regra.tamanhoMaxBytes}B)`,
          };
        }
        if (regra.magicBytesAscii && entrada.bufferPdf) {
          const prefixo = entrada.bufferPdf
            .subarray(0, Math.min(entrada.bufferPdf.length, 24))
            .toString('latin1');
          if (!prefixo.includes(regra.magicBytesAscii)) {
            return {
              aprovado: false,
              faseCorte: 'fase5_filtering',
              regra: regra.id,
              motivo: `Assinatura mágica ${regra.magicBytesAscii} ausente no binário`,
            };
          }
        }
        continue;
      }

      // Ação 'vetar'
      const fatia =
        regra.janelaTextoChars > 0
          ? entrada.texto.slice(0, regra.janelaTextoChars)
          : entrada.texto;
      const fatiaNorm = normalizarSemAcento(fatia);

      const temExcecao = regra.excecoesNorm.some((exc) => fatiaNorm.includes(exc));
      if (temExcecao) continue;

      const literalCasado = regra.literaisNorm.find((lit) => fatiaNorm.includes(lit));
      if (literalCasado) {
        return {
          aprovado: false,
          faseCorte: 'fase5_filtering',
          regra: regra.id,
          motivo: `${regra.descricao}: termo "${literalCasado}" detectado no cabeçalho`,
        };
      }

      const regexCasada = regra.regexesCompiladas.find((rx) => rx.test(fatia));
      if (regexCasada) {
        return {
          aprovado: false,
          faseCorte: 'fase5_filtering',
          regra: regra.id,
          motivo: `${regra.descricao}: padrão ${regexCasada.source} detectado`,
        };
      }
    }

    return { aprovado: true, motivo: 'Aprovado no motor declarativo YARA' };
  }
}
