import { createHmac } from 'crypto';
import {
  listarChavesApiComWebhook,
  type ChaveApiLinha,
} from '../database/repositories/chave-api.repository';
import type { editais } from '../database/schema';
import { editalPublicoVisivel, paraEditalPublico } from './edital-publico';
import { erroWebhookUrl, urlResolvePraRedePublica } from './webhook-url';

const TIMEOUT_MS = 5000;
const TENTATIVAS = 2;

/**
 * HMAC-SHA256 de `${timestamp}.${corpo}`, em hex. O recebedor confere X-Capta-Signature com o mesmo segredo
 * e deve recusar X-Capta-Timestamp (segundos) antigo, para impedir replay.
 */
export function assinarCorpoWebhook(corpo: string, segredo: string, timestamp: string): string {
  return createHmac('sha256', segredo).update(`${timestamp}.${corpo}`).digest('hex');
}

async function entregar(chave: ChaveApiLinha, corpo: string): Promise<void> {
  const url = chave.webhookUrl;
  const segredo = chave.webhookSegredo;
  if (!url || !segredo || erroWebhookUrl(url) || !(await urlResolvePraRedePublica(url))) return;

  for (let tentativa = 1; tentativa <= TENTATIVAS; tentativa++) {
    try {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const assinatura = assinarCorpoWebhook(corpo, segredo, timestamp);
      const resposta = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Capta-Timestamp': timestamp,
          'X-Capta-Signature': assinatura,
        },
        body: corpo,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (resposta.ok) return;
    } catch {
      // tenta de novo na próxima volta
    }
  }
  console.warn(`[WEBHOOK] Entrega de edital.novo falhou para o sistema "${chave.nome}"`);
}

/**
 * Avisa os sistemas com webhook sobre um edital novo e válido.
 * Fire-and-forget: não espera a entrega, nunca lança e não atrasa o pipeline de busca.
 */
export function dispararWebhooksEditalNovo(linha: typeof editais.$inferSelect): void {
  void (async () => {
    if (!editalPublicoVisivel(linha)) return;
    const chaves = await listarChavesApiComWebhook();
    if (chaves.length === 0) return;

    const corpo = JSON.stringify({ evento: 'edital.novo', edital: paraEditalPublico(linha) });
    await Promise.allSettled(chaves.map((chave) => entregar(chave, corpo)));
  })().catch((erro) => {
    console.error('[WEBHOOK] Erro ao disparar edital.novo:', erro instanceof Error ? erro.message : erro);
  });
}
