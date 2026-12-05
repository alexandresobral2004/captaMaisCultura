import { prazoVarreduraEsgotado } from '../ai/orcamento-ia';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { Edital, isEditalExcluido } from '../db/editais-store';
import { triarEditalDoPortal, camposTriagemParaEdital } from '../triagem/scraper';
import { pipelineLogger } from './pipeline-logger';
import { getPortal, atualizarUltimoScan } from './config';
import {
  linkEhPaginaDeNoticia,
  linkEhPaginaNaoEdital,
  linkEhListagemDeChamadas,
  linkEhChamadaDaListagem,
} from './filtro-link-edital';

const DEFAULT_URLS = {
  finep: [
    'https://www.finep.gov.br/chamadas-publicas',
    'https://finep.gov.br/chamadas-publicas',
    'https://www.finep.gov.br'
  ],
  cnpq: [
    'https://www.gov.br/cnpq/pt-br/financiamento/chamadas-abertas',
    'https://cnpq.br/chamadas-publicas',
    'https://www.cnpq.br/chamadas-publicas'
  ],
  capes: [
    'https://www.gov.br/capes/pt-br/acesso-a-informacao/editais',
    'https://www.capes.gov.br/editais',
    'https://capes.gov.br/editais'
  ],
  mcti: [
    'https://antigo.mctic.gov.br/mctic/opencms/ciencia/SEPED/ciencias_humanas/EDITAIS_PUBLICACOES/Editais.html',
    'https://www.gov.br/mcti/pt-br/acompanhe-o-mcti/noticias'
  ]
};

function construirLinkAbsoluto(link: string, base: string): string {
  if (!link) {
    return base;
  }

  try {
    const trimmed = link.trim();
    if (!trimmed) {
      return base;
    }

    if (/^https?:\/\//i.test(trimmed)) {
      return trimmed;
    }

    const baseUrl = new URL(base);
    return new URL(trimmed, baseUrl).toString();
  } catch (erro) {
    console.warn(`   ⚠️ Não foi possível normalizar link relativo (${link}).`, erro instanceof Error ? erro.message : erro);
    return link;
  }
}

/**
 * FINEP - Fundação de Estudos e Projetos
 * URLs: lidas da configuração do banco (fallback para hardcoded)
 */
