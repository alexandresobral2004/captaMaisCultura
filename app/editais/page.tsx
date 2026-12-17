'use client';

export const dynamic = 'force-dynamic';

import { useState, useEffect, useCallback } from 'react';
import { MainLayout } from "@/components/layout/main-layout";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Search, ArrowRight, RefreshCw, AlertTriangle, FileSpreadsheet, ListChecks, AlertCircle, Trash2, FileUp } from "lucide-react";
import { ProcessingOverlay } from "@/components/ui/processing-overlay";
import { EditalReviewPanel } from "@/components/EditalReviewPanel";
import { FiltrosEditaisSidebar } from "@/components/editais/FiltrosEditaisSidebar";
import { filtrarEOrdenarEditais, FILTROS_INICIAIS, type FiltrosEditais } from "@/lib/editais/filtros";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { AnaliseEditalDrawer } from "@/components/editais/AnaliseEditalDrawer";
import type { Edital } from "@/components/editais/tipos";
import { ProgressoBuscaEditais } from "@/components/editais/ProgressoBuscaEditais";
import { enfileirarBuscaManual, mensagemFinal } from "@/components/editais/fluxo-busca";
import type { ProgressoBusca as ProgressoBuscaTipo } from "@/lib/scraper/progresso-busca";
import { UploadPdfModal } from "@/components/editais/UploadPdfModal";
import { formatarDataBr } from '@/lib/utils/formatar-data';
import type { SituacaoBusca } from '@/lib/scraper/controle-busca';
import type { MotorBusca } from '@/lib/busca-failfast/tipos';

