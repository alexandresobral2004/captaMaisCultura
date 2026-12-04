import { NextRequest, NextResponse } from 'next/server';
import { comparacaoSegura } from './scan-token';

export interface UsuarioLogado {
  id: string;
  nome: string;
  email: string;
  role: 'admin' | 'editor' | 'leitor';
  status: string;
}

// Chave para assinatura
// Em produção o segredo é obrigatório; o valor de desenvolvimento nunca vale lá
const SESSION_SECRET = (() => {
  const configurado = process.env.SESSION_SECRET;
  if (configurado) return configurado;
  if (process.env.NODE_ENV === 'production' && process.env.NEXT_PHASE !== 'phase-production-build') {
    throw new Error('SESSION_SECRET não definido: obrigatório em produção.');
  }
  return 'capta-mais-cultura-dev-only-secret';
})();

/**
 * Converte string para ArrayBuffer
 */
function encode(str: string): ArrayBuffer {
  return new TextEncoder().encode(str).buffer;
}

/**
 * Converte ArrayBuffer para base64url
 */
function bufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Converte base64url para ArrayBuffer
 */
function base64UrlToBuffer(base64url: string): ArrayBuffer {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Assina um payload gerando uma string no formato payloadBase64.assinatura (base64url)
 */
export const SESSAO_DURACAO_SEGUNDOS = 60 * 60 * 24;

export async function assinarToken(payload: string): Promise<string> {
  const payloadBase64 = bufferToBase64Url(encode(payload));
  const key = await crypto.subtle.importKey(
    'raw',
    encode(SESSION_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, encode(payloadBase64));
  const assinatura = bufferToBase64Url(signature);
  return `${payloadBase64}.${assinatura}`;
}

/**
 * Verifica a assinatura de um token e extrai o payload original
 */
export async function verificarToken(token: string): Promise<string | null> {
  const partes = token.split('.');
  if (partes.length !== 2) return null;

  const [payloadBase64, assinaturaFornecida] = partes;

  try {
    const key = await crypto.subtle.importKey(
      'raw',
      encode(SESSION_SECRET),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify']
    );
    
    const assinaturaEsperadaBuffer = await crypto.subtle.sign(
      'HMAC',
      key,
      encode(payloadBase64)
    );
    const assinaturaEsperada = bufferToBase64Url(assinaturaEsperadaBuffer);

    if (!comparacaoSegura(assinaturaFornecida, assinaturaEsperada)) {
      return null;
    }

    try {
      return new TextDecoder().decode(base64UrlToBuffer(payloadBase64));
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}

/**
 * Extrai os dados do usuário logado do cookie assinado
 */
export async function obterUsuarioLogado(request: NextRequest): Promise<UsuarioLogado | null> {
  const cookie = request.cookies.get('usuario_logado');
  
  if (!cookie?.value) {
    return null;
  }

  try {
    const payloadOriginal = await verificarToken(cookie.value);
    if (!payloadOriginal) {
      return null;
    }
    const { exp, ...usuario } = JSON.parse(payloadOriginal) as UsuarioLogado & { exp?: number };
    // Token sem validade (emitido antes desta regra) ou vencido não vale
    if (typeof exp !== 'number' || exp * 1000 < Date.now()) {
      return null;
    }
    return usuario;
  } catch {
    return null;
  }
}

/**
 * Verifica se o usuário tem um dos papéis pedidos. 401 sem sessão, 403 com sessão de outro papel.
 */
async function verificarPapeis(
  request: NextRequest,
  papeis: UsuarioLogado['role'][],
): Promise<{ ok: true; usuario: UsuarioLogado } | { ok: false; response: NextResponse }> {
  const usuario = await obterUsuarioLogado(request);

  if (!usuario) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Não autenticado' },
        { status: 401 }
      ),
    };
  }

  if (!papeis.includes(usuario.role)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: papeis.length === 1 ? 'Acesso restrito a administradores' : 'Acesso restrito a administradores e editores' },
        { status: 403 }
      ),
    };
  }

  return { ok: true, usuario };
}

/**
 * Verifica se o usuário é admin. Retorna null se não for.
 */
export async function verificarAdmin(request: NextRequest): Promise<{ ok: true; usuario: UsuarioLogado } | { ok: false; response: NextResponse }> {
  return verificarPapeis(request, ['admin']);
}

/**
 * Admin ou editor (o leitor só vê). Usado na validação manual de edital.
 */
export async function verificarAdminOuEditor(request: NextRequest): Promise<{ ok: true; usuario: UsuarioLogado } | { ok: false; response: NextResponse }> {
  return verificarPapeis(request, ['admin', 'editor']);
}
