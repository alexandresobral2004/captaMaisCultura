import { prazoVarreduraEsgotado } from '../ai/orcamento-ia';
import axios from 'axios';
import { Edital, parseDateString, isEditalExcluido } from '../db/editais-store';
import { triarEditalDoPortal, camposTriagemParaEdital } from '../triagem/scraper';
import { pipelineLogger } from './pipeline-logger';
import { logger, LogCenarioFalha, LogAcao } from '../logger';

import { carregarSessaoSalva, realizarLoginProsas } from './prosas-sessao';

/**
 * Busca os editais usando a sessão ativa.
 */
export async function buscarEditaisProsas(): Promise<Edital[]> {
  if (prazoVarreduraEsgotado()) return [];
  // A busca usa a API pública (OAuth2 client credentials); o login por formulário é opcional.
  const temCredenciais = Boolean(process.env.PROSAS_EMAIL && process.env.PROSAS_PASSWORD);
  let cookies = await carregarSessaoSalva();

  if (!cookies && temCredenciais) {
    cookies = await realizarLoginProsas();
  }

  try {
    return await tentarBuscaComSessao(cookies);
  } catch (error: any) {
    if (!temCredenciais) throw error;
    console.warn(`[PROSAS] Falha na busca com sessão atual (${error.message}). Tentando re-autenticar...`);
    cookies = await realizarLoginProsas();
    return await tentarBuscaComSessao(cookies);
  }
}

