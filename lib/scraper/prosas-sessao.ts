import axios from 'axios';
import * as cheerio from 'cheerio';
import { lerConfiguracao, gravarConfiguracao } from '../config/configuracoes';
import { logger } from '../logger';

/**
 * Sessão de login no Prosas (formulário Rails), compartilhada pelo motor Padrão
 * (prosas-scraper.ts) e pelo motor Fail-Fast (conector-prosas-capta.ts).
 * Usa PROSAS_EMAIL / PROSAS_PASSWORD do .env.local.
 */

const CHAVE_SESSAO = 'prosas.sessao';

/**
 * Carrega a sessão salva, se existir e não estiver expirada.
 * Sessões expiram após 8 horas.
 */
export async function carregarSessaoSalva(): Promise<string[] | null> {
  try {
    const session = await lerConfiguracao<any>(CHAVE_SESSAO);
    if (!session) return null;

    // Validar timestamp da sessão
    if (session.dataGeracao) {
      const agora = Date.now();
      const dataSessao = new Date(session.dataGeracao).getTime();
      const idadeMinutos = (agora - dataSessao) / 1000 / 60;
      const expiracaoMinutos = 8 * 60; // 8 horas

      console.log(`📋 [PROSAS] Sessão tem ${idadeMinutos.toFixed(1)} minutos (expira em ${expiracaoMinutos} min)`);

      if (idadeMinutos > expiracaoMinutos) {
        console.warn(`⚠️ [PROSAS] Sessão expirada! Removendo sessão obsoleta...`);
        await gravarConfiguracao(CHAVE_SESSAO, null);
        return null;
      }
    }

    if (session.cookies && Array.isArray(session.cookies)) {
      console.log(`✅ [PROSAS] Sessão válida carregada (${session.cookies.length} cookies)`);
      return session.cookies;
    }
  } catch (e) {
    console.error('Erro ao ler sessão Prosas:', e);
  }
  return null;
}

/**
 * Salva a sessão no banco para reutilização.
 */
async function salvarSessao(cookies: string[]): Promise<void> {
  await gravarConfiguracao(CHAVE_SESSAO, { cookies, dataGeracao: new Date().toISOString() });
}

/**
 * Realiza o login na plataforma Prosas simulando o formulário web.
 */
export async function realizarLoginProsas(): Promise<string[]> {
  const email = process.env.PROSAS_EMAIL;
  const password = process.env.PROSAS_PASSWORD;

  if (!email || !password) {
    throw new Error('Credenciais do Prosas (PROSAS_EMAIL, PROSAS_PASSWORD) não encontradas no .env.local');
  }

  console.log('🔑 [PROSAS] Iniciando fluxo de autenticação por formulário...');
  
  // 1. Acessa a página de login para obter cookies iniciais (ex: CSRF, sessão)
  const loginPageResponse = await axios.get('https://prosas.com.br/users/sign_in');
  let cookies = loginPageResponse.headers['set-cookie'] || [];
  
  // Extrai o authenticity_token (CSRF) se existir no HTML
  const $ = cheerio.load(loginPageResponse.data);
  const authenticityToken = $('meta[name="csrf-token"]').attr('content');

  // Prepara o formulário de login (pode variar se a rota de login exata for outra)
  // De acordo com a estrutura Rails/Prosas
  const formData = new URLSearchParams();
  formData.append('user[email]', email);
  formData.append('user[password]', password);
  formData.append('commit', 'Entrar');
  if (authenticityToken) {
    formData.append('authenticity_token', authenticityToken);
  }

  // 2. Envia o POST de login
  try {
    const authResponse = await axios.post('https://prosas.com.br/users/sign_in', formData.toString(), {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Cookie': cookies.join('; '),
        'Origin': 'https://prosas.com.br',
        'Referer': 'https://prosas.com.br/login',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
      },
      maxRedirects: 0, // Impede o axios de seguir o redirect 302 logo após o login para podermos pegar os cookies de autorização
      validateStatus: (status) => status >= 200 && status < 400
    });

    const newCookies = authResponse.headers['set-cookie'];
    if (newCookies) {
      cookies = [...cookies, ...newCookies];
    }
    
    await salvarSessao(cookies);
    console.log('✅ [PROSAS] Login realizado com sucesso. Sessão armazenada.');
    return cookies;

  } catch (error: any) {
    // Axios lança erro se o status for fora do range validateStatus
    // Um 302 Redirect após login geralmente significa sucesso em aplicações Rails
    if (error.response && [301, 302].includes(error.response.status)) {
       const newCookies = error.response.headers['set-cookie'];
       if (newCookies) {
         cookies = [...cookies, ...newCookies];
       }
       await salvarSessao(cookies);
       console.log('✅ [PROSAS] Login realizado com sucesso (Redirect detectado). Sessão armazenada.');
       return cookies;
    }

    const errorMsg = `Falha no login do Prosas: ${error.message}`;
    console.error(`❌ ${errorMsg}`);

    await logger.logError(
      errorMsg,
      'autenticacao_prosas',
      'retry',
      {
        status: error.response?.status,
        statusText: error.response?.statusText,
        hasEmail: !!email,
      }
    );

    throw new Error(errorMsg);
  }
}

/**
 * Retorna cookies de sessão válidos: reutiliza a sessão salva ou faz login com as credenciais.
 * Retorna null se não houver credenciais ou se o login falhar (não lança exceção).
 */
export async function obterSessaoProsas(): Promise<string[] | null> {
  if (!process.env.PROSAS_EMAIL || !process.env.PROSAS_PASSWORD) return null;
  const salva = await carregarSessaoSalva();
  if (salva) return salva;
  try {
    return await realizarLoginProsas();
  } catch {
    return null;
  }
}
