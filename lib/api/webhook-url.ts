import { lookup } from 'dns/promises';

// IPv4 loopback/privado/link-local/CGNAT e IPv6 loopback/ULA/link-local/IPv4-mapeado (::ffff:)
const ENDERECO_PRIVADO = /^(127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.|::1$|::$|::ffff:|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/;

export function enderecoPrivado(endereco: string): boolean {
  return ENDERECO_PRIVADO.test(endereco.replace(/^\[|\]$/g, '').toLowerCase());
}

/**
 * Motivo pelo qual a URL não serve de webhook, ou null se serve.
 * Confere só o texto do host; no envio, `urlResolvePraRedePublica` valida também os IPs do DNS.
 */
export function erroWebhookUrl(texto: string): string | null {
  let url: URL;
  try {
    url = new URL(texto);
  } catch {
    return 'URL do webhook inválida';
  }
  const httpPermitido = process.env.NODE_ENV !== 'production';
  if (url.protocol !== 'https:' && !(httpPermitido && url.protocol === 'http:')) {
    return 'Webhook deve usar https';
  }
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || enderecoPrivado(host)) {
    return 'Webhook não pode apontar para endereço local ou privado';
  }
  return null;
}

/** Resolve o host e exige que todos os IPs sejam públicos (barra DNS apontando para rede interna). Falha de DNS = recusa. */
export async function urlResolvePraRedePublica(texto: string): Promise<boolean> {
  try {
    const enderecos = await lookup(new URL(texto).hostname, { all: true });
    return enderecos.length > 0 && enderecos.every((e) => !enderecoPrivado(e.address));
  } catch {
    return false;
  }
}