export async function buscarEditaisFinep(): Promise<Edital[]> {
  const editaisValidados: Edital[] = [];

  let urls: string[] = DEFAULT_URLS.finep;
  try {
    const portalConfig = await getPortal('finep');
    if (portalConfig && portalConfig.ativo) {
      urls = [portalConfig.urlBusca, ...(portalConfig.urlsFallback || [])];
    }
  } catch (error) {
    console.warn('   ⚠️ Erro ao buscar config do FINEP, usando URLs padrão');
  }

  try {
    console.log('\n🌐 [FINEP] Iniciando busca de editais...');
    pipelineLogger.logBusca(`FINEP: Iniciando busca`);

    let response = null;
    let urlUsada = '';

    // Tentar múltiplas URLs
    for (const url of urls) {
      if (prazoVarreduraEsgotado()) break;
      try {
        console.log(`   🔍 Tentando URL: ${url}`);
        response = await axios.get(url, {
          timeout: 10000,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9',
            'Cache-Control': 'no-cache'
          }
        });
        urlUsada = url;
        console.log(`   ✅ URL acessível: ${url}`);
        break;
      } catch (err) {
        console.log(`   ⚠️ URL indisponível: ${url}`);
        continue;
      }
    }

    if (!response) {
      console.warn('❌ Nenhuma URL do FINEP estava acessível');
      return [];
    }

    const $ = cheerio.load(response.data);
    const elementos = $('a[href*="edital"], a[href*="chamada"], .edital, .chamada').get();
    let rejeitados = 0;

    // Processar elementos sequencialmente (não paralelo)
    for (const elem of elementos) {
      const titulo = $(elem).text().trim();
      const link = $(elem).attr('href');

      if (!titulo || !link || titulo.length < 10) {
        continue;
      }

      if (linkEhPaginaDeNoticia(link)) continue;

      const idEdital = `finep-${Buffer.from(titulo).toString('base64').substring(0, 10)}`;
      const linkAbsoluto = link.startsWith('http') ? link : `https://www.finep.gov.br${link}`;

      if (await isEditalExcluido(idEdital, linkAbsoluto)) {
        console.log(`   ⏭️ [FINEP] Edital [${idEdital}] já está excluído no banco de dados. Pulando.`);
        continue;
      }

      const triagem = await triarEditalDoPortal('finep', {
        editalId: idEdital,
        titulo,
        descricao: '',
        orgao: 'FINEP',
      });

      if (!triagem.aceito) {
        rejeitados++;
        pipelineLogger.logResultado(idEdital, titulo, 'rejeitado', `Triagem (${triagem.etapa})`);
        continue;
      }

      try {
        const edital: Edital = {
          id: `finep-${Buffer.from(titulo).toString('base64').substring(0, 10)}`,
          titulo,
          orgao: 'FINEP',
          valor: 'A consultar',
          dataLimite: 'A consultar',
          status: 'Aberto',
          link: link.startsWith('http') ? link : `https://www.finep.gov.br${link}`,
          descricao: '',
          criadoEm: new Date().toISOString(),
          
          ...camposTriagemParaEdital(triagem),
        };

        editaisValidados.push(edital);
        console.log(`   ✅ [${editaisValidados.length}] ${titulo.substring(0, 50)}`);
        pipelineLogger.logResultado(idEdital, titulo, 'salvo', 'IA (OpenAI)');
      } catch (err) {
        console.warn(`   ⚠️ Erro ao processar edital FINEP: ${(err as Error).message}`);
        rejeitados++;
      }

      // Rate limiting
      await new Promise(res => setTimeout(res, 300));
    }

    console.log(`\n📊 [FINEP] Resultado: ${editaisValidados.length} válidos, ${rejeitados} rejeitados`);
    pipelineLogger.logBusca(`FINEP concluído: ${editaisValidados.length} válidos, ${rejeitados} rejeitados`);
    return editaisValidados;

   } catch (error) {
    const mensagem = error instanceof Error ? error.message : String(error);
    console.warn(`⚠️ [FINEP] Erro ao buscar editais: ${mensagem}`);
    console.log('   ℹ️ Retornando lista vazia (sem erro para não quebrar o fluxo)');
    return [];
  }
}

/**
 * Abre uma página de listagem do CNPq (ex.: "Chamadas em Análise") e devolve as chamadas que ela contém.
 * Links com texto de chamada viram candidatos; falha de rede devolve lista vazia.
 */
async function chamadasDaListagemCNPq(urlListagem: string): Promise<{ titulo: string; link: string }[]> {
  try {
    const resposta = await axios.get(urlListagem, { timeout: 10000, headers: { 'Accept-Language': 'pt-BR,pt;q=0.9' } });
    const $ = cheerio.load(resposta.data);
    const vistos = new Set<string>();
    const achados: { titulo: string; link: string }[] = [];
    $('a[href]').each((_, a) => {
      const texto = $(a).text().replace(/\s+/g, ' ').trim();
      const href = $(a).attr('href') || '';
      if (texto.length < 10 || !href) return;
      const absoluto = new URL(href, urlListagem).toString();
      if (!linkEhChamadaDaListagem(absoluto, texto) || vistos.has(absoluto)) return;
      vistos.add(absoluto);
      achados.push({ titulo: texto, link: absoluto });
    });
    return achados;
  } catch (err) {
    console.warn(`   ⚠️ [CNPq] Não consegui abrir a listagem ${urlListagem}: ${(err as Error).message}`);
    return [];
  }
}