async function tentarBuscaComSessao(cookies: string[] | null): Promise<Edital[]> {
  const agora = new Date();
  const editais: Edital[] = [];
  let rejeitados = 0;
  
  console.log('🌐 [PROSAS] Solicitando token de acesso (OAuth2 Client Credentials)...');
  
  let token: string;
  try {
    const tokenRes = await axios.post('https://prosas.com.br/auth/oauth2/token', {
      grant_type: 'client_credentials',
      client_id: 'lsf6jeu7-Wk04P2iSYMdcMhPZUNZqabK8CG6mAfRQ6M',
      scope: 'public'
    });
    token = tokenRes.data.access_token;
  } catch (e: any) {
    const errorMsg = `[PROSAS] Falha ao obter token de acesso: ${e.message}`;
    console.error(`❌ ${errorMsg}`);

    await logger.logError(
      errorMsg,
      'autenticacao_prosas',
      'retry',
      {
        status: e.response?.status,
        url: 'https://prosas.com.br/auth/oauth2/token'
      }
    );

    throw new Error(errorMsg);
  }

   console.log('🌐 [PROSAS] Extraindo dados via API V2...');

    try {
      console.log(`[PROSAS] Iniciando busca com tratamento robusto de erros...`);
      pipelineLogger.logBusca(`PROSAS: Iniciando busca de editais ativos...`);
      const response = await axios.get('https://prosas.com.br/selecao/api/v2/third_party/oportunidades/inscricoes_abertas', {
       headers: {
         'Authorization': `Bearer ${token}`,
         'Accept': 'application/json'
       },
       params: {
         'include': 'area_interesses,incentivador',
         'page[page]': 1,
         'page[size]': 50
       }
     });
     
     console.log(`[DEBUG] Status da resposta: ${response.status}`);
     console.log(`[DEBUG] Estrutura da resposta:`, Object.keys(response.data));
     console.log(`[DEBUG] response.data.data:`, response.data.data ? `Array com ${response.data.data.length} itens` : 'undefined/null');
     
     if (response.data && response.data.data) {
       const processos = response.data.data;
       console.log(`[PROSAS] ${processos.length} editais retornados pela API V2. Buscando detalhes com arquivos...`);
       
       if (processos.length > 0) {
         console.log(`[DEBUG] Estrutura do primeiro item:`, JSON.stringify(processos[0], null, 2).substring(0, 200));
       } else {
         console.warn(`⚠️ [PROSAS] API retornou resposta válida mas array vazio!`);
         console.log(`[DEBUG] Resposta completa (primeiros 500 chars):`, JSON.stringify(response.data, null, 2).substring(0, 500));
       }

      // Buscar TODOS os editais com paginação
      let paginaAtual = 1;
      let todasAsPaginas = processos;
      const totalEditais: Edital[] = [];

       // Se houver links de paginação, continuar buscando
        if (response.data.links && response.data.links.last) {
          try {
            const linkLast = String(response.data.links.last).trim();
            const ultimaPagina = new URL(linkLast).searchParams.get('page[page]');
            const totalPaginasDetectadas = ultimaPagina ? parseInt(ultimaPagina) : 1;
            const totalPaginas = Math.min(Number.isFinite(totalPaginasDetectadas) ? totalPaginasDetectadas : 1, 10);

         if (totalPaginasDetectadas > 10) {
           console.warn(`📄 [PROSAS] Total de páginas (${totalPaginasDetectadas}) acima do limite. Processando primeiras ${totalPaginas}.`);
         }

         console.log(`📄 [PROSAS] Total de páginas detectadas: ${totalPaginasDetectadas}. Buscando até ${totalPaginas} páginas...`);

         for (let pagina = 2; pagina <= totalPaginas; pagina++) {
           if (prazoVarreduraEsgotado()) break;
           const proxPagina = await axios.get('https://prosas.com.br/selecao/api/v2/third_party/oportunidades/inscricoes_abertas', {
             headers: {
               'Authorization': `Bearer ${token}`,
               'Accept': 'application/json'
             },
             params: {
               'include': 'area_interesses,incentivador',
               'page[page]': pagina,
               'page[size]': 50
             }
           });
           
           if (proxPagina.data && proxPagina.data.data) {
             todasAsPaginas = todasAsPaginas.concat(proxPagina.data.data);
             console.log(`  [${pagina}/${totalPaginasDetectadas}] +${proxPagina.data.data.length} editais carregados`);
           }

            // Rate limiting: 500ms entre requests
            await new Promise(res => setTimeout(res, 500));
          }
          } catch (paginationErr: any) {
            console.warn(`[PROSAS] Erro ao processar paginação: ${paginationErr.message}. Processando apenas primeira página.`);
          }
        }

       console.log(`[PROSAS] Total de ${todasAsPaginas.length} editais carregados. Buscando detalhes individuais...`);

        // Para CADA edital, buscar detalhes com arquivos
        for (let idx = 0; idx < todasAsPaginas.length; idx++) {
           if (prazoVarreduraEsgotado()) break;
          try {
          const item = todasAsPaginas[idx];
          
          // Validação: item pode ser um objeto com estrutura inesperada
          let itemId: string | undefined;
           // Pode ter estrutura { id: "123" } ou { attributes: { id: "123" } }
           if (item.id) {
             itemId = String(item.id).trim();
           } else if (item.attributes && item.attributes.id) {
             itemId = String(item.attributes.id).trim();
           }
           
           if (!itemId) {
             console.log(`  [${idx + 1}/${todasAsPaginas.length}] ⚠️ ID não encontrado na estrutura:`, Object.keys(item).slice(0, 5));
             continue;
           }
           const idEdital = `prosas-${itemId}`;

           // Buscar detalhe individual com include=arquivos,sites
           const urlDetalhe = `https://prosas.com.br/selecao/api/v2/third_party/oportunidades/${itemId}`;
           const detalheResponse = await axios.get(
             urlDetalhe,
             {
               headers: {
                 'Authorization': `Bearer ${token}`,
                 'Accept': 'application/json'
               },
               params: {
                 'include': 'arquivos,sites'
               },
               timeout: 30000,
               validateStatus: (status) => status >= 200 && status < 400
             }
           );

           const detalhe = detalheResponse.data?.data;
           if (!detalhe) {
             console.log(`  [${idx + 1}/${todasAsPaginas.length}] ⚠️ Resposta sem detalhe. Pulando.`);
             continue;
           }
           
           const proc = detalhe.attributes;

          // Formatar data final
          let dataLimiteObj = null;
          if (proc.data_limite_inscricao_sem_rascunho || proc.encerramento_das_inscricoes) {
            dataLimiteObj = new Date(proc.data_limite_inscricao_sem_rascunho || proc.encerramento_das_inscricoes);
          }

          // TRAVA DE DATA
          if (dataLimiteObj && dataLimiteObj < agora) {
            console.log(`  [${idx + 1}/${todasAsPaginas.length}] ⏭️ Edital ${item.id} expirado. Pulando.`);
            continue;
          }

          // Extrair URL do PDF do S3 (se houver arquivos)
          let pdfUrlS3: string | undefined = undefined;
          const arquivosAnexos: { descricao: string; url: string; tipo: string }[] = [];

          if (detalheResponse.data.included) {
            // Processar arquivos inclusos
            const arquivos = detalheResponse.data.included.filter((inc: any) => inc.type === 'arquivo');
            
            for (const arquivo of arquivos) {
              const fileAttrs = arquivo.attributes;
              const fileUrl = fileAttrs.url;
              const fileNome = fileAttrs.nome || fileAttrs.nome_arquivo || 'Arquivo';
              
              // Extrair extensão
              const extensao = (fileNome || '').split('.').pop()?.toLowerCase() || 'pdf';

              if (fileUrl) {
                arquivosAnexos.push({
                  descricao: fileNome,
                  url: fileUrl,
                  tipo: extensao
                });

                // Se for PDF, priorizar como pdfUrlS3
                if (extensao === 'pdf' && !pdfUrlS3) {
                  pdfUrlS3 = fileUrl;
                  console.log(`    📎 Arquivo PDF do S3 encontrado: ${fileNome}`);
                }
              }
            }
          }

          // Extrair link externo (se houver)
          let linkExterno: string | undefined = undefined;
          if (proc.link && typeof proc.link === 'string' && proc.link.trim()) {
            linkExterno = proc.link.trim();
          }

          // Verificar se o edital já está inativo/excluído no banco de dados
          const isExcluido = await isEditalExcluido(idEdital, linkExterno || `https://prosas.com.br/editais/${itemId}`);
          if (isExcluido) {
            console.log(`  [${idx + 1}/${todasAsPaginas.length}] ⏭️ Edital ${idEdital} já está excluído no banco de dados. Pulando.`);
            continue;
          }

            // Triagem por eixo (Cultura ou TI/Pesquisa) conforme a configuração do portal
            const triagem = await triarEditalDoPortal('prosas', {
              editalId: idEdital,
              titulo: proc.nome,
              descricao: proc.descricao || '',
              valor: proc.valor_limite?.toString(),
              orgao: proc.nome_empresa,
            });

            if (triagem.validacaoIA?.ok) {
              pipelineLogger.logIA(idEdital, proc.nome, triagem.validacaoIA.válido, triagem.validacaoIA.tecnologia, triagem.validacaoIA.score);
            }

            if (!triagem.aceito) {
              console.log(`  [${idx + 1}/${todasAsPaginas.length}] ❌ Rejeitado pela triagem (${triagem.etapa}): ${proc.nome.substring(0, 40)}`);
              pipelineLogger.logResultado(idEdital, proc.nome, 'rejeitado', `Triagem (${triagem.etapa})`);
              continue;
            }

            // Montar edital com dados ricos E dados TI (tratando incerteza se OpenAI falhar)
            const edital: Edital = {
              id: idEdital,
              titulo: proc.nome,
              orgao: proc.nome_empresa || 'Prosas',
              valor: proc.valor_limite ? `Até R$ ${proc.valor_limite.toLocaleString('pt-BR')}` : (proc.valor_total_disponivel ? `R$ ${proc.valor_total_disponivel.toLocaleString('pt-BR')}` : 'Sob consulta'),
              valorMax: proc.valor_limite,
              dataLimite: proc.data_limite_inscricao_sem_rascunho || proc.encerramento_das_inscricoes || 'Sem data limite informada',
              status: 'Aberto',
              link: linkExterno || `https://prosas.com.br/editais/${itemId}`,
              descricao: proc.descricao || '', // HTML completo da descrição
              pdfUrl: pdfUrlS3, // S3 PDF com prioridade
              criadoEm: new Date().toISOString(),
              arquivosAnexos: arquivosAnexos.length > 0 ? arquivosAnexos : undefined,
              
              ...camposTriagemParaEdital(triagem)
            };

            totalEditais.push(edital);
            pipelineLogger.logResultado(idEdital, proc.nome, 'salvo', `Score IA: ${edital.scoreRelevancia}`);
            
            if (triagem.incerto) {
              console.log(`  [${idx + 1}/${todasAsPaginas.length}] ❓ INCERTO [${triagem.categoriaArea}]: ${proc.nome.substring(0, 40)}`);
            } else {
              console.log(`  [${idx + 1}/${todasAsPaginas.length}] ✅ VÁLIDO [${triagem.categoriaArea}]: ${proc.nome.substring(0, 40)}`);
            }

            // Rate limiting: 500ms entre requests de detalhe
            await new Promise(res => setTimeout(res, 500));

        } catch (err: any) {
          const itemId = todasAsPaginas[idx]?.id || 'desconhecido';
          console.warn(`  [${idx + 1}/${todasAsPaginas.length}] ⚠️ Erro ao buscar detalhe do edital ${itemId}: ${err.message}`);
          // Continuar mesmo com erro em um edital específico
        }
      }

      // ✨ NOVO: Log consolidado de estatísticas
      console.log(`\n📊 [PROSAS] ESTATÍSTICAS FINAIS:`);
      console.log(`   Total buscado: ${todasAsPaginas.length}`);
      console.log(`   Válido TI: ${totalEditais.length} (${Math.round((totalEditais.length / todasAsPaginas.length) * 100)}%)`);
      console.log(`   Rejeitado: ${todasAsPaginas.length - totalEditais.length}`);
      
      // Distribuição por tecnologia
      const distribuicao: { [key: string]: number } = {};
      for (const e of totalEditais) {
        const tech = e.tecnologiaFoco || 'Outro';
        distribuicao[tech] = (distribuicao[tech] || 0) + 1;
      }
       console.log(`   Distribuição por tecnologia:`);
       for (const [tech, count] of Object.entries(distribuicao)) {
         console.log(`     - ${tech}: ${count}`);
       }

return totalEditais;
      }
    } catch (e: any) {
      const isUnauthorized = e.response?.status === 401;
      const isTimeout = e.code === 'ECONNABORTED' || e.message?.includes('timeout');
      const isNetworkError = !e.response && e.message?.includes('network');

      console.error(`[PROSAS] ❌ Erro ao processar editais:`, {
        message: e.message,
        status: e.response?.status,
        url: e.config?.url,
        type: e.constructor.name
      });

      let cenario: LogCenarioFalha = 'unknown';
      let acao: LogAcao = 'mark_error';

      if (isUnauthorized) {
        cenario = 'session_expired';
        acao = 'retry';
      } else if (isTimeout) {
        cenario = 'timeout';
        acao = 'retry';
      } else if (isNetworkError) {
        cenario = 'network_error';
        acao = 'retry';
      } else if (e.response?.status >= 500) {
        cenario = 'busca_portal';
        acao = 'human_review';
      }

      await logger.logError(
        `Erro ao processar editais: ${e.message}`,
        cenario,
        acao,
        {
          status: e.response?.status,
          url: e.config?.url,
          type: e.constructor.name,
          partialResults: editais.length
        }
      );

      // Retornar os editais que conseguimos validar antes do erro
      console.log(`[PROSAS] Retornando ${editais.length} editais parcialmente processados`);
    }

    return editais;
  }
