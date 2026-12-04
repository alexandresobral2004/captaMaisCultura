# Plano: tipo do item baixado, validação pelo admin e padrões de edital

Status em 2026-12-04:
- Correção da busca manual no SQLite: feita, não commitada. Arquivos: `lib/database/db.ts`, `lib/scraper/controle-busca.ts`, teste novo `__tests__/busca-manual-sqlite.test.ts`. Suíte com 587 passando, typecheck sem erros.
- Fase 1 (classificação e log): concluída e corrigida (revisão do Gemini: itens 1, 2 e 5 corrigidos). Não commitada.
- Fase 2 (persistência dos itens): implementada e testada (`itens-baixados.test.ts`, migração 0010 reduzida à tabela nova). Pendente: aplicar a migração no Postgres e decidir a ordem do deploy (decisão 6). Não commitada.
- Fase 3 (tela e API de admin de itens baixados): implementada, auditada (ACEITO), suíte verde. Não commitada.
- Fase 4 (gerador e avaliação de padrões): implementada, auditada (ACEITO), suíte verde. Não commitada. Migração 0011 regerada (depende da 0010).
- Fase 5a (select Válido/Inválido nos cards, bloqueio de link, semente por órgão): implementada, auditada (ACEITO), suíte verde. Não commitada.
- Fase 5 (aplicação no scraper: escolha de PDF, padrões em aplicar, Jev): não iniciada. A parte de reconhecimento já está na 5a (só registra no funil).
- Pendências das fases 3 a 5a estão no fim deste arquivo (seção "Pendências abertas").

Como rodar testes: o Node 18 desta máquina não roda o Vitest. Usar `npx -y -p node@20 node node_modules/vitest/vitest.mjs run <arquivos>`.

## Objetivo

Logar o tipo de cada item baixado (edital PDF, edital HTML, chamada pública, chamada para submissão), listar os itens numa tela de admin com botões Válido e Inválido, e, a partir dos válidos, gerar expressões regulares por domínio para evitar baixar lixo.

## Diagnóstico do fluxo atual (resumo)

- Download: `baixarELerPDFEdital()` em `lib/scraper/pdf-downloader.ts` (~linha 231). Estratégias: PDF do S3 (`pdf_s3`), link direto (`pdf_link`), página HTML com PDF dentro (`html_link` com `pdfUrlEncontrada`) ou só texto (`html_link`), descrição da API (`descricao_api`). Sem nada: `sem_pdf`.
- Ponto único de entrada no scan: `prepararEdital()` em `lib/scraper/preparar-edital.ts` (~linha 62). Chamado pelo job semanal e pela busca manual. `processarEditalUnico()` em `pipeline.ts` é caminho paralelo.
- Não existe tipo de item hoje; só a fonte. `editais.tipo_edital` só é preenchido em `portais-finep-cnpq-capes.ts`.
- Validação de conteúdo: `validarDocumentoEdital()` em `lib/scraper/validacao-documento.ts`. Se descartado, o arquivo temporário é apagado (`preparar-edital.ts` ~linha 92).
- Logs existentes: `pipelineLogger` (tabela `logs_sistema`), `registrarDecisao` (`funil_decisoes`).
- Não confundir com `status_revisao` e `validado_manualmente`, que são da Revisão Humana da análise por IA.
- Atenção: `saveEdital` (`lib/db/editais-store.ts` ~403) apaga e reinsere editais excluídos. Por isso a tabela nova não pode ter FK com cascade para `editais`.

## Fase 1: classificação e log (sem banco) — em execução

Arquivos: `lib/scraper/tipo-item.ts` (novo, função pura); `pdf-downloader.ts` (devolve `contentType` e `assinaturaPdf`); `preparar-edital.ts` (chama e loga antes de `validarDocumentoEdital`); `pipeline-logger.ts` (`logTipoItem`, fase `download`). `pipeline.ts` fica fora.