/**
 * CNPq - Conselho Nacional de Desenvolvimento Científico e Tecnológico
 * URLs: lidas da configuração do banco (fallback para hardcoded)
 */
export async function buscarEditaisCNPq(): Promise<Edital[]> {
  const editaisValidados: Edital[] = [];

  let urls: string[] = DEFAULT_URLS.cnpq;
  try {
    const portalConfig = await getPortal('cnpq');
    if (portalConfig && portalConfig.ativo) {
      urls = [portalConfig.urlBusca, ...(portalConfig.urlsFallback || [])];
    }
  } catch (error) {
    console.warn('   ⚠️ Erro ao buscar config do CNPq, usando URLs padrão');
  }

  try {
    console.log('\n🌐 [CNPq] Iniciando busca de editais...');
    pipelineLogger.logBusca(`CNPq: Iniciando busca`);

    let response = null;
    let urlUsada = '';

    // Tentar múltiplas URLs
    for (const url of urls) {
      if (prazoVarreduraEsgotado()) break;
      try {
        console.log(`   🔍 Tentando URL: ${url}`);
        response = await axios.get(url, {
          timeout: 10000,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9',
            'Cache-Control': 'no-cache'
          }
        });
        urlUsada = url;
        console.log(`   ✅ URL acessível: ${url}`);
        break;
      } catch (err) {
        console.log(`   ⚠️ URL indisponível: ${url}`);
        continue;
      }
    }

    if (!response) {
      console.warn('❌ Nenhuma URL do CNPq estava acessível');
      return [];
    }

    const $ = cheerio.load(response.data);
    const elementos = $('a[href*="/pt-br/"], h2, h3, .chamada, [data-edital]').get();
    let rejeitados = 0;

    // Páginas de listagem (ex.: "Chamadas em Análise") são abertas e substituídas pelas chamadas que contêm
    const candidatos: { titulo: string; link?: string }[] = [];
    for (const elem of elementos) {
      const titulo = $(elem).text().trim();
      const link = $(elem).attr('href');

      if (!titulo || titulo.length < 10) continue;
      if (link && linkEhPaginaDeNoticia(link)) continue;
      if (link && linkEhPaginaNaoEdital(link, titulo)) {
        console.log(`   ⏭️ [CNPq] Página institucional/anexo ignorada: ${titulo.substring(0, 60)}`);
        continue;
      }
      if (link && linkEhListagemDeChamadas(link)) {
        const dentro = await chamadasDaListagemCNPq(link);
        console.log(`   📂 [CNPq] Listagem "${titulo.substring(0, 40)}": ${dentro.length} chamada(s) encontrada(s)`);
        candidatos.push(...dentro);
        continue;
      }
      candidatos.push({ titulo, link });
    }

    // Processar elementos sequencialmente (não paralelo)
    for (const { titulo, link } of candidatos) {
      const idEdital = `cnpq-${Buffer.from(titulo).toString('base64').substring(0, 10)}`;
      const urlCompleta = link && !link.startsWith('http')
        ? `https://www.gov.br${link}`
        : (link || 'https://www.gov.br/cnpq/pt-br/financiamento/chamadas-abertas');

      if (await isEditalExcluido(idEdital, urlCompleta)) {
        console.log(`   ⏭️ [CNPq] Edital [${idEdital}] já está excluído no banco de dados. Pulando.`);
        continue;
      }

      const triagem = await triarEditalDoPortal('cnpq', {
        editalId: idEdital,
        titulo,
        descricao: '',
        orgao: 'CNPq',
      });

      if (!triagem.aceito) {
        rejeitados++;
        pipelineLogger.logResultado(idEdital, titulo, 'rejeitado', `Triagem (${triagem.etapa})`);
        continue;
      }

      try {
        const edital: Edital = {
          id: `cnpq-${Buffer.from(titulo).toString('base64').substring(0, 10)}`,
          titulo,
          orgao: 'CNPq',
          valor: 'A consultar',
          dataLimite: 'A consultar',
          status: 'Aberto',
          link: urlCompleta,
          descricao: '',
          criadoEm: new Date().toISOString(),
          
          ...camposTriagemParaEdital(triagem),
        };

        editaisValidados.push(edital);
        console.log(`   ✅ [${editaisValidados.length}] ${titulo.substring(0, 50)}`);
        pipelineLogger.logResultado(idEdital, titulo, 'salvo', 'IA (OpenAI)');
      } catch (err) {
        console.warn(`   ⚠️ Erro ao processar edital CNPq: ${(err as Error).message}`);
        rejeitados++;
      }

      // Rate limiting
      await new Promise(res => setTimeout(res, 300));
    }

     console.log(`\n📊 [CNPq] Resultado: ${editaisValidados.length} válidos, ${rejeitados} rejeitados`);
     pipelineLogger.logBusca(`CNPq concluído: ${editaisValidados.length} válidos, ${rejeitados} rejeitados`);
     return editaisValidados;

   } catch (error) {
     const mensagem = error instanceof Error ? error.message : String(error);
     console.warn(`⚠️ [CNPq] Erro ao buscar editais: ${mensagem}`);
     console.log('   ℹ️ Retornando lista vazia (sem erro para não quebrar o fluxo)');
     return [];
   }
 }

