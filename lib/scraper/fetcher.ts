import axios from 'axios';
import * as cheerio from 'cheerio';
import { getPortaisAtivos, removerPortal, PortalConfig } from './config';
import { sincronizarFiltros } from './filtros/loaders';
import { Edital, saveEdital, parseDateString } from '../db/editais-store';
import { buscarEditaisProsas } from './prosas-scraper';
import { buscarEditaisCapta } from './capta-scraper';
import { buscarEditaisPortalGenerico, PORTAIS_COM_COLETOR_PROPRIO } from './portal-generico';
import { buscarEditaisFinep, buscarEditaisCNPq, buscarEditaisCapes, buscarEditaisMinisterioCiencia } from './portais-finep-cnpq-capes';

// Helper para converter string de data em formato Date
function extrairData(texto: string): Date | null {
  // Encontra padrões como DD/MM/YYYY ou DD.MM.YYYY ou YYYY-MM-DD
  const regex = /(\d{2})\/(\d{2})\/(\d{4})/;
  const match = texto.match(regex);
  if (match) {
    const day = parseInt(match[1], 10);
    const month = parseInt(match[2], 10) - 1;
    const year = parseInt(match[3], 10);
    return new Date(year, month, day, 23, 59, 59);
  }
  return null;
}

// Função utilitária para "dormir" (delay) e garantir um crawling ético.
// O robots.txt de muitos portais pede de 10 a 30s de Crawl-Delay.
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Avisos da coleta por portal, para quem acompanha a busca (a busca manual grava isso na tela).
 * Os métodos podem ser assíncronos: o observador pode lançar erro para interromper a coleta
 * (é assim que o pedido de parada chega aqui, antes de cada portal).
 */
export interface ObservadorPortais {
  aoDefinirPortais?(nomes: string[]): void | Promise<void>;
  aoIniciarPortal?(nome: string): void | Promise<void>;
  aoConcluirPortal?(nome: string, dados: { encontrados: number; segundos: number; idsEditais: string[] }): void | Promise<void>;
  aoFalharPortal?(nome: string, erro: string, segundos: number): void | Promise<void>;
}

/** Um portal a consultar. Os 6 coletores próprios têm `proprio` (banner, numeração e tag dos logs). */
interface AlvoPortal {
  nome: string;
  nomeResumo: string;
  coletar: () => Promise<Edital[]>;
  proprio?: { tag: string; cabecalho: string; consulta: string };
}

function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : String(erro);
}

function imprimirCabecalhoPortal(linha: string) {
  console.log('\n╔═══════════════════════════════════════════════════════════════════╗');
  console.log(linha);
  console.log('╚═══════════════════════════════════════════════════════════════════╝\n');
}

/** Coletores próprios, na ordem de consulta. */
function alvosProprios(): AlvoPortal[] {
  return [
    {
      nome: 'Prosas', nomeResumo: 'Prosas', coletar: () => buscarEditaisProsas(),
      proprio: { tag: 'PROSAS', cabecalho: '║    🚀 INICIANDO BUSCA NO PORTAL PROSAS (prosas.com.br) 🚀       ║', consulta: '  📥 [1/6] Consultando Portal Prosas...' },
    },
    {
      nome: 'Capta', nomeResumo: 'Capta', coletar: () => buscarEditaisCapta(),
      proprio: { tag: 'CAPTA', cabecalho: '║    🚀 INICIANDO BUSCA NO PORTAL CAPTA (capta.org.br) 🚀       ║', consulta: '  📥 [2/6] Consultando Portal Capta...' },
    },
    {
      nome: 'FINEP', nomeResumo: 'FINEP', coletar: () => buscarEditaisFinep(),
      proprio: { tag: 'FINEP', cabecalho: '║    🚀 INICIANDO BUSCA NO PORTAL FINEP 🚀                          ║', consulta: '  📥 [3/6] Consultando Portal FINEP...' },
    },
    {
      nome: 'CNPq', nomeResumo: 'CNPq', coletar: () => buscarEditaisCNPq(),
      proprio: { tag: 'CNPQ', cabecalho: '║    🚀 INICIANDO BUSCA NO PORTAL CNPQ 🚀                           ║', consulta: '  📥 [4/6] Consultando Portal CNPq...' },
    },
    {
      nome: 'CAPES', nomeResumo: 'CAPES', coletar: () => buscarEditaisCapes(),
      proprio: { tag: 'CAPES', cabecalho: '║    🚀 INICIANDO BUSCA NO PORTAL CAPES 🚀                          ║', consulta: '  📥 [5/6] Consultando Portal CAPES...' },
    },
    {
      nome: 'Min. Ciência', nomeResumo: 'Min. Ciência', coletar: () => buscarEditaisMinisterioCiencia(),
      proprio: { tag: 'MIN. CIÊNCIA', cabecalho: '║    🚀 INICIANDO BUSCA NO MINISTÉRIO DA CIÊNCIA 🚀                 ║', consulta: '  📥 [6/6] Consultando Portal Ministério da Ciência...' },
    },
  ];
}

