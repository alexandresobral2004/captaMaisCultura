# Acompanhamento da busca em tempo real: tempo estimado e andamento por portal

Data: 2026-12-04. Escopo: a busca manual disparada em /editais (job de busca manual, `executarBuscaManual`).
A varredura agendada do `JobRunner` usa outro caminho e fica fora deste plano.

## Situação atual

- `buscarEditaisPortais` ([lib/scraper/fetcher.ts](../lib/scraper/fetcher.ts)) consulta os portais **em sequência**:
  6 coletores próprios (Prosas, Capta, FINEP, CNPq, CAPES, Min. Ciência), cada um num bloco copiado,
  e depois os portais `html` ativos pelo coletor genérico. Já monta um `statusPortais` por portal
  (nome, sucesso, retornados, tempo, erro), mas só imprime no console no fim.
- `executarBuscaManual` ([lib/scraper/busca-manual.ts](../lib/scraper/busca-manual.ts)) usa o acumulador
  ([lib/scraper/progresso-busca.ts](../lib/scraper/progresso-busca.ts)) e grava o snapshot em `jobs.progresso`
  a cada item. A tela ([components/editais/ProgressoBuscaEditais.tsx](../components/editais/ProgressoBuscaEditais.tsx))
  lê a cada 1,5 s por `/api/editais/busca/progresso`.
- Durante a coleta, o snapshot é gravado uma vez só (início), então a tela fica parada em
  "Consultando os portais cadastrados..." por todo o tempo de consulta aos portais.
- O `Edital` não guarda de qual portal veio.

## Mudança

### 1. Modelo de progresso (`progresso-busca.ts`)

Acrescentar ao `ProgressoBusca` (campos opcionais na leitura, para snapshots antigos):

```ts
type SituacaoPortal = 'aguardando' | 'consultando' | 'concluido' | 'falhou';
interface AndamentoPortal {
  nome: string;
  situacao: SituacaoPortal;
  encontrados: number;      // itens que o portal devolveu
  novos: number;            // viraram edital novo (útil, revisar ou edital)
  jaExistiam: number;
  descartados: number;
  segundos: number | null;  // tempo de consulta
  erro: string | null;
}
portais: AndamentoPortal[];
portalAtual: { indice: number; total: number } | null;  // "portal 12 de 51" na coleta
estimativaSegundos: number | null;                      // tempo restante da etapa atual
```

Novos métodos no acumulador (recebem um relógio injetável `agora: () => number`, para teste):

- `definirPortais(nomes)`: lista inicial, todos `aguardando`.
- `iniciarPortal(nome)` / `concluirPortal(nome, encontrados, segundos)` / `falharPortal(nome, erro, segundos)`.
- `registrarItem(resultado, titulo, portal?)`: além do total, soma no portal de origem.

Estimativa, calculada em `comPercentual` (já é o ponto que deriva o percentual):

- **Coleta:** média de segundos dos portais já terminados × portais que faltam.
  `null` até o primeiro portal terminar.
- **Processamento:** (tempo desde o início do processamento ÷ verificados) × (total − verificados).
  `null` até haver 3 itens verificados, para não mostrar número absurdo no começo.
- Concluída ou erro: `null`.

### 2. Coleta com aviso por portal (`fetcher.ts`)

- `buscarEditaisPortais(observador?)`, com `observador` opcional
  (`aoDefinirPortais`, `aoIniciarPortal`, `aoConcluirPortal`, `aoFalharPortal`). Sem observador, o comportamento é o de hoje.
- Trocar os 6 blocos copiados por uma lista `{ nome, coletar }` percorrida por uma função `consultarPortal`,
  a mesma usada pelos genéricos. Assim o aviso entra num lugar só, e o resumo no console continua saindo de `statusPortais`.
  Ordem, pausa de 1 s entre genéricos, filtro de `deletedAt` e mensagens de log ficam iguais.
- A lista completa (6 próprios + genéricos ativos) é montada antes da primeira consulta, para a tela já mostrar "1 de N".
- O retorno continua `Edital[]`: o `JobRunner` também chama esta função e 8 testes a simulam devolvendo lista.
  A origem de cada edital vai pelo observador: `aoConcluirPortal(nome, { encontrados, segundos, idsEditais })`,
  e a busca manual monta o `Map<id, portal>` com isso. Sem coluna nova no banco; vale só para a execução.
  O `JobRunner` não passa observador e não muda.

### 3. Busca manual (`busca-manual.ts`)

- Passar o observador ligado ao acumulador e gravar o snapshot a cada início e fim de portal
  (hoje só grava no começo da coleta).
- Montar `portalDoEdital: Map<id, nome>` a partir de `aoConcluirPortal` e, no laço de processamento,
  passar `portalDoEdital.get(edital.id)` para `registrarItem`.

### 4. Tela (`ProgressoBuscaEditais.tsx`)

- Linha de situação:
  - coleta: "Consultando *Secult CE* (portal 12 de 51) · faltam ~4 min";
  - processamento: "Verificando: *título* · faltam ~6 min".
  - Sem estimativa ainda: "calculando o tempo restante...". Arredondar para minutos; abaixo de 1 min, "menos de 1 min".