Formato: `pdf` se o buffer começa com `%PDF-`; `html` se o texto veio de página sem PDF; `descricao_api`. Content-Type PDF com assinatura errada: `formato_suspeito`.

Natureza (regex no cabeçalho normalizado, ~2.000 caracteres): `chamada_publica` ("chamada publica"/"chamamento publico"); `chamada_submissao` ("submissao de projetos/propostas", "envio de propostas", "chamada para projetos/propostas/artigos/trabalhos", "call for"); `edital` ("edital n X/20YY"). Precedência: edital de chamada pública vira `chamada_publica`.

Tipo final: `edital_pdf`, `edital_html`, `chamada_publica`, `chamada_submissao`; `indefinido` quando ambíguo (não descarta).

Log: só `logTipoItem` na fase `download` (sem linha no console: o JobRunner espelha o console como evento de busca e duplicaria o registro), campos (editalId, jobId/buscaId, portal, titulo, urlOrigem, urlDocumento, dominio, fonte, formato, tipoItem, tipoConfianca, tipoMotivo, tamanhoBytes, hashSha256). Nunca lança erro.

Aceite: todo download (job e busca manual) gera exatamente um evento de log na fase `download` e nenhuma linha `[TIPO]` no console.

Testes: `__tests__/tipo-item.test.ts` (4 tipos, precedência, ambíguo, `%PDF` falso, `descricao_api`).

## Fase 2: persistência dos itens

Tabela `itens_baixados` em `lib/database/schema.ts`, sem FK cascade. Campos: id, edital_id, job_id, portal, titulo, url_origem, url_documento, dominio, fonte, formato, tipo_item, tipo_confianca, tipo_motivo, tamanho_bytes, hash_sha256, chave_armazenamento, cabecalho (até 2.000), palavras_chave (JSON), decisao_documento, motivo_documento, status_validacao (`pendente`/`valido`/`invalido`, default `pendente`), validado_por, validado_em, motivo_validacao, padrao_id, criado_em, atualizado_em. Índices: (status_validacao, criado_em), tipo_item, dominio, unique (edital_id, hash_sha256). Upsert: não duplica e preserva a validação.

Migração: Postgres via `npm run db:generate`, revisar o SQL (defaults de data não podem virar `'now()'`); SQLite via `criarTabelas()` em `lib/database/ddl.ts`. Gravação nunca lança erro (`console.warn`).

Aceite: varredura em dev popula; rodar duas vezes não duplica; falha no insert não derruba o job.

## Fase 3: tela e API de admin

Página `app/configuracoes/itens-baixados/page.tsx` (middleware já restringe `/configuracoes` a admin). Card em `app/configuracoes/page.tsx`. Listagem paginada com filtros (padrão pendente), botões Válido e Inválido (inválido aceita motivo), link para o documento e para a origem, painel com cabeçalho e palavras-chave.

API: `app/api/v1/itens-baixados/route.ts` (GET, zod) e `[id]/validacao/route.ts` (PATCH, zod, idempotente). `validado_por` vem de `auth.usuario.id`. Defesa dupla: middleware e `verificarAdmin` em cada handler. Schemas em `lib/api/validators/index.ts`.

Aceite: admin lista, filtra e marca; editor e leitor recebem 403.

## Fase 4: gerador e avaliação de padrões

Tabela `padroes_edital` (escopo: dominio, tipo_item; regras: regex_url, regex_cabecalho, palavras_obrigatorias, palavras_proibidas; controle: origem, modo `observar`/`aplicar`, ativo; métricas: amostras, acertos, falsos_positivos). Núcleo puro em `lib/scraper/padroes/gerador.ts` e `avaliador.ts`. Scripts `scripts/gerar-padroes.ts` e `scripts/avaliar-padroes.ts` (dry-run por padrão, `--aplicar` para gravar).