/**
 * CAPES - Coordenação de Aperfeiçoamento de Pessoal de Nível Superior
 * URLs: lidas da configuração do banco (fallback para hardcoded)
 */
export async function buscarEditaisCapes(): Promise<Edital[]> {
  const editaisValidados: Edital[] = [];

  let urls: string[] = DEFAULT_URLS.capes;
  try {
    const portalConfig = await getPortal('capes');
    if (portalConfig && portalConfig.ativo) {
      urls = [portalConfig.urlBusca, ...(portalConfig.urlsFallback || [])];
    }
  } catch (error) {
    console.warn('   ⚠️ Erro ao buscar config do CAPES, usando URLs padrão');
  }

  try {
    console.log('\n🌐 [CAPES] Iniciando busca de editais...');
    pipelineLogger.logBusca(`CAPES: Iniciando busca`);

    let response = null;
    let urlUsada = '';

    // Tentar múltiplas URLs
    for (const url of urls) {
      if (prazoVarreduraEsgotado()) break;
      try {
        console.log(`   🔍 Tentando URL: ${url}`);
        response = await axios.get(url, {
          timeout: 10000,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9',
            'Cache-Control': 'no-cache'
          }
        });
        urlUsada = url;
        console.log(`   ✅ URL acessível: ${url}`);
        break;
      } catch (err) {
        console.log(`   ⚠️ URL indisponível: ${url}`);
        continue;
      }
    }

    if (!response) {
      console.warn('❌ Nenhuma URL do CAPES estava acessível');
      return [];
    }

    const $ = cheerio.load(response.data);
    const elementos = $('a[href*="edital"], a[href*="/pt-br/"], h2, h3, .edital').get();
    let rejeitados = 0;

    // Processar elementos sequencialmente (não paralelo)
    for (const elem of elementos) {
      const titulo = $(elem).text().trim();
      const link = $(elem).attr('href');

      if (!titulo || titulo.length < 10) {
        continue;
      }

      if (link && linkEhPaginaDeNoticia(link)) continue;

      const idEdital = `capes-${Buffer.from(titulo).toString('base64').substring(0, 10)}`;
      const urlCompleta = link && !link.startsWith('http')
        ? `https://www.gov.br${link}`
        : (link || 'https://www.gov.br/capes/pt-br/acesso-a-informacao/editais');

      if (await isEditalExcluido(idEdital, urlCompleta)) {
        console.log(`   ⏭️ [CAPES] Edital [${idEdital}] já está excluído no banco de dados. Pulando.`);
        continue;
      }

      const triagem = await triarEditalDoPortal('capes', {
        editalId: idEdital,
        titulo,
        descricao: '',
        orgao: 'CAPES',
      });

      if (!triagem.aceito) {
        rejeitados++;
        pipelineLogger.logResultado(idEdital, titulo, 'rejeitado', `Triagem (${triagem.etapa})`);
        continue;
      }

      try {
        const edital: Edital = {
          id: `capes-${Buffer.from(titulo).toString('base64').substring(0, 10)}`,
          titulo,
          orgao: 'CAPES',
          valor: 'A consultar',
          dataLimite: 'A consultar',
          status: 'Aberto',
          link: urlCompleta,
          descricao: '',
          criadoEm: new Date().toISOString(),
          
          ...camposTriagemParaEdital(triagem),
        };

        editaisValidados.push(edital);
        console.log(`   ✅ [${editaisValidados.length}] ${titulo.substring(0, 50)}`);
        pipelineLogger.logResultado(idEdital, titulo, 'salvo', 'IA (OpenAI)');
      } catch (err) {
        console.warn(`   ⚠️ Erro ao processar edital CAPES: ${(err as Error).message}`);
        rejeitados++;
      }

      // Rate limiting
      await new Promise(res => setTimeout(res, 300));
    }

     console.log(`\n📊 [CAPES] Resultado: ${editaisValidados.length} válidos, ${rejeitados} rejeitados`);
     pipelineLogger.logBusca(`CAPES concluído: ${editaisValidados.length} válidos, ${rejeitados} rejeitados`);
     return editaisValidados;

    } catch (error) {
      const mensagem = error instanceof Error ? error.message : String(error);
      console.warn(`⚠️ [CAPES] Erro ao buscar editais: ${mensagem}`);
      console.log('   ℹ️ Retornando lista vazia (sem erro para não quebrar o fluxo)');
      return [];
   }
}