function stripHtmlTags(html: string): string {
  if (!html) return '';
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function formatarValorBRL(valor: string | number | null | undefined): string {
  if (valor === null || valor === undefined) return 'Não informado';
  if (typeof valor === 'number') {
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(valor);
  }
  const str = String(valor).trim();
  if (!str) return 'Não informado';
  if (str.includes(',') && (str.includes('R$') || str.includes('.'))) {
    return str;
  }
  const apenasNumeros = str.replace(/[R$\s]/g, '');
  let parseable = apenasNumeros;
  if (apenasNumeros.includes(',') && !apenasNumeros.includes('.')) {
    parseable = apenasNumeros.replace(',', '.');
  }
  const num = parseFloat(parseable);
  if (isNaN(num)) {
    return str;
  }
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(num);
}

/** Rótulo da validação manual; NULL é "Não avaliado". */
const rotuloValidacao = (valor: 'valido' | 'invalido' | null | undefined): string =>
  valor === 'valido' ? 'Válido' : valor === 'invalido' ? 'Inválido' : 'Não avaliado';

export default function EditaisPage() {
  const [editais, setEditais] = useState<Edital[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'explorar' | 'revisao'>('explorar');
  const [searching, setSearching] = useState(false);
  const [analyzing, setAnalyzing] = useState<string | null>(null);
  const [reanalyzing, setReanalyzing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [paraExcluir, setParaExcluir] = useState<{ id: string; titulo: string } | null>(null);
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const [confirmarLote, setConfirmarLote] = useState<"excluir" | null>(null);
  const [excluindoLote, setExcluindoLote] = useState(false);
  
  const [filtros, setFiltros] = useState<FiltrosEditais>(FILTROS_INICIAIS);

  // Estado para Edital Selecionado na IA
  const [editalSelecionado, setEditalSelecionado] = useState<Edital | null>(null);

  // Estado para edição dinâmica de campos do modal

  // Estados para Upload de PDF
  const [showUploadModal, setShowUploadModal] = useState(false);

  // Carrega os editais do banco local
  const fetchEditais = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/editais', { cache: 'no-store' });
      if (!res.ok) throw new Error('Falha ao recuperar dados dos editais.');
      const data = await res.json();
      setEditais(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  // Busca editais apenas do banco de dados (NÃO faz scraping automático)
  useEffect(() => {
    fetchEditais();
  }, []);


  // Busca de novos editais: no máximo 2 por semana (controlado no servidor)
  const [situacaoBusca, setSituacaoBusca] = useState<SituacaoBusca | null>(null);
  const [resumoBusca, setResumoBusca] = useState<string | null>(null);
  // Busca parada pelo usuário: o resumo fica em tom neutro, e não de sucesso
  const [resumoBuscaCancelada, setResumoBuscaCancelada] = useState(false);
  const [jobBusca, setJobBusca] = useState<string | null>(null);
  const [motorBusca, setMotorBusca] = useState<MotorBusca>('legado');
  const [motorInicializado, setMotorInicializado] = useState(false);

  const carregarSituacaoBusca = useCallback(async () => {
    try {
      const res = await fetch('/api/editais/busca/situacao', { cache: 'no-store' });
      if (res.ok) {
        const dados: SituacaoBusca = await res.json();
        setSituacaoBusca(dados);
        if (!motorInicializado && dados.motorPadrao) {
          setMotorBusca(dados.motorPadrao);
          setMotorInicializado(true);
        }
      }
    } catch {
      /* o botão fica sem contador */
    }
  }, [motorInicializado]);

  useEffect(() => {
    carregarSituacaoBusca();
  }, [carregarSituacaoBusca]);

  // A busca roda no worker: aqui só enfileira e acompanha pelo jobId até a etapa final
  const handleBuscarEditais = async () => {
    setSearching(true);
    setError(null);
    setResumoBusca(null);
    try {
      const padraoAmbiente = situacaoBusca?.motorPadrao ?? 'legado';
      const precisaEnviarMotor = motorBusca !== padraoAmbiente || motorBusca === 'failfast';
      const r = precisaEnviarMotor
        ? await enfileirarBuscaManual(fetch, { motor: motorBusca })
        : await enfileirarBuscaManual();
      if (!r.ok) {
        setError(r.mensagem);
        setSearching(false);
        carregarSituacaoBusca();
        return;
      }
      setJobBusca(r.jobId);
    } catch (err) {
      setError((err as Error).message);
      setSearching(false);
      carregarSituacaoBusca();
    }
  };

  const handleFimBusca = (progresso: ProgressoBuscaTipo) => {
    setJobBusca(null);
    setSearching(false);
    if (progresso.etapa === 'erro') setError(mensagemFinal(progresso));
    else {
      setResumoBusca(mensagemFinal(progresso));
      setResumoBuscaCancelada(progresso.etapa === 'cancelada');
    }
    fetchEditais();
    carregarSituacaoBusca();
  };

  // Re-analisa um edital manualmente
  const handleAnalisarEdital = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setAnalyzing(id);
    try {
      const res = await fetch('/api/editais/analisar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id })
      });
      if (res.ok) {
        await fetchEditais();
      } else {
        const data = await res.json();
        const errorMsg = typeof data.error === 'object' && data.error !== null && 'message' in data.error
          ? data.error.message
          : (typeof data.error === 'string' ? data.error : null);
        setError(errorMsg || 'Erro ao analisar edital.');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAnalyzing(null);
    }
  };

  // Re-analisa com IA completa (endpoint de re-análise)
  const handleReanalisarEdital = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setReanalyzing(id);
    try {
      const res = await fetch(`/api/v1/editais/${id}/reanalyze`, {
        method: 'POST'
      });
      if (res.ok) {
        await fetchEditais();
      } else {
        const data = await res.json();
        const errorMsg = typeof data.error === 'object' && data.error !== null && 'message' in data.error
          ? data.error.message
          : (typeof data.error === 'string' ? data.error : null);
        setError(errorMsg || 'Erro ao re-analisar edital.');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setReanalyzing(null);
    }
  };

  // Deleta um edital do banco e remove PDFs
  const pedirExclusao = (id: string, titulo: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setParaExcluir({ id, titulo });
  };

  // Vencido não volta mais; os demais podem voltar numa busca futura se reaparecerem num portal
  const confirmarExclusao = async () => {
    if (!paraExcluir) return;
    const { id } = paraExcluir;
    setDeleting(id);
    try {
      const res = await fetch(`/api/v1/editais/${id}`, {
        method: 'DELETE',
      });
      
      if (res.ok) {
        setError(null);
        await fetchEditais();
      } else {
        const data = await res.json();
        const errorMsg = typeof data.error === 'object' && data.error !== null && 'message' in data.error
          ? data.error.message
          : (typeof data.error === 'string' ? data.error : null);
        setError(errorMsg || 'Erro ao deletar edital.');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDeleting(null);
      setParaExcluir(null);
    }
  };

  const alternarSelecao = (id: string) => {
    setSelecionados(prev => {
      const novo = new Set(prev);
      if (novo.has(id)) novo.delete(id); else novo.add(id);
      return novo;
    });
  };

  // Exclui todos os selecionados de uma vez
  const confirmarExclusaoLote = async () => {
    const ids = selecionadosVisiveis;
    if (ids.length === 0 || !confirmarLote) return;
    setExcluindoLote(true);
    try {
      const res = await fetch('/api/v1/editais', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error?.message || 'Erro ao excluir os editais selecionados.');
        return;
      }
      const falhas: { id: string }[] = data.data?.falhas ?? [];
      setError(falhas.length > 0 ? `${falhas.length} edital(is) não puderam ser excluídos.` : null);
      setSelecionados(new Set(falhas.map(f => f.id)));
      await fetchEditais();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setExcluindoLote(false);
      setConfirmarLote(null);
    }
  };

  // Validação manual: só admin e editor marcam; o leitor vê o selo. O servidor também barra.
  const [papelUsuario, setPapelUsuario] = useState<string | null>(null);
  const [validandoId, setValidandoId] = useState<string | null>(null);
  const [invalidando, setInvalidando] = useState<{ id: string; motivo: string } | null>(null);
  const [sugestao, setSugestao] = useState<{ id: string; palavras: string[]; regex: string | null } | null>(null);
  const podeValidar = papelUsuario === 'admin' || papelUsuario === 'editor';

  useEffect(() => {
    fetch('/api/v1/usuarios/me')
      .then((res) => (res.ok ? res.json() : null))
      .then((dados) => setPapelUsuario(dados?.role ?? null))
      .catch(() => setPapelUsuario(null));
  }, []);

  const aplicarValidacao = async (id: string, status: 'valido' | 'invalido', motivo?: string) => {
    setValidandoId(id);
    setError(null);
    setSugestao(null);
    try {
      const corpo = status === 'invalido' && motivo?.trim() ? { status, motivo: motivo.trim() } : { status };
      const res = await fetch(`/api/v1/editais/${id}/validacao`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(corpo),
      });
      const dados = await res.json().catch(() => null);
      if (!res.ok) {
        setError(dados?.error ?? 'Não foi possível salvar a validação. Tente de novo.');
        return;
      }
      setEditais(prev => prev.map(e => e.id === id ? { ...e, validacaoEdital: status, validacaoEditalMotivo: corpo.motivo ?? null } : e));
      setInvalidando(null);
      const dadosSugestao = dados?.data?.sugestao;
      if (status === 'invalido' && dadosSugestao) {
        setSugestao({ id, palavras: dadosSugestao.palavrasAusentes ?? [], regex: dadosSugestao.regexExclusao ?? null });
      }
    } catch {
      setError('Erro de conexão ao salvar a validação. Tente de novo.');
    } finally {
      setValidandoId(null);
    }
  };

  const handleUpdateCategoriaArea = async (id: string, novaCategoria: string) => {
    try {
      const res = await fetch(`/api/v1/editais/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoriaArea: novaCategoria }),
      });
      if (res.ok) {
        setEditais(prev => prev.map(e => e.id === id ? { ...e, categoriaArea: novaCategoria } : e));
      } else {
        const data = await res.json();
        setError(data.error?.message || 'Erro ao atualizar a área do edital.');
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const editaisFiltrados = filtrarEOrdenarEditais(editais, filtros);
  // Só conta a seleção do que está visível com os filtros atuais
  const idsVisiveis = editaisFiltrados.map(e => e.id);
  const selecionadosVisiveis = idsVisiveis.filter(id => selecionados.has(id));
  const todosVisiveisSelecionados = idsVisiveis.length > 0 && selecionadosVisiveis.length === idsVisiveis.length;
  const validadosNaSelecao = editaisFiltrados.filter(e => selecionados.has(e.id) && e.validacaoEdital === 'valido').length;
  const mensagemExclusaoLote = `Excluir ${selecionadosVisiveis.length} edital(is)? Os PDFs serão removidos. Os vencidos, os fora do escopo e os marcados como inválidos não voltam mais; os demais podem voltar numa busca futura se reaparecerem num portal.${validadosNaSelecao > 0 ? ` Atenção: ${validadosNaSelecao} deles foram validados como edital válido.` : ''}`;
  const alternarTodos = () => {
    setSelecionados(todosVisiveisSelecionados ? new Set() : new Set(idsVisiveis));
  };

  return (
    <MainLayout>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
        
        {/* Header com Ação Premium de Recarga/Busca IA */}
        <div style={{ display: 'flex', justifyContent: 'between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }} className="flex justify-between items-center">
          <div>
            <h2 className="dashboard-title">Explorar Editais</h2>
            <p className="dashboard-subtitle">
              Encontre oportunidades reais de captação abertas com análise inteligente por IA
            </p>
          </div>
          
          <div style={{ display: 'flex', gap: '0.75rem' }}>
            <Button 
              variant="outline" 
              onClick={() => setShowUploadModal(true)}
              style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}
            >
              <FileUp style={{ width: '0.875rem', height: '0.875rem' }} />
              Upload PDF
            </Button>
            
            <Button 
              variant="outline" 
              onClick={fetchEditais} 
              disabled={loading || searching}
              style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}
            >
              <RefreshCw className={loading ? "animate-spin" : ""} style={{ width: '0.875rem', height: '0.875rem' }} />
              Atualizar
            </Button>
            
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '0.25rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                {situacaoBusca?.failFastDisponivel !== false && (
                  <select
                    aria-label="Selecionar motor de busca de editais"
                    value={motorBusca}
                    disabled={searching}
                    onChange={(e) => setMotorBusca(e.target.value as MotorBusca)}
                    style={{
                      height: '2.25rem',
                      padding: '0 0.625rem',
                      borderRadius: 'var(--radius-md, 0.375rem)',
                      border: '1px solid var(--color-border, #cbd5e1)',
                      background: 'var(--color-surface, transparent)',
                      color: 'var(--color-text, inherit)',
                      fontSize: 'var(--font-size-xs, 0.75rem)',
                      cursor: searching ? 'not-allowed' : 'pointer',
                    }}
                    title="Alterne entre o motor atual e o novo motor Fail-Fast para testar; volte para Padrão a qualquer momento"
                  >
                    <option value="legado">Motor: Padrão (Atual)</option>
                    <option value="failfast">Motor: Fail-Fast (Teste)</option>
                  </select>
                )}
                <Button
                  onClick={handleBuscarEditais}
                  disabled={searching || (situacaoBusca !== null && !situacaoBusca.podeBuscar)}
                  style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}
                >
                  <Search className={searching ? 'animate-pulse' : ''} style={{ width: '0.875rem', height: '0.875rem' }} />
                  {searching ? 'Buscando novos editais...' : 'Buscar novos editais'}
                </Button>
              </div>
              {situacaoBusca && (
                <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}>
                  {situacaoBusca.emAndamento
                    ? 'Uma busca está em andamento.'
                    : situacaoBusca.restantes > 0
                      ? `${situacaoBusca.restantes} de ${situacaoBusca.limite} buscas disponíveis esta semana`
                      : `Limite da semana atingido. Libera em ${formatarDataBr(situacaoBusca.liberadaEm)}.`}
                </span>
              )}
              {resumoBusca && (
                <span style={{ fontSize: 'var(--font-size-xs)', color: resumoBuscaCancelada ? 'var(--color-text-muted, #64748b)' : 'var(--color-success, #16a34a)' }}>{resumoBusca}</span>
              )}
            </div>
          </div>
        </div>

        {/* Tabs de Navegação */}
        <div style={{ display: 'flex', gap: '1.5rem', borderBottom: '1px solid var(--color-border)', margin: '0 0.5rem -0.5rem 0.5rem' }}>
          <button
            onClick={() => setActiveTab('explorar')}
            style={{
              padding: '0.75rem 0.5rem',
              fontSize: 'var(--font-size-sm)',
              fontWeight: 600,
              color: activeTab === 'explorar' ? 'var(--color-primary)' : 'var(--color-text-muted)',
              background: 'transparent',
              border: 'none',
              borderBottom: activeTab === 'explorar' ? '2px solid var(--color-primary)' : '2px solid transparent',
              cursor: 'pointer',
              marginBottom: '-1px',
              transition: 'all 0.15s ease',
              display: 'flex',
              alignItems: 'center',
              gap: '0.375rem'
            }}
          >
            <Search style={{ width: '0.875rem', height: '0.875rem' }} />
            Explorar Editais
          </button>
          <button
            onClick={() => setActiveTab('revisao')}
            style={{
              padding: '0.75rem 0.5rem',
              fontSize: 'var(--font-size-sm)',
              fontWeight: 600,
              color: activeTab === 'revisao' ? 'var(--color-primary)' : 'var(--color-text-muted)',
              background: 'transparent',
              border: 'none',
              borderBottom: activeTab === 'revisao' ? '2px solid var(--color-primary)' : '2px solid transparent',
              cursor: 'pointer',
              marginBottom: '-1px',
              transition: 'all 0.15s ease',
              display: 'flex',
              alignItems: 'center',
              gap: '0.375rem'
            }}
          >
            <ListChecks style={{ width: '0.875rem', height: '0.875rem' }} />
            Revisão Humana
          </button>
        </div>

        {activeTab === 'explorar' ? (
          <>
            {error && (
          <div style={{ 
            backgroundColor: '#fef2f2', 
            border: '1px solid #fee2e2', 
            borderRadius: 'var(--radius-md)', 
            padding: '1rem', 
            color: 'var(--color-danger)',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem'
          }}>
            <AlertTriangle style={{ width: '1.25rem', height: '1.25rem' }} />
            <span>{error}</span>
          </div>
        )}

        <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap' }}>
          
          <FiltrosEditaisSidebar filtros={filtros} onChange={setFiltros} />

          {/* Grid de Editais Encontrados */}
          <div style={{ flex: 1, minWidth: '320px' }}>
            
            {loading ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '4rem 0', gap: '1rem' }}>
                <RefreshCw className="animate-spin" style={{ width: '2.5rem', height: '2.5rem', color: 'var(--color-primary)' }} />
                <p className="text-gray-600">Carregando editais reais do banco...</p>
              </div>
            ) : searching ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '4rem 0', gap: '1rem', textAlign: 'center' }}>
                <RefreshCw className="animate-spin" style={{ width: '3rem', height: '3rem', color: 'var(--color-primary)' }} />
                <h4 style={{ fontWeight: 600, fontSize: '1.25rem' }}>Buscando editais... pode levar alguns minutos</h4>
                <p className="text-gray-600" style={{ maxWidth: '450px' }}>
                  A inteligência artificial do Capta+ está baixando os editais abertos, extraindo o conteúdo textual do PDF e analisando requisitos obrigatórios e itens financiáveis.
                </p>
              </div>
            ) : editaisFiltrados.length === 0 ? (
              <Card style={{ padding: '3rem', textAlign: 'center' }}>
                <FileSpreadsheet style={{ width: '3rem', height: '3rem', margin: '0 auto 1rem', color: 'var(--color-gray-400)' }} />
                <h3 style={{ fontSize: 'var(--font-size-lg)', fontWeight: 600, marginBottom: '0.5rem' }}>Nenhum Edital Aberto Encontrado</h3>
                <p className="text-gray-600" style={{ maxWidth: '400px', margin: '0 auto 1.5rem' }}>
                  Nenhum edital com os filtros selecionados ou no momento estão fechados.
                </p>
              </Card>
            ) : (
              <>
              <div
                style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem',
                  marginBottom: '1rem', padding: '0.5rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)',
                }}
              >
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: 'var(--font-size-sm)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={todosVisiveisSelecionados}
                    ref={el => { if (el) el.indeterminate = selecionadosVisiveis.length > 0 && !todosVisiveisSelecionados; }}
                    onChange={alternarTodos}
                    aria-label="Selecionar todos os editais da lista"
                  />
                  {selecionadosVisiveis.length > 0
                    ? `${selecionadosVisiveis.length} de ${idsVisiveis.length} selecionados`
                    : `Selecionar todos (${idsVisiveis.length})`}
                </label>
                <Button
                  variant="outline"
                  disabled={selecionadosVisiveis.length === 0 || excluindoLote}
                  onClick={() => setConfirmarLote('excluir')}
                  style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--color-danger)' }}
                >
                  <Trash2 style={{ width: '0.875rem', height: '0.875rem' }} />
                  Excluir selecionados
                </Button>
              </div>
<div className="editais-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '1.5rem' }}>
                {editaisFiltrados.map((edital) => {
                  const isAnalisado = edital.statusAnalise === 'analisado';
                  const isErro = edital.statusAnalise === 'erro' || edital.statusAnalise === 'sem_pdf';
                  const isDescartado = edital.statusAnalise === 'descartado';
                  const isPendente = edital.statusAnalise === 'pendente' || edital.statusAnalise === 'pdf_baixado';
                  const isUpload = edital.fonteConteudo === 'pdf_upload';
                  const score = edital.analiseIA?.scoreAdequacao;
                  
                  return (
                    <Card key={edital.id} style={{ display: 'flex', flexDirection: 'column', height: '100%', transition: 'all 0.2s', border: isAnalisado ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid var(--color-gray-200)' }}>
                      <CardHeader>
                        <div className="flex items-center justify-between" style={{ marginBottom: '0.5rem', display: 'flex', justifyContent: 'space-between' }}>
                          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                            <input
                              type="checkbox"
                              checked={selecionados.has(edital.id)}
                              onChange={() => alternarSelecao(edital.id)}
                              onClick={(e) => e.stopPropagation()}
                              aria-label={`Selecionar "${edital.titulo}"`}
                            />
                            <Badge variant="success">
                              {edital.status}
                            </Badge>
                            {isUpload && (
                              <Badge variant="default" style={{ backgroundColor: 'rgba(168, 85, 247, 0.1)', color: '#9333ea', border: '1px solid rgba(168, 85, 247, 0.3)', fontSize: '0.65rem', padding: '0.125rem 0.375rem' }}>
                                📤 Upload
                              </Badge>
                            )}
                          </div>
                          
                          {/* Badges de Análise */}
                          {isAnalisado ? (
                            <Badge variant="default" style={{ backgroundColor: 'rgba(37, 99, 235, 0.1)', color: 'var(--color-primary)', border: '1px solid rgba(37, 99, 235, 0.2)' }}>
                              ✨ IA ({score || 0}%)
                            </Badge>
                          ) : isErro ? (
                            <Badge 
                              variant="danger" 
                              style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}
                              title={edital.erroAnalise || 'Não foi possível analisar este edital'}
                            >
                              <AlertCircle style={{ width: '0.75rem', height: '0.75rem' }} /> {edital.statusAnalise === 'sem_pdf' ? 'Sem documento' : 'Falha na análise'}
                            </Badge>
                          ) : isDescartado ? (
                            <Badge variant="default" title={edital.erroAnalise || 'O documento não parece um edital'} style={{ backgroundColor: 'transparent', color: 'var(--color-gray-600)', border: '1px solid var(--color-gray-300)' }}>
                              Não parece edital
                            </Badge>
                          ) : isPendente ? (
                            <Badge variant="default" style={{ backgroundColor: 'transparent', color: 'var(--color-warning)', border: '1px solid var(--color-warning)' }}>
                              <RefreshCw className="animate-spin" style={{ width: '0.75rem', height: '0.75rem', marginRight: '0.25rem' }} /> Pendente
                            </Badge>
                          ) : (
                            <Badge variant="default" style={{ backgroundColor: 'transparent', color: 'var(--color-gray-600)', border: '1px solid var(--color-gray-300)' }}>Não Analisado</Badge>
                          )}
                        </div>
                        
                        <CardTitle style={{ fontSize: 'var(--font-size-lg)', lineHeight: 1.25, minHeight: '2.5rem' }}>
                          <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            {edital.codigo && (
                              <Badge variant="default" style={{ fontSize: '0.65rem', padding: '0.125rem 0.375rem', fontWeight: 600, backgroundColor: 'var(--color-gray-100)', color: 'var(--color-gray-600)', border: '1px solid var(--color-gray-300)' }}>
                                {edital.codigo}
                              </Badge>
                            )}
                            <span style={{ flex: 1 }}>{edital.titulo}</span>
                          </span>
                        </CardTitle>
                        <p className="text-sm text-gray-600" style={{ marginTop: '0.25rem' }}>{edital.orgao}</p>
                        <div style={{ marginTop: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                          <span className="text-xs text-slate-500 font-medium dark:text-slate-400">Área:</span>
                          <select
                            value={edital.categoriaArea || 'Cultura'}
                            onChange={(e) => handleUpdateCategoriaArea(edital.id, e.target.value)}
                            onClick={(e) => e.stopPropagation()}
                            className="text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-blue-500 font-medium text-slate-800 dark:text-slate-200"
                          >
                            <option value="Cultura">🎭 Cultura</option>
                            <option value="Pesquisa">🔬 Pesquisa e Tecnologia</option>
                            <option value="Esporte">⚽ Esporte</option>
                            <option value="Infraestrutura">🚧 Infraestrutura</option>
                            <option value="Outros">📁 Outros</option>
                          </select>
                        </div>
                        <div onClick={(e) => e.stopPropagation()} style={{ marginTop: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                          <span className="text-xs text-slate-500 font-medium dark:text-slate-400">Validação:</span>
                          {podeValidar ? (
                            <select
                              aria-label={`Validação do edital ${edital.titulo}`}
                              value={edital.validacaoEdital ?? ''}
                              disabled={validandoId === edital.id}
                              onChange={(e) => {
                                if (e.target.value === 'invalido') setInvalidando({ id: edital.id, motivo: '' });
                                else if (e.target.value === 'valido') aplicarValidacao(edital.id, 'valido');
                              }}
                              className="text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-blue-500 font-medium text-slate-800 dark:text-slate-200"
                            >
                              <option value="" disabled>Não avaliado</option>
                              <option value="valido">Válido</option>
                              <option value="invalido">Inválido</option>
                            </select>
                          ) : (
                            <span className="text-xs font-medium text-slate-800 dark:text-slate-200">{rotuloValidacao(edital.validacaoEdital)}</span>
                          )}
                          {validandoId === edital.id && <span className="text-xs text-slate-500">Salvando…</span>}
                        </div>
                        {invalidando?.id === edital.id && (
                          <div onClick={(e) => e.stopPropagation()} style={{ marginTop: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            <label htmlFor={`motivo-${edital.id}`} className="text-xs font-medium text-slate-700 dark:text-slate-300">Motivo (opcional)</label>
                            <input
                              id={`motivo-${edital.id}`}
                              type="text"
                              maxLength={500}
                              value={invalidando.motivo}
                              onChange={(e) => setInvalidando({ id: edital.id, motivo: e.target.value })}
                              className="text-sm border border-slate-300 dark:border-slate-600 rounded px-2 py-1 bg-white dark:bg-slate-800"
                            />
                            <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                              <button type="button" onClick={() => setInvalidando(null)} className="text-xs px-3 py-1 rounded border border-slate-300 text-slate-700">Cancelar</button>
                              <button type="button" onClick={() => aplicarValidacao(edital.id, 'invalido', invalidando.motivo)} disabled={validandoId === edital.id} className="text-xs px-3 py-1 rounded bg-red-600 text-white font-medium">Marcar como inválido</button>
                            </div>
                          </div>
                        )}
                        {sugestao?.id === edital.id && (
                          <div role="status" onClick={(e) => e.stopPropagation()} className="text-xs text-slate-700 dark:text-slate-300" style={{ marginTop: '0.5rem' }}>
                            <p>Edital marcado como inválido e o link não será baixado de novo.</p>
                            {sugestao.palavras.length > 0 && <p>Palavras do título ausentes nos válidos: {sugestao.palavras.join(', ')}</p>}
                            {sugestao.regex && <p>Padrão de exclusão sugerido: <code>{sugestao.regex}</code></p>}
                          </div>
                        )}
                      </CardHeader>
                      
                      <CardContent style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'between' }}>
                        <p className="text-sm text-gray-600 line-clamp-3" style={{ marginBottom: '1.5rem', flexGrow: 1 }}>
                          {stripHtmlTags(edital.analiseIA?.resumo || edital.descricao)}
                        </p>
                        
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1.5rem', borderTop: '1px dashed var(--color-gray-200)', paddingTop: '1rem' }}>
                          <div className="flex items-center justify-between text-sm" style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span className="text-gray-600">Valor Estimado:</span>
                            <span className="font-semibold text-gray-900 line-clamp-1 text-right" style={{ maxWidth: '60%' }} title={formatarValorBRL(edital.valor)}>{formatarValorBRL(edital.valor)}</span>
                          </div>
                          <div className="flex items-center justify-between text-sm" style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span className="text-gray-600">Data de Fechamento:</span>
                            <span className="font-semibold text-gray-900" style={{ color: 'var(--color-warning)' }}>{formatarDataBr(edital.dataLimite)}</span>
                          </div>
                        </div>

<div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                          {isAnalisado ? (
                            <>
                              <Button 
                                variant="default" 
                                className="w-full"
                                onClick={() => setEditalSelecionado(edital)}
                                style={{
                                  flex: 1,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: '0.25rem',
                                  fontWeight: 500,
                                  background: 'var(--color-primary)',
                                  color: 'white',
                                  border: 'none'
                                }}
                              >
                                Ver Catálogo IA
                                <ArrowRight style={{ width: '0.875rem', height: '0.875rem' }} />
                              </Button>
                              <Button
                                variant="outline"
                                onClick={(e) => handleReanalisarEdital(edital.id, e)}
                                disabled={reanalyzing === edital.id}
                                style={{
                                  flex: 0,
                                  padding: '0.5rem',
                                  color: 'var(--color-primary)',
                                  borderColor: 'var(--color-primary)'
                                }}
                                title="Re-analisar com IA"
                              >
                                {reanalyzing === edital.id ? (
                                  <RefreshCw className="animate-spin" style={{ width: '1rem', height: '1rem' }} />
                                ) : (
                                  <RefreshCw style={{ width: '1rem', height: '1rem' }} />
                                )}
                              </Button>
                              <Button 
                                variant="outline"
                                onClick={(e) => pedirExclusao(edital.id, edital.titulo, e)}
                                disabled={deleting === edital.id}
                                style={{ 
                                  flex: 0,
                                  padding: '0.5rem',
                                  color: 'var(--color-danger)',
                                  borderColor: 'var(--color-danger)'
                                }}
                                title="Deletar este edital"
                              >
                                <Trash2 style={{ width: '1rem', height: '1rem' }} />
                              </Button>
                            </>
) : (
                            <>
                              <Button 
                                variant="outline" 
                                className="w-full"
                                onClick={() => setEditalSelecionado(edital)}
                                style={{ flex: 1, padding: '0 0.5rem' }}
                              >
                                Detalhes
                              </Button>
                              <Button 
                                variant="default"
                                onClick={(e) => handleAnalisarEdital(edital.id, e)}
                                disabled={analyzing === edital.id}
                                style={{ 
                                  flex: 1, 
                                  padding: '0 0.5rem', 
                                  background: 'var(--color-primary)',
                                  color: 'white',
                                  border: 'none'
                                }}
                              >
                                {analyzing === edital.id ? 'Analisando...' : 'Analisar'}
                              </Button>
                              <Button
                                variant="outline"
                                onClick={(e) => handleReanalisarEdital(edital.id, e)}
                                disabled={reanalyzing === edital.id}
                                style={{
                                  flex: 0,
                                  padding: '0.5rem',
                                  color: 'var(--color-primary)',
                                  borderColor: 'var(--color-primary)'
                                }}
                                title="Re-analisar com IA completa"
                              >
                                {reanalyzing === edital.id ? (
                                  <RefreshCw className="animate-spin" style={{ width: '1rem', height: '1rem' }} />
                                ) : (
                                  <RefreshCw style={{ width: '1rem', height: '1rem' }} />
                                )}
                              </Button>
                              <Button 
                                variant="outline"
                                onClick={(e) => pedirExclusao(edital.id, edital.titulo, e)}
                                disabled={deleting === edital.id}
                                style={{ 
                                  flex: 0,
                                  padding: '0.5rem',
                                  color: 'var(--color-danger)',
                                  borderColor: 'var(--color-danger)'
                                }}
                                title="Deletar este edital"
                              >
                                <Trash2 style={{ width: '1rem', height: '1rem' }} />
                              </Button>
                            </>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
              </>
            )}
          </div>

        </div>
          </>
        ) : (
          <EditalReviewPanel />
        )}

      </div>

      <AnaliseEditalDrawer
        edital={editalSelecionado}
        excluindo={deleting === editalSelecionado?.id}
        onFechar={() => setEditalSelecionado(null)}
        onExcluir={(e) => {
          setParaExcluir({ id: e.id, titulo: e.titulo });
          setEditalSelecionado(null);
        }}
      />
      <ConfirmDialog
        aberto={paraExcluir !== null}
        titulo="Excluir edital"
        mensagem={`Excluir "${paraExcluir?.titulo ?? ''}"? O PDF também será removido. Se o prazo já venceu, ele não volta mais; senão, pode voltar numa busca futura se reaparecer num portal.`}
        textoConfirmar="Excluir"
        perigoso
        carregando={deleting !== null}
        onConfirmar={() => confirmarExclusao()}
        onCancelar={() => setParaExcluir(null)}
      />
      <ConfirmDialog
        aberto={confirmarLote !== null}
        titulo="Excluir editais selecionados"
        mensagem={mensagemExclusaoLote}
        textoConfirmar={`Excluir ${selecionadosVisiveis.length}`}
        perigoso
        carregando={excluindoLote}
        onConfirmar={confirmarExclusaoLote}
        onCancelar={() => setConfirmarLote(null)}
      />
      <UploadPdfModal aberto={showUploadModal} onFechar={() => setShowUploadModal(false)} onProcessado={fetchEditais} />
      
      <ProgressoBuscaEditais ativo={searching} jobId={jobBusca} onFinal={handleFimBusca} />

      <ProcessingOverlay
        isOpen={analyzing !== null || reanalyzing !== null}
        title={reanalyzing !== null ? "Re-analisando Edital com IA..." : "Analisando Edital com IA..."}
        message="A inteligência artificial está lendo o arquivo PDF, dividindo o conteúdo em partes (chunks) e extraindo resumos, prazos, elegibilidade, valores e requisitos de conformidade. Aguarde, pois isso pode levar até 1 minuto."
      />
    </MainLayout>
  );
}