Regras: grupo só gera regex com 3 ou mais válidos. URL: prefixo comum, dígitos viram `\d+`, anos `20\d\d`, âncoras. Cabeçalho: n-gramas em pelo menos 80% das válidas. Palavras proibidas: frequentes nos inválidos do domínio e ausentes nos válidos. Segurança: sem quantificador aninhado (anti-ReDoS), compilação testada.

Passar para `aplicar`: precisão 100% sobre inválidos, recall de pelo menos 90%, N ≥ 5 (limiar a confirmar).

## Fase 5: aplicação no scraper — em andamento (fases 0 e 1 parciais; 2 e 3 feitas; 4 pendente). Estado detalhado no fim do arquivo.

Três pontos: (1) escolha do PDF dentro do HTML, `pdf-extractor.ts` ~109-140, bônus e penalidade pelos padrões; (2) link direto antes do download, início de `prepararEdital()`, em `aplicar` não baixa o que está fora do padrão, registra no funil; (3) depois do download e antes do Jev, cabeçalho que casa padrão válido dispensa o Jev, palavra proibida descarta.

Regra de segurança: domínio sem padrão ativo mantém o comportamento atual. Modo `observar` primeiro. Cache curto (~5 min) em `lib/scraper/padroes/carregar.ts`.

## Fase 5a: validação manual de edital e bloqueio de link — implementada (não commitada)

Status: código e testes prontos na branch; sem commit, sem migração aplicada (0011 regerada, pendente de `db:migrate` em ambiente próprio).

Decisões do usuário que valem sobre o plano original:
- Quem marca Válido/Inválido é admin e editor (leitor só vê o selo). Checagem via `verificarAdminOuEditor`, além da regra do middleware.
- Inválido sai da lista padrão e aparece com "Mostrar inválidos" (só inválidos). Nada é apagado.
- Padrões são por órgão + domínio + tipo (chave `orgao, dominio, tipo_item, origem`). Órgão vem de `editais.orgao`, normalizado por `normalizarOrgao`.
- Válido de um único edital cria semente (`origem='semente'`, `observar`, ativa, nunca bloqueia nem pula o Jev, nunca dá bônus). Padrão gerado continua exigindo 3 ou mais válidos do mesmo órgão e tipo.
- Marcação em lote: fora do escopo.

Ajustes técnicos feitos na implementação:
- Bloqueio por chave exata (`normalizarUrlBloqueio`), para o link do edital e para a URL do documento. Nunca bloqueia o domínio.
- Desbloquear só com Válido. Repetir o mesmo status não duplica linha.
- Cabeçalho e palavras só entram em padrão com dois ou mais válidos. Semente é só URL.
- Reconhecimento (início de `prepararEdital`) só registra no funil, etapa `reconhecimento`. Não altera decisão.
- Selo de reconhecimento na tela ainda não existe (só o registro no funil).

Pendências: aplicar 0011 em banco de homologação antes de produção; conferir "Excluído" no funil em busca real com o mesmo link.

## Decisões em aberto (do usuário)

1. Regex gerada e revisada, ou escrita à mão? (recomendação: gerada como sugestão, admin ativa, sempre começando em `observar`)
2. Limiares: mínimo de amostras (3 sugerido), precisão e recall para `aplicar`.
3. Marcar inválido exclui ou bloqueia o edital, ou só alimenta as palavras proibidas? (recomendação: só alimentar; exclusão em botão separado)
4. Guardar o PDF dos descartados também, com custo de armazenamento, ou só cabeçalho e URL?
5. Backfill: preencher `itens_baixados` com os editais já existentes (dry-run)?
6. Ordem do deploy: migração antes do worker (pre-deploy do serviço) ou web primeiro.
7. Retenção: pendentes com mais de 90 dias; validados ficam.
8. Incluir a reanálise (`pipeline.ts`)?
9. Padrão confirmado pular o Jev sempre, ou só com mais de 20 acertos?

## Riscos

