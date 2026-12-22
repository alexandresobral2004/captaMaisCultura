"use client";

import { useState, useEffect } from "react";
import { MainLayout } from "@/components/layout/main-layout";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { KeyRound, Copy, Plus } from "lucide-react";
import { useConfirm } from "@/contexts/confirm-context";

interface ChaveApi {
  id: string;
  nome: string;
  prefixo: string;
  ativa: boolean;
  webhookUrl: string | null;
  criadaEm: string;
  ultimoUsoEm: string | null;
  revogadaEm: string | null;
}

interface ChaveCriada {
  chave: string;
  webhookSegredo: string | null;
}

export default function ChavesApiPage() {
  const confirmar = useConfirm();
  const [chaves, setChaves] = useState<ChaveApi[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState("");
  const [nome, setNome] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [recemCriada, setRecemCriada] = useState<ChaveCriada | null>(null);
  const [copiado, setCopiado] = useState("");
  const [origem, setOrigem] = useState("");

  const carregarChaves = async () => {
    try {
      setCarregando(true);
      const response = await fetch("/api/v1/chaves-api");
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || "Erro ao carregar sistemas");
      setChaves(data.data);
    } catch (err: any) {
      setErro(err.message);
    } finally {
      setCarregando(false);
    }
  };

  useEffect(() => {
    setOrigem(window.location.origin);
    carregarChaves();
  }, []);

  const handleCriar = async () => {
    if (!nome.trim()) {
      setErro("Informe o nome do sistema");
      return;
    }
    try {
      setSalvando(true);
      setErro("");
      const response = await fetch("/api/v1/chaves-api", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nome, webhookUrl: webhookUrl || undefined }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || "Erro ao criar chave");
      setRecemCriada({ chave: data.data.chave, webhookSegredo: data.data.webhookSegredo });
      setNome("");
      setWebhookUrl("");
      carregarChaves();
    } catch (err: any) {
      setErro(err.message);
    } finally {
      setSalvando(false);
    }
  };

  const handleAtivar = async (chave: ChaveApi) => {
    const acao = chave.ativa ? "bloquear" : "liberar";
    if (!(await confirmar(`Deseja ${acao} o acesso de "${chave.nome}"?`))) return;
    await fetch(`/api/v1/chaves-api/${chave.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ativa: !chave.ativa }),
    });
    carregarChaves();
  };

  const handleRevogar = async (chave: ChaveApi) => {
    if (!(await confirmar(`Revogar a chave de "${chave.nome}"? Essa ação não pode ser desfeita.`))) return;
    await fetch(`/api/v1/chaves-api/${chave.id}`, { method: "DELETE" });
    carregarChaves();
  };

  const copiar = async (texto: string, rotulo: string) => {
    await navigator.clipboard.writeText(texto);
    setCopiado(rotulo);
    setTimeout(() => setCopiado(""), 2000);
  };

  const situacao = (chave: ChaveApi) => {
    if (chave.revogadaEm) return <Badge variant="danger">Revogada</Badge>;
    if (!chave.ativa) return <Badge variant="warning">Bloqueada</Badge>;
    return <Badge variant="success">Ativa</Badge>;
  };

  return (
    <MainLayout>
      <div style={{ display: "flex", flexDirection: "column", gap: "2rem" }}>
        <div>
          <h2 className="dashboard-title">Acesso à API de editais</h2>
          <p className="dashboard-subtitle">
            Cada sistema que consome os editais recebe uma chave própria. A chave aparece uma única vez, na criação.
          </p>
        </div>

        <Card>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
            <strong>Link da API para enviar aos sistemas</strong>
            <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
              <code style={{ wordBreak: "break-all", flex: 1 }}>{origem}/api/public/v1/editais</code>
              <Button variant="outline" onClick={() => copiar(`${origem}/api/public/v1/editais`, "link")}>
                <Copy style={{ width: "1rem", height: "1rem", marginRight: "0.25rem" }} />
                {copiado === "link" ? "Copiado" : "Copiar"}
              </Button>
            </div>
            <span style={{ fontSize: "var(--font-size-sm)" }}>
              Um edital: <code>{origem}/api/public/v1/editais/{"{id}"}</code>. Envie a chave do sistema no header{" "}
              <code>X-API-Key</code> (ou <code>Authorization: Bearer</code>). Filtros: <code>page</code>,{" "}
              <code>limit</code> (máx. 100), <code>atualizadoDesde</code>, <code>orgao</code>,{" "}
              <code>areaTematica</code>, <code>modalidade</code>.
            </span>
            <code style={{ wordBreak: "break-all", fontSize: "var(--font-size-sm)" }}>
              {`curl -H "X-API-Key: SUA_CHAVE" "${origem}/api/public/v1/editais?limit=50"`}
            </code>
            <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
              <span>Documentação completa (pública):</span>
              <a href="/documentacao-api" target="_blank" rel="noreferrer"><code>{origem}/documentacao-api</code></a>
              <Button variant="outline" onClick={() => copiar(`${origem}/documentacao-api`, "docs")}>
                {copiado === "docs" ? "Copiado" : "Copiar"}
              </Button>
            </div>
          </div>
        </Card>

        {erro && (
          <div style={{
            padding: "0.75rem 1rem",
            backgroundColor: "#fef2f2",
            border: "1px solid #fecaca",
            borderRadius: "var(--radius-md)",
            color: "#dc2626",
            fontSize: "var(--font-size-sm)",
          }}>
            {erro}
          </div>
        )}

        {recemCriada && (
          <Card>
            <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
              <strong>Guarde agora. Esta chave não será mostrada de novo.</strong>
              <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
                <code style={{ wordBreak: "break-all", flex: 1 }}>{recemCriada.chave}</code>
                <Button variant="outline" onClick={() => copiar(recemCriada.chave, "chave")}>
                  <Copy style={{ width: "1rem", height: "1rem", marginRight: "0.25rem" }} />
                  {copiado === "chave" ? "Copiada" : "Copiar"}
                </Button>
              </div>
              {recemCriada.webhookSegredo && (
                <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
                  <span>Segredo do webhook:</span>
                  <code style={{ wordBreak: "break-all", flex: 1 }}>{recemCriada.webhookSegredo}</code>
                  <Button variant="outline" onClick={() => copiar(recemCriada.webhookSegredo!, "segredo")}>
                    {copiado === "segredo" ? "Copiado" : "Copiar"}
                  </Button>
                </div>
              )}
              <div>
                <Button variant="ghost" onClick={() => setRecemCriada(null)}>Já guardei</Button>
              </div>
            </div>
          </Card>
        )}

        <Card>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
            <strong>Novo sistema</strong>
            <Input placeholder="Nome do sistema" value={nome} onChange={(e) => setNome(e.target.value)} />
            <Input
              placeholder="URL do webhook (opcional, https)"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
            />
            <div>
              <Button onClick={handleCriar} disabled={salvando}>
                <Plus style={{ width: "1rem", height: "1rem", marginRight: "0.25rem" }} />
                {salvando ? "Criando..." : "Criar chave"}
              </Button>
            </div>
          </div>
        </Card>

        <Card>
          {carregando ? (
            <p>Carregando...</p>
          ) : chaves.length === 0 ? (
            <p>Nenhum sistema cadastrado.</p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", fontSize: "var(--font-size-sm)" }}>
                <thead>
                  <tr>
                    <th align="left">Sistema</th>
                    <th align="left">Chave</th>
                    <th align="left">Webhook</th>
                    <th align="left">Situação</th>
                    <th align="left">Último uso</th>
                    <th align="right">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {chaves.map((chave) => (
                    <tr key={chave.id}>
                      <td>{chave.nome}</td>
                      <td><code>{chave.prefixo}...</code></td>
                      <td>{chave.webhookUrl ?? "—"}</td>
                      <td>{situacao(chave)}</td>
                      <td>{chave.ultimoUsoEm ? new Date(chave.ultimoUsoEm).toLocaleString("pt-BR") : "Nunca"}</td>
                      <td align="right">
                        {!chave.revogadaEm && (
                          <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end" }}>
                            <Button variant="outline" size="sm" onClick={() => handleAtivar(chave)}>
                              {chave.ativa ? "Bloquear" : "Liberar"}
                            </Button>
                            <Button variant="danger" size="sm" onClick={() => handleRevogar(chave)}>
                              <KeyRound style={{ width: "0.875rem", height: "0.875rem", marginRight: "0.25rem" }} />
                              Revogar
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </MainLayout>
  );
}
