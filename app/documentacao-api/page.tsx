import { headers } from "next/headers";

export const dynamic = "force-dynamic";
export const metadata = { title: "API de editais | Capta+" };

const pre = {
  background: "#0f172a",
  color: "#e2e8f0",
  padding: "1rem",
  borderRadius: "8px",
  overflowX: "auto" as const,
  fontSize: "0.85rem",
  lineHeight: 1.5,
};
const tabela = { borderCollapse: "collapse" as const, width: "100%", fontSize: "0.9rem" };
const celula = { border: "1px solid #e2e8f0", padding: "0.5rem 0.75rem", textAlign: "left" as const, verticalAlign: "top" as const };

function Tabela({ linhas, cabecalho }: { cabecalho: string[]; linhas: string[][] }) {
  return (
    <table style={tabela}>
      <thead>
        <tr>{cabecalho.map((c) => <th key={c} style={{ ...celula, background: "#f1f5f9" }}>{c}</th>)}</tr>
      </thead>
      <tbody>
        {linhas.map((l) => (
          <tr key={l[0]}>{l.map((c, i) => <td key={i} style={celula}>{i === 0 ? <code>{c}</code> : c}</td>)}</tr>
        ))}
      </tbody>
    </table>
  );
}

export default function DocumentacaoApiPage() {
  const h = headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "app.captamais.org";
  const protocolo = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const base = `${protocolo}://${host}/api/public/v1`;

  return (
    <main style={{ maxWidth: 920, margin: "0 auto", padding: "2rem 1.25rem 4rem", lineHeight: 1.6, color: "#0f172a", fontFamily: "system-ui, sans-serif" }}>
      <h1>API de editais do Capta+</h1>
      <p>
        Consulta de editais abertos em JSON, para integração com outros sistemas. Cada sistema recebe uma chave
        própria, fornecida pela equipe do Capta+.
      </p>
      <p>URL base: <code>{base}</code></p>

      <h2>Autenticação</h2>
      <p>Envie a chave em todo pedido, em um destes headers. Chave na URL não é aceita.</p>
      <pre style={pre}>{`X-API-Key: capta_live_SUA_CHAVE
# ou
Authorization: Bearer capta_live_SUA_CHAVE`}</pre>
      <p>Chave ausente, inválida, bloqueada ou revogada retorna <code>401</code>.</p>

      <h2>Listar editais</h2>
      <p><code>GET {base}/editais</code></p>
      <p>Só retornam editais <strong>abertos</strong> (prazo não vencido), não excluídos e não rejeitados na validação.</p>
      <Tabela
        cabecalho={["Parâmetro", "Descrição"]}
        linhas={[
          ["page", "Página, a partir de 1. Padrão 1."],
          ["limit", "Itens por página. Padrão 20, máximo 100 (valores maiores são reduzidos a 100)."],
          ["atualizadoDesde", "Data ISO 8601 (ex.: 2026-12-22T00:00:00Z). Só editais atualizados desde essa data."],
          ["orgao", "Texto contido no nome do órgão (busca parcial)."],
          ["areaTematica", "Uma das áreas temáticas do edital."],
          ["modalidade", "Modalidade, igualdade exata."],
        ]}
      />
      <h3>Exemplo</h3>
      <pre style={pre}>{`curl -H "X-API-Key: capta_live_SUA_CHAVE" \\
  "${base}/editais?limit=50&page=1"`}</pre>
      <pre style={pre}>{`{
  "success": true,
  "data": [
    {
      "id": "…",
      "titulo": "Edital de Fomento à Cultura 2027",
      "orgao": "Secretaria da Cultura",
      "link": "https://portal.exemplo.gov.br/edital",
      "pdfUrl": "https://portal.exemplo.gov.br/edital.pdf",
      "dataLimite": "2027-03-15",
      "dataPublicacao": "2026-12-10",
      "valor": "R$ 500.000,00",
      "valorMin": 10000,
      "valorMax": 50000,
      "modalidade": "Fomento",
      "abrangencia": "Estadual",
      "areasTematicas": ["Música", "Artes visuais"],
      "tipoProponente": ["Pessoa jurídica"],
      "atualizadoEm": "2026-12-20T14:03:11.000Z"
    }
  ],
  "pagination": { "page": 1, "limit": 50, "total": 120, "pages": 3 },
  "meta": { "timestamp": "2026-12-22T21:30:00.000Z", "version": "1.0.0" }
}`}</pre>

      <h2>Buscar um edital</h2>
      <p><code>GET {base}/editais/{"{id}"}</code></p>
      <p>Retorna <code>{"{ \"success\": true, \"data\": { … } }"}</code> com os mesmos campos. Edital inexistente, encerrado ou rejeitado retorna <code>404</code>.</p>

      <h2>Campos</h2>
      <Tabela
        cabecalho={["Campo", "Descrição"]}
        linhas={[
          ["id", "Identificador do edital."],
          ["titulo, orgao", "Título e órgão responsável."],
          ["link", "Página do edital no portal de origem."],
          ["pdfUrl", "Endereço do PDF no portal de origem (a API não hospeda o arquivo). Pode ser nulo."],
          ["dataLimite", "Prazo de inscrição (AAAA-MM-DD)."],
          ["dataPublicacao", "Data de publicação, quando conhecida."],
          ["valor, valorMin, valorMax", "Valor em texto e faixa numérica, quando informados."],
          ["modalidade, abrangencia", "Classificação do edital."],
          ["areasTematicas, tipoProponente", "Listas de textos (vazias se não classificado)."],
          ["atualizadoEm", "Última atualização (ISO 8601)."],
        ]}
      />

      <h2>Sincronização incremental</h2>
      <p>
        Na primeira carga, percorra <code>page=1, 2, 3…</code> até <code>page</code> passar de{" "}
        <code>pagination.pages</code>. Depois, guarde o horário da última sincronização e consulte com{" "}
        <code>atualizadoDesde</code> para baixar só o que mudou.
      </p>

      <h2>Limites e erros</h2>
      <Tabela
        cabecalho={["Status", "Quando"]}
        linhas={[
          ["400", "Parâmetro inválido (ex.: atualizadoDesde que não é data)."],
          ["401", "Chave ausente, inválida, bloqueada ou revogada."],
          ["404", "Edital não encontrado ou fora da lista pública."],
          ["429", "Mais de 60 pedidos por minuto por chave, ou 20 tentativas com chave inválida por minuto por IP. O header Retry-After indica os segundos de espera."],
        ]}
      />
      <p>Os pedidos aceitos respondem com <code>Cache-Control: private, max-age=60</code>.</p>

      <h2>Webhook (opcional)</h2>
      <p>
        Se um endereço https for cadastrado para o sistema, o Capta+ envia <code>POST</code> a cada edital novo
        cadastrado, com o corpo abaixo. O envio tem timeout de 5 s, uma nova tentativa e não segue redirecionamentos.
        Trate o aviso como &quot;edital descoberto&quot;: a validação automática pode marcá-lo como inválido depois, e ele
        sai da API.
      </p>
      <pre style={pre}>{`POST https://seu-sistema.exemplo/webhook
Content-Type: application/json
X-Capta-Timestamp: 1766437800
X-Capta-Signature: 9f2c…(hex)

{ "evento": "edital.novo", "edital": { …mesmos campos da listagem… } }`}</pre>
      <p>
        A assinatura é o HMAC-SHA256, em hex, de <code>{"`${timestamp}.${corpo}`"}</code> com o segredo do webhook (mostrado
        uma vez, ao cadastrar). Confira a assinatura e recuse timestamps com mais de 5 minutos.
      </p>
      <pre style={pre}>{`const crypto = require("crypto");

function webhookValido(corpoCru, timestamp, assinatura, segredo) {
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const esperado = crypto.createHmac("sha256", segredo).update(\`\${timestamp}.\${corpoCru}\`).digest("hex");
  const a = Buffer.from(esperado), b = Buffer.from(assinatura);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}`}</pre>
      <p>Use o corpo cru da requisição (antes de interpretar o JSON) para calcular a assinatura. Responda com status 2xx.</p>
    </main>
  );
}