- `aplicar` com padrão errado silencia um domínio inteiro: começar em `observar`, com métricas.
- Antes do deploy: conferir `SESSION_SECRET`, `SCAN_TOKEN` e `NEXT_PUBLIC_BASE_URL`.
- Worker de produção (Railway, serviço worker) continua ativo; mudanças de schema exigem migração antes.

## Pendências abertas (ao fim da sessão de 2026-12-04)

Código:
1. [RESOLVIDO em 2026-12-04, `repositorio.ts`: no conflito de semente só `atualizadoEm` muda] Semente promovida pode ser rebaixada: um segundo Válido do mesmo órgão, domínio e tipo volta a semente para `observar`/ativa, mesmo se o admin a promoveu. Correção: no conflito da semente, atualizar só `atualizado_em` (`lib/scraper/padroes/repositorio.ts`, ~linha 129).
2. [RESOLVIDO em 2026-12-04: `baixarArquivo` consulta `linkBloqueado` antes de cada download e lança `UrlBloqueadaError`. Pendências da auditoria na seção "Estado da Fase 5"] Bloqueio da URL do PDF encontrada dentro da página HTML.
3. Selo "reconhecido" no card não implementado: o reconhecimento só grava no funil.
4. Limpeza de qualidade (auditoria, não bloqueante): `as any[]` e `col: any` novos em `lib/database/ddl.ts` (~linha 521), JSDoc de `prepararEdital` separado da função por `registrarReconhecimento` (`preparar-edital.ts`), normalização de `www.` diferente entre reconhecimento e padrões (`preparar-edital.ts`).
5. Marcação em lote: fora do escopo, fica para depois (decisão do usuário).
6. Fase 5 (aplicação no scraper): em andamento. Ver "Estado da Fase 5" no fim do arquivo.

Operação:
7. Migrações 0010 e 0011 (0012 não existe; a 0011 inclui links_bloqueados, colunas de validação e a chave nova de `padroes_edital`) ainda não estão no Postgres de produção. Aplicar em homologação antes, depois produção, com o SQL revisado. Não rodar `db:migrate` sem autorização.
8. Um comando de build e migração no servidor 173.249.31.48 falhou por timeout (saída 255). O usuário confirmou que a produção não recebeu nada desta sessão. Não repetir sem checar o estado do servidor e do banco.
9. Antes de qualquer deploy: conferir `SESSION_SECRET`, `SCAN_TOKEN` e `NEXT_PUBLIC_BASE_URL`.
10. Interface não verificada no navegador (fases 3 e 5a só têm testes de lógica e tipos).
11. Commit e `trail check`: nada foi commitado. O MCP `trail` não conecta nesta máquina (executável ausente no PATH).

Dados locais (SQLite, `data/db/editais.db`):
12. Backup feito antes de reabrir os excluídos: `data/db/editais.db.bak-2026-12-04-pre-reabrir`. Os 122 editais excluídos foram reabertos (`deleted_at` zerado). Os 39 bloqueados foram mantidos.
13. A busca local não achou editais novos. `itens_baixados` local está vazio, então a tela de documentos baixados não tem linhas para validar.
14. A lista de editais mostrou 55 cards, e o banco tem 211. Não investigado.

## Estado da Fase 5 (fim da sessão de 2026-12-04)

Decisões do usuário:
- Link direto fora do padrão em `aplicar`: opção A, vai para revisão humana (`duvida`), não é baixado.
- Pular o Jev: a resposta "SIM" não escolheu entre "sempre" e "só com mais de 20 acertos". Implementado o conservador: só pula com padrão de mais de 20 acertos (`ACERTOS_PARA_PULAR_JEV` em `lib/scraper/padroes/documento.ts`). **Confirmar com o usuário.**
- Whitelist, blacklist e palavras obrigatórias e proibidas dos padrões: não remover nenhum.