- Tabela "Andamento por portal" num `<details>` aberto durante a busca:
  colunas Portal | Situação | Encontrados | Novos | Já existiam | Descartados | Tempo.
  - Situação com texto e cor (não só cor): Aguardando, Consultando, Concluído, Falhou.
  - Linha que falhou mostra a mensagem de erro abaixo do nome.
  - Portal concluído com 0 encontrados fica destacado em âmbar ("nada encontrado"), que é o caso que hoje fica escondido.
  - Rolagem própria (altura máxima) para 51 portais não empurrarem a página.
- Snapshot antigo sem `portais`: tabela não aparece; o resto funciona como hoje.

### 5. Botão "Parar busca" (cancelamento cooperativo)

Hoje não há como parar uma busca pela tela. O worker roda em outro processo, então o pedido vai pelo banco
e o worker confere entre um passo e outro.

- **Banco:** coluna `cancelamento_pedido_em text null` em `jobs`. Migração Postgres nova
  (`lib/database/migrations-pg/0012_...`, seguindo o padrão da 0011, com snapshot/journal) e o mesmo campo no
  schema Drizzle e no DDL do SQLite (`lib/database/schema.ts`, `lib/database/ddl.ts`).
- **Repositório (`job-repository.ts`):** `pedirCancelamento(id)` grava a data se o job estiver PENDENTE ou RODANDO
  (idempotente: pedir duas vezes não muda nada); `cancelamentoPedido(id): Promise<boolean>`.
- **Rota `POST /api/editais/busca/cancelar`** (body `{ jobId }`, mesma autenticação das rotas de busca):
  - job PENDENTE: encerra na hora (job ERRO com `erroDetalhes` `[{"mensagem":"Cancelada pelo usuário"}]`,
    busca `erro` com a mesma mensagem). Erro não conta no limite semanal.
  - job RODANDO: só grava o pedido; o worker encerra.
  - job já terminado: 409 com mensagem clara. Job inexistente: 404.
- **Busca manual:** função `verificarCancelamento()` chamada antes de cada portal (pelo observador do fetcher, que
  pode lançar) e antes de cada item do processamento. Se houver pedido, lança `BuscaCancelada`.
  No `catch`: etapa `cancelada` no progresso, busca `erro` com mensagem "Cancelada pelo usuário",
  e o job termina em ERRO com essa mensagem (não vira "erro fatal" no log).
  O que já foi salvo até ali fica salvo (editais coletados e verificados).
- **Limite conhecido:** o pedido é atendido no próximo passo. Se um portal lento estiver no meio da consulta,
  a busca para quando ele terminar. A tela mostra "Parando... a busca termina o passo atual".
- **Progresso:** `EtapaBusca` ganha `'cancelada'`; a rota de progresso mapeia job ERRO cuja mensagem é a de
  cancelamento para `cancelada`. Na tela, cancelada é neutra (cinza), não vermelha, e conta como fim da busca
  para o fluxo de `components/editais/fluxo-busca.ts`.
- **Tela:** botão secundário "Parar busca" no painel enquanto a etapa for coletando ou processando, com
  confirmação (`components/ui/confirm-dialog.tsx`): "Parar a busca? O que já foi encontrado fica salvo."
  Depois do clique, o botão fica desabilitado com "Parando...".

## Testes (comportamento, antes do código)

- Cancelamento: job PENDENTE encerra na hora; job RODANDO grava o pedido e a busca para antes do próximo
  portal e antes do próximo item, com etapa `cancelada` e mensagem certa; pedir duas vezes é idempotente;
  job concluído devolve 409; inexistente devolve 404.

- `progresso-busca-acumulador.test.ts`:
  ciclo de portais (aguardando → consultando → concluído/falhou); contagem por portal em `registrarItem`;
  estimativa na coleta e no processamento com relógio falso; `null` antes do mínimo de amostras e no fim.
- `busca-manual-progresso.test.ts`: com o fetcher simulado chamando o observador, o snapshot gravado
  traz os portais e as contagens por portal; snapshot gravado ao iniciar e concluir cada portal.
- Teste do fetcher: um portal que lança erro vira `falhou` e os seguintes continuam; sem observador, a
  lista de editais devolvida é a mesma de antes.
- Rota de progresso: snapshot antigo (sem `portais`) continua sendo servido sem erro.

## Riscos e decisões

- **Gravações a mais no banco:** 2 por portal (≈100 numa busca de 51 portais), pequenas, somadas às que
  já existem por item. Aceitável; não precisa de limitação.
- **Estimativa imprecisa:** portais têm tempos muito diferentes (Prosas é lento), então a estimativa da
  coleta oscila. Por isso o "~" e a recalibração a cada portal. Não há estimativa do total da busca antes
  de saber quantos itens vieram; a tela mostra só a da etapa atual, e diz isso.
- **Refatorar os 6 blocos** é a parte com mais chance de regressão; os testes do fetcher acima cobrem.

## Fora do escopo

- Varredura agendada (`JobRunner`), registro de log ao vivo (item 3 da conversa), guardar o portal de origem no banco.