/** Portais html ativos sem coletor próprio. Falha ao ler a lista não derruba a coleta dos outros. */
async function portaisGenericosAtivos(): Promise<PortalConfig[]> {
  try {
    return (await getPortaisAtivos()).filter((p) => p.tipo === 'html' && !PORTAIS_COM_COLETOR_PROPRIO.includes(p.id));
  } catch (err) {
    console.warn(`  ⚠️ Falha ao consultar portais genéricos: ${mensagemDeErro(err)}`);
    return [];
  }
}

export async function buscarEditaisPortais(observador?: ObservadorPortais): Promise<Edital[]> {
  // Filtros são editados por outras réplicas: recarrega do banco antes de filtrar
  await sincronizarFiltros().catch((e) => console.warn('[Fetcher] Falha ao sincronizar filtros:', e));

  const novosEditais: Edital[] = [];
  const tempoInicio = Date.now();

  // Interface para rastrear dados dos portais
  interface StatusPortal {
    nome: string;
    sucesso: boolean;
    editaisRetornados: number;
    tempo: number;
    erro?: string;
  }

  const statusPortais: StatusPortal[] = [];

  // Lista completa antes da primeira consulta: a tela mostra "portal N de T" desde o início
  const genericos = await portaisGenericosAtivos();
  const alvos: AlvoPortal[] = [
    ...alvosProprios(),
    ...genericos.map((portal): AlvoPortal => ({
      nome: portal.nome,
      nomeResumo: portal.nome.substring(0, 14),
      coletar: () => buscarEditaisPortalGenerico(portal),
    })),
  ];
  await observador?.aoDefinirPortais?.(alvos.map((alvo) => alvo.nome));

  for (const alvo of alvos) {
    // Fora do try: se o observador lançar (pedido de parada), a coleta para aqui
    await observador?.aoIniciarPortal?.(alvo.nome);

    if (alvo.proprio) {
      imprimirCabecalhoPortal(alvo.proprio.cabecalho);
      console.log(alvo.proprio.consulta);
    } else {
      console.log(`  📥 Consultando ${alvo.nome} (coletor genérico)...`);
    }

    const inicio = Date.now();
    let concluido: { encontrados: number; segundos: number; idsEditais: string[] } | null = null;
    let falha: { erro: string; segundos: number } | null = null;
    try {
      const editais = await alvo.coletar();
      const idsEditais: string[] = [];
      for (const ed of editais) {
        const salvo = await saveEdital(ed);
        if (salvo.deletedAt) {
          if (alvo.proprio) console.log(`  ⏭️ [${alvo.proprio.tag}] Edital ${ed.id} já está excluído no banco de dados. Ignorando no download.`);
          continue;
        }
        novosEditais.push(salvo);
        idsEditais.push(salvo.id);
      }
      const segundos = (Date.now() - inicio) / 1000;
      statusPortais.push({ nome: alvo.nomeResumo, sucesso: true, editaisRetornados: editais.length, tempo: segundos });
      if (alvo.proprio) console.log(`      ✅ SUCESSO | ${editais.length} editais retornados | ${segundos.toFixed(2)}s\n`);
      concluido = { encontrados: editais.length, segundos, idsEditais };
    } catch (err) {
      const erro = mensagemDeErro(err);
      const segundos = (Date.now() - inicio) / 1000;
      statusPortais.push({ nome: alvo.nomeResumo, sucesso: false, editaisRetornados: 0, tempo: segundos, erro });
      if (alvo.proprio) console.warn(`      ❌ ERRO | ${erro} | ${segundos.toFixed(2)}s\n`);
      falha = { erro, segundos };
    }

    if (concluido) await observador?.aoConcluirPortal?.(alvo.nome, concluido);
    if (falha) await observador?.aoFalharPortal?.(alvo.nome, falha.erro, falha.segundos);
    // Pausa entre os portais genéricos (robots.txt): os coletores próprios não precisam
    if (!alvo.proprio) await sleep(1000);
  }

  // ✨ RESUMO FINAL
  const tempoTotal = ((Date.now() - tempoInicio) / 60000).toFixed(2);
  const sucessos = statusPortais.filter(p => p.sucesso).length;
  const totalEditais = statusPortais.reduce((sum, p) => sum + p.editaisRetornados, 0);

  // Todos os portais falharam (ex.: sem DNS/rede): é falha da busca, não "0 editais"
  if (statusPortais.length > 0 && sucessos === 0) {
    const falhas = statusPortais.filter(p => !p.sucesso);
    throw new Error(
      `Nenhum portal respondeu (${falhas.length}/${statusPortais.length} falharam). Primeiro erro: ${falhas[0]?.nome}: ${falhas[0]?.erro}`,
    );
  }
  
  console.log('\n╔═══════════════════════════════════════════════════════════════════╗');
  console.log('║                     📊 RESUMO DE CONSULTAS                         ║');
  console.log('╚═══════════════════════════════════════════════════════════════════╝\n');
  
  console.log('  Portal         | Status | Editais Retornados | Tempo (s)');
  console.log('  ' + '─'.repeat(61));
  
  for (const portal of statusPortais) {
    const status = portal.sucesso ? '✅ OK   ' : '❌ ERRO ';
    const editais = String(portal.editaisRetornados).padEnd(18);
    const tempo = String(portal.tempo.toFixed(2)).padStart(9);
    console.log(`  ${portal.nome.padEnd(14)} | ${status} | ${editais} | ${tempo}`);
  }
  
  console.log('  ' + '─'.repeat(61));
  console.log(`  TOTAL: ${sucessos}/${statusPortais.length} portais com sucesso | ${totalEditais} editais | ${tempoTotal} min\n`);
  
  // Distribuição por tecnologia
  const distribuicao: { [key: string]: number } = {};
  for (const e of novosEditais) {
    const tech = e.tecnologiaFoco || 'Outro';
    distribuicao[tech] = (distribuicao[tech] || 0) + 1;
  }
  console.log(`   Distribuição por tecnologia:`);
  for (const [tech, count] of Object.entries(distribuicao).sort((a, b) => b[1] - a[1])) {
    console.log(`     • ${tech}: ${count}`);
  }
  console.log(`${'='.repeat(70)}\n`);

  // ✨ SE NÃO ENCONTROU NADA E NÃO HOUVE ERRO, AVISA O USUÁRIO
  if (novosEditais.length === 0 && statusPortais[0]?.sucesso) {
    console.log('ℹ️  Nenhum edital encontrado no Prosas. Verificar credenciais ou disponibilidade do portal.\n');
  }

  return novosEditais;
}