Feito (sem commit):
- Fase 0 parcial: `PadraoAtivo` com `modo` e `acertos` (`padroes/carregar.ts`, `padroes/casar.ts`); `padraoDecide` (só `aplicar` e não semente); `casarPadroes` ignora `www.`; `avaliarCabecalho` em `padroes/documento.ts`.
- Fase 1 parcial: ponto 2 em `observar` (registro `[observar] link fora do padrão`, em `preparar-edital.ts`).
- Fase 2: ponto 2 em `aplicar`. Link direto fora de todo padrão que decide não é baixado e vai para `duvida`. Etapa nova do funil: `padrao`.
- Fase 3: ponto 3 em `aplicar`. Palavra proibida no cabeçalho (primeiros 2.000 caracteres) descarta antes do Jev. Padrão com mais de 20 acertos cujo cabeçalho casa confirma e dispensa o Jev, desde que passe pela regra de grupos e de pertinência. Se um padrão confirma e outro proíbe, nenhum vale e o fluxo segue normal.
- Testes: `__tests__/padroes-casar.test.ts`, `__tests__/preparar-edital-observar.test.ts` (novo), `__tests__/padroes-documento.test.ts` (novo). Suíte: 97 arquivos, 716 testes passam. `tsc` limpo.

Pendente, em ordem sugerida:
1. Fase 0: `registrarItemBaixado` (`lib/scraper/itens-baixados.ts`, ~108-135) gravar `cabecalho` e `palavras_chave`. Sem isso, padrões gerados não têm regex de cabeçalho. Depois, regerar os padrões em dry-run.
2. Fase 0: `registrarTipoItem` devolver `tipoItem` (`preparar-edital.ts`).
3. Fase 1: registros `[observar]` para o ponto 1 (escolha do PDF) e o ponto 3 (palavra proibida e dispensa do Jev).
4. Fase 4: bônus e penalidade na escolha do PDF. `pdf-extractor.ts`, `escolherMelhorPdf` (~linhas 120-140); `extrairUrlPDF` recebe `metadata.padroes`; `OpcoesDownload.padroes?`. Testes em `pdf-extractor-selecao.test.ts`.
5. Auditoria, recomendado e não bloqueante: (a) a estratégia 2b busca a página de um `linkExterno` que não termina em `.pdf` sem checar bloqueio (`pdf-downloader.ts`, ~330-440); (b) `UrlBloqueadaError` cai nos `catch` existentes e aparece como falha comum no log. Dar log próprio nos catches das estratégias 1 e 2a.
6. Normalizar `www.` no `dominioDe` (`preparar-edital.ts`, ~linha 41). Ainda não alterado: mudar a chave quebra padrões já gravados. Antes, medir padrões e editais com `www.` no domínio.
7. Selo "reconhecido" no card (não iniciado).
8. Promoção de padrão de `observar` para `aplicar` pelo admin: não existe tela nem API. Hoje só pelo banco. Sem isso, nada da fase 2 e da fase 3 age em produção.

Operação (sem mudança):
- Migrações 0010 e 0011 não aplicadas em produção. Aplicar em homologação antes.
- Build e migração no servidor 173.249.31.48 deram timeout. Checar o estado antes de repetir.
- Conferir `SESSION_SECRET`, `SCAN_TOKEN` e `NEXT_PUBLIC_BASE_URL` antes de qualquer deploy.
- Interface não verificada no navegador.
- Nada commitado. O `trail` não conecta (executável ausente no PATH).

Ambiente de testes:
- O vitest 4 precisa de Node 20.19 ou superior. O `node` do PATH é o 18.16.
- Foi baixado um Node 22.23.5 temporário em `/private/tmp/claude-501/s/733207764281/scratchpad/node22/`, com SHA256 conferido. Rodar: `<esse node> node_modules/vitest/vitest.mjs run`.
- O `better-sqlite3` foi recompilado para Node 22. Com Node 18 ele não carrega. Para voltar, `npm rebuild better-sqlite3` com o Node que for usar.
- Recomendado: `.nvmrc` com `22` e `engines` no `package.json`. Não feito.
