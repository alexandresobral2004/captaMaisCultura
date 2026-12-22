import { createHash, randomBytes } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  buscarChaveApiPorHash,
  registrarUsoChaveApi,
  type ChaveApiLinha,
} from '../database/repositories/chave-api.repository';
import { rateLimit, rateLimitPorChave, handleRateLimitResponse } from './middleware/rate-limit';
import { errorResponse } from './responses';

export const PREFIXO_CHAVE_API = 'capta_live_';
const INTERVALO_USO_MS = 60_000;
const LIMITE_REQUISICOES_API = { limit: 60, windowMs: 60_000 };
const LIMITE_FALHAS_API = { limit: 20, windowMs: 60_000 };

export function gerarChaveApi(): string {
  return PREFIXO_CHAVE_API + randomBytes(32).toString('base64url');
}

export function gerarSegredoWebhook(): string {
  return randomBytes(32).toString('hex');
}

export function hashChaveApi(chave: string): string {
  return createHash('sha256').update(chave).digest('hex');
}

/** Lê a chave só de headers (X-API-Key ou Authorization: Bearer). Nunca da URL: ela cai em logs. */
export function extrairChaveApiDosHeaders(headers: Headers): string | null {
  const auth = headers.get('Authorization');
  const bearer = auth?.startsWith('Bearer ') ? auth.substring(7).trim() : '';
  return bearer || headers.get('X-API-Key');
}

/** Chave ativa e não revogada, ou null. Atualiza ultimoUsoEm no máximo uma vez por minuto. */
export async function autenticarChaveApi(request: NextRequest): Promise<ChaveApiLinha | null> {
  const chave = extrairChaveApiDosHeaders(request.headers);
  if (!chave?.startsWith(PREFIXO_CHAVE_API)) return null;

  const registro = await buscarChaveApiPorHash(hashChaveApi(chave));
  if (!registro || !registro.ativa || registro.revogadaEm) return null;

  const agora = Date.now();
  if (!registro.ultimoUsoEm || agora - Date.parse(registro.ultimoUsoEm) >= INTERVALO_USO_MS) {
    await registrarUsoChaveApi(registro.id, new Date(agora).toISOString()).catch(() => {});
  }
  return registro;
}

/** Resposta de bloqueio (401 ou 429) para a API pública, ou null quando a requisição pode seguir. */
export async function bloqueioApiPublica(request: NextRequest): Promise<NextResponse | null> {
  const chave = await autenticarChaveApi(request);
  if (!chave) {
    // Falhas por IP: impede varredura de chaves e consulta ao banco sem limite
    const falhas = await rateLimit(request, 'api-publica-falha', LIMITE_FALHAS_API);
    if (!falhas.success) return handleRateLimitResponse(falhas.resetTime);
    return NextResponse.json(errorResponse('UNAUTHORIZED', 'Chave de API inválida ou ausente'), { status: 401 });
  }
  const limite = await rateLimitPorChave(chave.id, 'api-publica', LIMITE_REQUISICOES_API);
  if (!limite.success) return handleRateLimitResponse(limite.resetTime);
  return null;
}

/** Campos de gestão de uma chave. Nunca inclui hash nem segredo. */
export function paraChaveApiPublica(linha: ChaveApiLinha) {
  return {
    id: linha.id,
    nome: linha.nome,
    prefixo: linha.prefixo,
    ativa: Boolean(linha.ativa),
    webhookUrl: linha.webhookUrl,
    criadaEm: linha.criadaEm,
    ultimoUsoEm: linha.ultimoUsoEm,
    revogadaEm: linha.revogadaEm,
  };
}