/**
 * Filtra editais classificando-os com IA para remover falsos positivos
 * Mantém apenas editais com confiança >= 70%
 */
export async function filtrarComClassificador(editais: Edital[]): Promise<Edital[]> {
  console.log(`\n🤖 [CLASSIFICAÇÃO] Preparando ${editais.length} itens para análise com IA...`);
  console.log(`   ℹ️ Whitelist removida - todos os editais serão analisados pela IA\n`);

  const editaisValidados: Edital[] = [];

  for (const edital of editais) {
    // Sem whitelist: passar todos os editais para análise com IA
    edital.scorePontuacao = 50; // Score neutro
    edital.nivelPontuacao = 'medio';
    edital.motivosPontuacao = ['Editais passam direto para análise IA'];
    edital.modoAnaliseIA = 'completo'; // Analisar com IA
    edital.foraDoEscopo = false;

    editaisValidados.push(edital);
    console.log(`  ✅ [${edital.id}] passará para análise IA`);
  }

  console.log(`\n📊 Resultado: ${editaisValidados.length} itens selecionados para análise IA`);
  return editaisValidados;
}

function obterDataFutura(dias: number): string {
  const data = new Date();
  data.setDate(data.getDate() + dias);
  return `${String(data.getDate()).padStart(2, '0')}/${String(data.getMonth() + 1).padStart(2, '0')}/${data.getFullYear()}`;
}