/**
 * Ministério da Ciência do Brasil
 * Consulta apenas páginas específicas indicadas pelo time
 */
export async function buscarEditaisMinisterioCiencia(): Promise<Edital[]> {
  const editaisValidados: Edital[] = [];
  const agora = new Date();

  // URLs para tentar em sequência
  const urls = [
    'https://antigo.mctic.gov.br/mctic/opencms/ciencia/SEPED/ciencias_humanas/EDITAIS_PUBLICACOES/Editais.html',
    'https://www.gov.br/mcti/pt-br/acompanhe-o-mcti/noticias'
  ];

  try {
    console.log('\n🌐 [Ministério da Ciência] Iniciando busca de editais e eventos científicos...');
    pipelineLogger.logBusca(`MCTI: Iniciando busca`);

    let response = null;
    let urlUsada = '';

    // Tentar múltiplas URLs
    for (const url of urls) {
      if (prazoVarreduraEsgotado()) break;
      try {
        console.log(`   🔍 Tentando URL: ${url}`);
        response = await axios.get(url, {
          timeout: 10000,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9',
            'Cache-Control': 'no-cache'
          }
        });
        urlUsada = url;
        console.log(`   ✅ URL acessível: ${url}`);
        break;
      } catch (err) {
        console.log(`   ⚠️ URL indisponível: ${url}`);
        continue;
      }
    }

    if (!response) {
      console.warn('⚠️ Nenhuma URL do Ministério da Ciência estava acessível');
      console.log('   ℹ️ Retornando lista vazia (sem erro para não quebrar o fluxo)');
      return [];
    }

    const $ = cheerio.load(response.data);
    const baseParaLinks = urlUsada || urls[0];
    const linksProcessados = new Set<string>();
    
    // Procurar apenas elementos cujo texto/conteúdo contenha "edital"
    const elementos = $('a').get();
    let rejeitados = 0;

    // Palavras-chave para eventos científicos
    const palavrasEventos = ['congresso', 'conferência', 'simposium', 'seminário', 'workshop', 'mesa redonda', 'colóquio', 'encontro científico', 'jornada', 'fórum'];
    const palavrasCiencia = ['pesquisa', 'ciência', 'científico', 'tecnologia', 'inovação', 'desenvolvimento', 'acadêmico', 'investigação'];

    // Processar elementos sequencialmente
    for (const elem of elementos) {
      const titulo = $(elem).text().trim();
      const link = $(elem).attr('href') || '';
      const container = $(elem).closest('article, li, p, div');
      const blocoTexto = container.length ? container.text().replace(/\s+/g, ' ').trim() : titulo;
      const descricao = blocoTexto || titulo;
      const textoComposto = `${titulo} ${descricao}`.toLowerCase();

      if (!titulo || titulo.length < 5) {
        continue;
      }

      if (!/edital/i.test(textoComposto)) {
        continue;
      }

      if (!link) {
        continue;
      }

      const linkNormalizado = construirLinkAbsoluto(link, baseParaLinks);

      if (linksProcessados.has(linkNormalizado)) {
        continue;
      }

      linksProcessados.add(linkNormalizado);

      const idEdital = `mcti-${Buffer.from(titulo).toString('base64').substring(0, 10)}`;
      if (await isEditalExcluido(idEdital, linkNormalizado)) {
        console.log(`   ⏭️ [MCTI] Edital [${idEdital}] já está excluído no banco de dados. Pulando.`);
        continue;
      }

      // Verificar se é evento científico ou chamada pública de pesquisa
      const temPalavraEvento = palavrasEventos.some(p => textoComposto.includes(p));
      const temPalavraCiencia = palavrasCiencia.some(p => textoComposto.includes(p));
      
      // Aceitar se for evento científico OU chamada pública de pesquisa
      const ehEventoCientifico = temPalavraEvento && temPalavraCiencia;

      const triagem = await triarEditalDoPortal('mcti', {
        editalId: idEdital,
        titulo,
        descricao: descricao,
        orgao: 'Ministério da Ciência do Brasil',
        tipoEdital: ehEventoCientifico ? 'evento_cientifico' : undefined,
      });

      if (!triagem.aceito) {
        rejeitados++;
        pipelineLogger.logResultado(idEdital, titulo, 'rejeitado', `Triagem (${triagem.etapa})`);
        continue;
      }

      try {
        const edital: Edital = {
          id: `mciencia-${Buffer.from(titulo).toString('base64').substring(0, 10)}`,
          titulo,
          orgao: 'Ministério da Ciência do Brasil',
          valor: 'A consultar',
          dataLimite: 'A consultar',
          status: 'Aberto',
          link: linkNormalizado,
          descricao: descricao.substring(0, 500),
          criadoEm: new Date().toISOString(),
          
          ...camposTriagemParaEdital(triagem),
          
          // Marcar se é evento científico
          tipoEdital: ehEventoCientifico ? 'evento_cientifico' : 'chamada_publica'
        };

        editaisValidados.push(edital);
        console.log(`   ✅ [${editaisValidados.length}] ${titulo.substring(0, 50)}`);
      } catch (err) {
        console.warn(`   ⚠️ Erro ao processar edital Ministério da Ciência: ${(err as Error).message}`);
        rejeitados++;
      }

      // Rate limiting
      await new Promise(res => setTimeout(res, 300));
    }

    console.log(`\n📊 [Ministério da Ciência] Resultado: ${editaisValidados.length} válidos, ${rejeitados} rejeitados`);
    return editaisValidados;

   } catch (error) {
     const mensagem = error instanceof Error ? error.message : String(error);
     console.warn(`⚠️ [Ministério da Ciência] Erro ao buscar editais: ${mensagem}`);
     console.log('   ℹ️ Retornando lista vazia (sem erro para não quebrar o fluxo)');
     return [];
   }
}
