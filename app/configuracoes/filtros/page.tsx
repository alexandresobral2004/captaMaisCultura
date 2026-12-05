'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { MainLayout } from '@/components/layout/main-layout';
import { TermTag } from '@/components/ui/term-tag';
import { PipelineVisualizer, PipelineStepStatus } from '@/components/ui/pipeline-step';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/contexts/toast-context';
import { SimuladorFiltros } from '@/components/filtros/SimuladorFiltros';
import type { ToastType } from '@/components/ui/toast';
import {
  Filter,
  ShieldCheck,
  ShieldX,
  AlertTriangle,
  Plus,
  Search,
  ChevronRight,
  Trash2,
  FlaskConical,
  Minus,
  Palette,
} from 'lucide-react';

// ─── Types ───────────────────────────────────────────────────────────────────

type Categoria = 'tecnologia' | 'contexto_institucional' | 'contexto_geral';

interface WhitelistData {
  tecnologia: string[];
  contexto_institucional: string[];
  contexto_geral: string[];
}

interface BlacklistData {
  blacklist: string[];
  excecoes: Record<string, string[]>;
}

type ListaCultura = 'termos' | 'excluir';

interface CulturaData {
  termos: string[];
  excluir: string[];
}

interface FiltrosStats {
  totalWhitelist: number;
  totalBlacklist: number;
  totalComExcecoes: number;
  totalSemExcecoes: number;
  coberturaPorCategoria: { tecnologia: number; contexto_institucional: number; contexto_geral: number };
}


// ─── Category labels ──────────────────────────────────────────────────────────

const CATEGORIA_LABELS: Record<Categoria, string> = {
  tecnologia: 'Tecnologia',
  contexto_institucional: 'Contexto Institucional',
  contexto_geral: 'Contexto Geral',
};

const ROTULO_LISTA_CULTURA: Record<ListaCultura, string> = {
  termos: 'Termos de cultura',
  excluir: 'Não é edital (excluir)',
};

const GENERIC_TERMS = ['edital', 'projeto', 'programa', 'solução', 'ferramenta', 'bolsa', 'auxílio', 'investimento'];

// ─── Page ─────────────────────────────────────────────────────────────────────

type TabId = 'whitelist' | 'blacklist' | 'cultura' | 'simulador';

export default function FiltrosPage() {
  const { showToast } = useToast();
  const addToast = useCallback(
    (type: ToastType, title: string, message?: string) => showToast({ type, title, message, duration: 4000 }),
    [showToast]
  );

  // Data state
  const [whitelist, setWhitelist] = useState<WhitelistData | null>(null);
  const [blacklist, setBlacklist] = useState<BlacklistData | null>(null);
  const [stats, setStats] = useState<FiltrosStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<TabId>('whitelist');

  // ── Whitelist state ──
  const [whitelistSearch, setWhitelistSearch] = useState('');
  const [activeCategoria, setActiveCategoria] = useState<Categoria>('tecnologia');
  const [novoTermoWL, setNovoTermoWL] = useState('');
  const [addingWL, setAddingWL] = useState(false);

  // ── Cultura state ──
  const [cultura, setCultura] = useState<CulturaData | null>(null);
  const [listaCultura, setListaCultura] = useState<ListaCultura>('termos');
  const [novoTermoCult, setNovoTermoCult] = useState('');
  const [addingCult, setAddingCult] = useState(false);

  // ── Blacklist state ──
  const [blacklistSearch, setBlacklistSearch] = useState('');
  const [expandedTermos, setExpandedTermos] = useState<Set<string>>(new Set());
  const [novoTermoBL, setNovoTermoBL] = useState('');
  const [addingBL, setAddingBL] = useState(false);
  const [addingExcecaoFor, setAddingExcecaoFor] = useState<string | null>(null);
  const [novaExcecao, setNovaExcecao] = useState('');

  // ─── Load data ──────────────────────────────────────────────────────────────

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/v1/filtros');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro desconhecido');
      setWhitelist(data.whitelist);
      setBlacklist(data.blacklist);
      setCultura(data.cultura);
      setStats(data.stats);
    } catch (err: any) {
      addToast('error', 'Falha ao carregar filtros', err.message);
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => { loadData(); }, [loadData]);

  // ─── Cultura actions ─────────────────────────────────────────────────────────

  const handleAddCultura = async () => {
    const termo = novoTermoCult.trim().toLowerCase();
    if (!termo) return;
    setAddingCult(true);
    try {
      const res = await fetch('/api/v1/filtros/cultura', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lista: listaCultura, termo }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      setCultura((prev) => {
        if (!prev) return prev;
        const lista = [...prev[listaCultura], termo].sort((a, b) => a.localeCompare(b, 'pt-BR'));
        return { ...prev, [listaCultura]: lista };
      });
      setNovoTermoCult('');
      addToast('success', 'Termo adicionado', `"${termo}" adicionado em ${ROTULO_LISTA_CULTURA[listaCultura]}`);
    } catch (err: any) {
      addToast('error', 'Erro ao adicionar', err.message);
    } finally {
      setAddingCult(false);
    }
  };

  const handleRemoveCultura = async (lista: ListaCultura, termo: string) => {
    try {
      const res = await fetch('/api/v1/filtros/cultura', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lista, termo }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      setCultura((prev) => {
        if (!prev) return prev;
        return { ...prev, [lista]: prev[lista].filter((t) => t !== termo) };
      });
      addToast('success', 'Termo removido', `"${termo}" removido de ${ROTULO_LISTA_CULTURA[lista]}`);
    } catch (err: any) {
      addToast('error', 'Erro ao remover', err.message);
    }
  };

  // ─── Whitelist actions ───────────────────────────────────────────────────────

  const handleAddWhitelist = async () => {
    const termo = novoTermoWL.trim().toLowerCase();
    if (!termo) return;
    setAddingWL(true);
    try {
      const res = await fetch('/api/v1/filtros/whitelist', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoria: activeCategoria, termo }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      setWhitelist((prev) => {
        if (!prev) return prev;
        const lista = [...prev[activeCategoria], termo].sort((a, b) => a.localeCompare(b, 'pt-BR'));
        return { ...prev, [activeCategoria]: lista };
      });
      setStats((prev) => prev ? { ...prev, totalWhitelist: prev.totalWhitelist + 1, coberturaPorCategoria: { ...prev.coberturaPorCategoria, [activeCategoria]: prev.coberturaPorCategoria[activeCategoria] + 1 } } : prev);
      setNovoTermoWL('');
      addToast('success', 'Termo adicionado', `"${termo}" adicionado em ${CATEGORIA_LABELS[activeCategoria]}`);
    } catch (err: any) {
      addToast('error', 'Erro ao adicionar', err.message);
    } finally {
      setAddingWL(false);
    }
  };

  const handleRemoveWhitelist = async (categoria: Categoria, termo: string) => {
    try {
      const res = await fetch('/api/v1/filtros/whitelist', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoria, termo }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      setWhitelist((prev) => {
        if (!prev) return prev;
        return { ...prev, [categoria]: prev[categoria].filter((t) => t !== termo) };
      });
      setStats((prev) => prev ? { ...prev, totalWhitelist: prev.totalWhitelist - 1, coberturaPorCategoria: { ...prev.coberturaPorCategoria, [categoria]: prev.coberturaPorCategoria[categoria] - 1 } } : prev);
      addToast('success', 'Termo removido', `"${termo}" removido de ${CATEGORIA_LABELS[categoria]}`);
    } catch (err: any) {
      addToast('error', 'Erro ao remover', err.message);
    }
  };

  // ─── Blacklist actions ───────────────────────────────────────────────────────

  const handleAddBlacklist = async () => {
    const termo = novoTermoBL.trim().toLowerCase();
    if (!termo) return;
    setAddingBL(true);
    try {
      const res = await fetch('/api/v1/filtros/blacklist', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tipo: 'termo', termo }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      setBlacklist((prev) => {
        if (!prev) return prev;
        const lista = [...prev.blacklist, termo].sort((a, b) => a.localeCompare(b, 'pt-BR'));
        return { ...prev, blacklist: lista };
      });
      setStats((prev) => prev ? { ...prev, totalBlacklist: prev.totalBlacklist + 1, totalSemExcecoes: prev.totalSemExcecoes + 1 } : prev);
      setNovoTermoBL('');
      addToast('success', 'Termo adicionado à blacklist', `"${termo}" bloqueará editais com esse conteúdo`);
    } catch (err: any) {
      addToast('error', 'Erro ao adicionar', err.message);
    } finally {
      setAddingBL(false);
    }
  };

  const handleRemoveBlacklist = async (termo: string) => {
    try {
      const res = await fetch('/api/v1/filtros/blacklist', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tipo: 'termo', termo }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      const hadExcecoes = (blacklist?.excecoes[termo]?.length ?? 0) > 0;
      setBlacklist((prev) => {
        if (!prev) return prev;
        const novasExcecoes = { ...prev.excecoes };
        delete novasExcecoes[termo];
        return { blacklist: prev.blacklist.filter((t) => t !== termo), excecoes: novasExcecoes };
      });
      setStats((prev) => prev ? {
        ...prev,
        totalBlacklist: prev.totalBlacklist - 1,
        totalComExcecoes: hadExcecoes ? prev.totalComExcecoes - 1 : prev.totalComExcecoes,
        totalSemExcecoes: !hadExcecoes ? prev.totalSemExcecoes - 1 : prev.totalSemExcecoes,
      } : prev);
      addToast('success', 'Termo removido', `"${termo}" removido da blacklist`);
    } catch (err: any) {
      addToast('error', 'Erro ao remover', err.message);
    }
  };

  const handleAddExcecao = async (termo: string) => {
    const excecao = novaExcecao.trim().toLowerCase();
    if (!excecao) return;
    try {
      const res = await fetch('/api/v1/filtros/blacklist', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tipo: 'excecao', termo, excecao }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      const eraVazia = (blacklist?.excecoes[termo]?.length ?? 0) === 0;
      setBlacklist((prev) => {
        if (!prev) return prev;
        const lista = [...(prev.excecoes[termo] || []), excecao].sort((a, b) => a.localeCompare(b, 'pt-BR'));
        return { ...prev, excecoes: { ...prev.excecoes, [termo]: lista } };
      });
      if (eraVazia) {
        setStats((prev) => prev ? { ...prev, totalComExcecoes: prev.totalComExcecoes + 1, totalSemExcecoes: prev.totalSemExcecoes - 1 } : prev);
      }
      setNovaExcecao('');
      setAddingExcecaoFor(null);
      addToast('success', 'Exceção adicionada', `"${excecao}" agora neutraliza "${termo}"`);
    } catch (err: any) {
      addToast('error', 'Erro ao adicionar exceção', err.message);
    }
  };

  const handleRemoveExcecao = async (termo: string, excecao: string) => {
    try {
      const res = await fetch('/api/v1/filtros/blacklist', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tipo: 'excecao', termo, excecao }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      const excecoesRestantes = (blacklist?.excecoes[termo] || []).filter((e) => e !== excecao);
      setBlacklist((prev) => {
        if (!prev) return prev;
        const novasExcecoes = { ...prev.excecoes };
        if (excecoesRestantes.length === 0) {
          delete novasExcecoes[termo];
        } else {
          novasExcecoes[termo] = excecoesRestantes;
        }
        return { ...prev, excecoes: novasExcecoes };
      });
      if (excecoesRestantes.length === 0) {
        setStats((prev) => prev ? { ...prev, totalComExcecoes: prev.totalComExcecoes - 1, totalSemExcecoes: prev.totalSemExcecoes + 1 } : prev);
      }
      addToast('success', 'Exceção removida', `"${excecao}" removida de "${termo}"`);
    } catch (err: any) {
      addToast('error', 'Erro ao remover exceção', err.message);
    }
  };

  // ─── Filtered lists ───────────────────────────────────────────────────────────

  const filteredWhitelistTerms = whitelist
    ? Array.from(new Set(whitelist[activeCategoria]))
        .filter((t) =>
          whitelistSearch ? t.toLowerCase().includes(whitelistSearch.toLowerCase()) : true
        )
        .sort((a, b) => a.localeCompare(b, 'pt-BR'))
    : [];

  const filteredBlacklistTerms = blacklist
    ? Array.from(new Set(blacklist.blacklist))
        .filter((t) =>
          blacklistSearch ? t.toLowerCase().includes(blacklistSearch.toLowerCase()) : true
        )
        .sort((a, b) => a.localeCompare(b, 'pt-BR'))
    : [];

  // ─── Pipeline steps config ────────────────────────────────────────────────────

  const getPipelineSteps = () => [
    {
      step: 1,
      label: 'Whitelist',
      description: `${stats?.coberturaPorCategoria.tecnologia ?? '–'} termos tech • ${stats?.coberturaPorCategoria.contexto_institucional ?? '–'} institucionais • ${stats?.coberturaPorCategoria.contexto_geral ?? '–'} gerais`,
    },
    {
      step: 2,
      label: 'Blacklist',
      description: `${stats?.totalBlacklist ?? '–'} termos • Score > 45 bloqueia • ${stats?.totalSemExcecoes ?? '–'} sem exceção`,
    },
    {
      step: 3,
      label: 'IA (OpenAI)',
      description: 'Classificação final — chamada apenas se etapas 1 e 2 passarem',
    },
  ];

  // ─── Render ───────────────────────────────────────────────────────────────────

  return (
    <MainLayout>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>

        {/* Header */}
        <div>
          <h2 className="dashboard-title" style={{ display: 'flex', alignItems: 'center', gap: '0.625rem' }}>
            <Filter style={{ width: '1.75rem', height: '1.75rem', color: 'var(--color-primary)' }} />
            Filtros de Editais
          </h2>
          <p className="dashboard-subtitle">
            Controle o que o sistema baixa e o que descarta — whitelist, blacklist e exceções contextuais.
          </p>
        </div>

        {/* Stats */}
        {loading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '2rem' }}>
            <Spinner />
          </div>
        ) : (
          <>
            <div className="filtros-stats-grid">
              <div className="filtros-stat-card">
                <span className="filtros-stat-value" style={{ color: 'var(--color-primary)' }}>
                  {stats?.totalWhitelist ?? '–'}
                </span>
                <span className="filtros-stat-label">Termos na Whitelist</span>
              </div>
              <div className="filtros-stat-card">
                <span className="filtros-stat-value" style={{ color: '#dc2626' }}>
                  {stats?.totalBlacklist ?? '–'}
                </span>
                <span className="filtros-stat-label">Termos que descartam o edital</span>
              </div>
              <div className="filtros-stat-card">
                <span className="filtros-stat-value" style={{ color: '#059669' }}>
                  {stats?.totalComExcecoes ?? '–'}
                </span>
                <span className="filtros-stat-label">Com Exceções Mapeadas</span>
              </div>
              <div className="filtros-stat-card">
                <span className="filtros-stat-value" style={{ color: '#d97706' }}>
                  {stats?.totalSemExcecoes ?? '–'}
                </span>
                <span className="filtros-stat-label">Sem Exceção (⚠️ risco)</span>
              </div>
            </div>

            {/* Pipeline visual */}
            <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg)', padding: '1.5rem', background: 'var(--color-background)', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              <div>
                <p style={{ fontSize: 'var(--font-size-sm)', fontWeight: 600, marginBottom: '0.75rem', color: 'var(--color-text-primary)' }}>
                  Pipeline de Classificação
                </p>
                <PipelineVisualizer steps={getPipelineSteps()} />
              </div>
              
              <div style={{ borderTop: '1px dashed var(--color-border)', paddingTop: '1.25rem' }}>
                <p style={{ fontSize: 'var(--font-size-xs)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--color-text-muted)', marginBottom: '0.75rem' }}>
                  Regras de Ação por Pontuação da Blacklist
                </p>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1rem' }}>
                  
                  {/* Score 1 - 20 */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.375rem', padding: '0.875rem', border: '1px solid #bfdbfe', borderRadius: 'var(--radius-md)', backgroundColor: '#eff6ff' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ fontSize: 'var(--font-size-xs)', fontWeight: 700, padding: '0.125rem 0.375rem', borderRadius: 'var(--radius-sm)', backgroundColor: '#3b82f6', color: 'white' }}>
                        1 a 20 pts
                      </span>
                      <strong style={{ fontSize: 'var(--font-size-sm)', color: '#1e3a8a' }}>Penalização Leve</strong>
                    </div>
                    <p style={{ fontSize: 'var(--font-size-xs)', color: '#1e40af', lineHeight: 1.4, margin: 0 }}>
                      O edital recebe uma penalidade sutil, mas <strong>segue normalmente</strong> para a etapa de análise com IA.
                    </p>
                  </div>

                  {/* Score 21 - 45 */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.375rem', padding: '0.875rem', border: '1px solid #fef08a', borderRadius: 'var(--radius-md)', backgroundColor: '#fefcbf' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ fontSize: 'var(--font-size-xs)', fontWeight: 700, padding: '0.125rem 0.375rem', borderRadius: 'var(--radius-sm)', backgroundColor: '#eab308', color: 'white' }}>
                        21 a 45 pts
                      </span>
                      <strong style={{ fontSize: 'var(--font-size-sm)', color: '#713f12' }}>Revisão Necessária</strong>
                    </div>
                    <p style={{ fontSize: 'var(--font-size-xs)', color: '#854d0e', lineHeight: 1.4, margin: 0 }}>
                      O edital <strong>segue para a análise da IA</strong>, mas fica marcado para <strong>revisão humana obrigatória</strong> no painel de controle.
                    </p>
                  </div>

                  {/* Score > 45 */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.375rem', padding: '0.875rem', border: '1px solid #fca5a5', borderRadius: 'var(--radius-md)', backgroundColor: '#fef2f2' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ fontSize: 'var(--font-size-xs)', fontWeight: 700, padding: '0.125rem 0.375rem', borderRadius: 'var(--radius-sm)', backgroundColor: '#ef4444', color: 'white' }}>
                        Acima de 45 pts
                      </span>
                      <strong style={{ fontSize: 'var(--font-size-sm)', color: '#7f1d1d' }}>Bloqueio Automático ❌</strong>
                    </div>
                    <p style={{ fontSize: 'var(--font-size-xs)', color: '#991b1b', lineHeight: 1.4, margin: 0 }}>
                      O edital é classificado como totalmente fora de escopo e <strong>descartado de imediato</strong>, sem consumir créditos da API de IA.
                    </p>
                  </div>

                </div>
              </div>
            </div>

            {/* Tabs */}
            <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg)', padding: '1.25rem 1.5rem', background: 'var(--color-background)' }}>
              <div className="filter-tabs">
                <button
                  className={`filter-tab ${activeTab === 'whitelist' ? 'active' : ''}`}
                  onClick={() => setActiveTab('whitelist')}
                  id="tab-whitelist"
                >
                  <ShieldCheck style={{ width: '1rem', height: '1rem' }} />
                  Whitelist
                  <span className="filter-tab-count">{stats?.totalWhitelist ?? 0}</span>
                </button>
                <button
                  className={`filter-tab ${activeTab === 'blacklist' ? 'active' : ''}`}
                  onClick={() => setActiveTab('blacklist')}
                  id="tab-blacklist"
                >
                  <ShieldX style={{ width: '1rem', height: '1rem' }} />
                  Blacklist
                  <span className="filter-tab-count">{stats?.totalBlacklist ?? 0}</span>
                </button>
                <button
                  className={`filter-tab ${activeTab === 'cultura' ? 'active' : ''}`}
                  onClick={() => setActiveTab('cultura')}
                  id="tab-cultura"
                >
                  <Palette style={{ width: '1rem', height: '1rem' }} />
                  Cultura
                  <span className="filter-tab-count">{cultura ? cultura.termos.length + cultura.excluir.length : 0}</span>
                </button>
                <button
                  className={`filter-tab ${activeTab === 'simulador' ? 'active' : ''}`}
                  onClick={() => setActiveTab('simulador')}
                  id="tab-simulador"
                >
                  <FlaskConical style={{ width: '1rem', height: '1rem' }} />
                  Simulador
                </button>
              </div>

              {/* ── Tab: Whitelist ─────────────────────────────────────────── */}
              {activeTab === 'whitelist' && whitelist && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>

                  {/* Alerta de fragilidade */}
                  <div className="alert-fragility">
                    <AlertTriangle className="alert-fragility-icon" style={{ width: '1rem', height: '1rem' }} />
                    <div>
                      <strong>Atenção — Contexto Geral muito permissivo:</strong>{' '}
                      os termos{' '}
                      {GENERIC_TERMS.map((t, i) => (
                        <span key={t}>
                          <code style={{ background: '#fef08a', padding: '0 3px', borderRadius: 3 }}>{t}</code>
                          {i < GENERIC_TERMS.length - 1 ? ', ' : ''}
                        </span>
                      ))}{' '}
                      aprovam qualquer edital público na etapa 1. Considere removê-los para reduzir chamadas à IA.
                    </div>
                  </div>

                  {/* Category pills */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                    {(['tecnologia', 'contexto_institucional', 'contexto_geral'] as Categoria[]).map((cat) => (
                      <button
                        key={cat}
                        className={`category-pill ${activeCategoria === cat ? 'active' : ''}`}
                        onClick={() => setActiveCategoria(cat)}
                        id={`pill-${cat}`}
                      >
                        {CATEGORIA_LABELS[cat]}
                        <span style={{ fontWeight: 400, opacity: 0.7 }}>({whitelist[cat].length})</span>
                      </button>
                    ))}
                  </div>

                  {/* Search + Add */}
                  <div className="add-term-row">
                    <div style={{ position: 'relative', flex: 1 }}>
                      <Search style={{ position: 'absolute', left: '0.625rem', top: '50%', transform: 'translateY(-50%)', width: '0.875rem', height: '0.875rem', color: 'var(--color-text-muted)', pointerEvents: 'none' }} />
                      <Input
                        id="whitelist-search"
                        placeholder="Buscar termos..."
                        value={whitelistSearch}
                        onChange={(e) => setWhitelistSearch(e.target.value)}
                        style={{ paddingLeft: '2rem' }}
                      />
                    </div>
                    <Input
                      id="whitelist-new-term"
                      placeholder={`Novo termo em ${CATEGORIA_LABELS[activeCategoria]}...`}
                      value={novoTermoWL}
                      onChange={(e) => setNovoTermoWL(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && handleAddWhitelist()}
                      style={{ flex: 1 }}
                    />
                    <Button
                      id="whitelist-add-btn"
                      onClick={handleAddWhitelist}
                      disabled={addingWL || !novoTermoWL.trim()}
                    >
                      {addingWL ? <Spinner /> : <Plus style={{ width: '1rem', height: '1rem' }} />}
                      Adicionar
                    </Button>
                  </div>

                  {/* Terms grid */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.375rem', minHeight: '3rem' }}>
                    {filteredWhitelistTerms.length === 0 ? (
                      <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-muted)' }}>
                        {whitelistSearch ? 'Nenhum termo encontrado.' : 'Nenhum termo nesta categoria.'}
                      </p>
                    ) : (
                      filteredWhitelistTerms.map((termo) => (
                        <TermTag
                          key={termo}
                          term={termo}
                          variant="whitelist"
                          onRemove={() => handleRemoveWhitelist(activeCategoria, termo)}
                        />
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* ── Tab: Cultura ───────────────────────────────────────────── */}
              {activeTab === 'cultura' && cultura && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                  <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-muted)', margin: 0 }}>
                    Termos de cultura apontam editais culturais. Os de &quot;não é edital&quot; marcam notícias, resultados e outros textos que não são chamadas.
                  </p>

                  {/* List pills */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                    {(['termos', 'excluir'] as ListaCultura[]).map((lista) => (
                      <button
                        key={lista}
                        className={`category-pill ${listaCultura === lista ? 'active' : ''}`}
                        onClick={() => setListaCultura(lista)}
                        id={`pill-cultura-${lista}`}
                      >
                        {ROTULO_LISTA_CULTURA[lista]}
                        <span style={{ fontWeight: 400, opacity: 0.7 }}>({cultura[lista].length})</span>
                      </button>
                    ))}
                  </div>

                  {/* Add */}
                  <div className="add-term-row">
                    <Input
                      id="cultura-new-term"
                      aria-label={`Novo termo em ${ROTULO_LISTA_CULTURA[listaCultura]}`}
                      placeholder={`Novo termo em ${ROTULO_LISTA_CULTURA[listaCultura]}...`}
                      value={novoTermoCult}
                      onChange={(e) => setNovoTermoCult(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && handleAddCultura()}
                      style={{ flex: 1 }}
                    />
                    <Button
                      id="cultura-add-btn"
                      onClick={handleAddCultura}
                      disabled={addingCult || !novoTermoCult.trim()}
                    >
                      {addingCult ? <Spinner /> : <Plus style={{ width: '1rem', height: '1rem' }} />}
                      Adicionar
                    </Button>
                  </div>

                  {/* Terms grid */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.375rem', minHeight: '3rem' }}>
                    {cultura[listaCultura].length === 0 ? (
                      <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-muted)' }}>
                        Nenhum termo nesta lista.
                      </p>
                    ) : (
                      cultura[listaCultura].map((termo) => (
                        <TermTag
                          key={termo}
                          term={termo}
                          variant={listaCultura === 'termos' ? 'whitelist' : 'blacklist'}
                          onRemove={() => handleRemoveCultura(listaCultura, termo)}
                        />
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* ── Tab: Blacklist ─────────────────────────────────────────── */}
              {activeTab === 'blacklist' && blacklist && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>

                  {/* Scoring info */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.625rem', padding: '1rem', background: 'var(--color-surface)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)', fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)', lineHeight: 1.6 }}>
                    <div>
                      <strong style={{ color: 'var(--color-text-primary)' }}>Como a nota do edital é calculada:</strong>
                      <ul style={{ listStyleType: 'disc', marginLeft: '1.25rem', marginTop: '0.25rem', display: 'flex', flexDirection: 'column', gap: '0.125rem' }}>
                        <li>Cada ocorrência de um termo de descarte no edital soma <strong>15 pontos (base) + 5 pontos para cada repetição</strong> desse mesmo termo (máximo de 35 pontos por termo).</li>
                        <li><strong>Exceções</strong> configuradas para o termo neutralizam o bloqueio e anulam sua pontuação caso a exceção seja encontrada no texto.</li>
                        <li>A nota final do edital é a soma acumulada de todos os termos encontrados.</li>
                      </ul>
                    </div>
                    <div style={{ borderTop: '1px dashed var(--color-border)', paddingTop: '0.5rem', marginTop: '0.25rem' }}>
                      <strong style={{ color: 'var(--color-text-primary)' }}>O que acontece conforme a nota final:</strong>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', marginTop: '0.375rem' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                          <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#3b82f6' }}></span>
                          <strong>1 a 20 pts:</strong> Penalização Leve (Segue para IA)
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                          <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#eab308' }}></span>
                          <strong>21 a 45 pts:</strong> Revisão Manual (Segue para IA, requer aprovação humana)
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                          <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#ef4444' }}></span>
                          <strong>&gt; 45 pts:</strong> Bloqueio Automático ❌ (Descartado sem gastar IA)
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Search + Add */}
                  <div className="add-term-row">
                    <div style={{ position: 'relative', flex: 1 }}>
                      <Search style={{ position: 'absolute', left: '0.625rem', top: '50%', transform: 'translateY(-50%)', width: '0.875rem', height: '0.875rem', color: 'var(--color-text-muted)', pointerEvents: 'none' }} />
                      <Input
                        id="blacklist-search"
                        placeholder="Buscar termos..."
                        value={blacklistSearch}
                        onChange={(e) => setBlacklistSearch(e.target.value)}
                        style={{ paddingLeft: '2rem' }}
                      />
                    </div>
                    <Input
                      id="blacklist-new-term"
                      placeholder="Novo termo para bloquear..."
                      value={novoTermoBL}
                      onChange={(e) => setNovoTermoBL(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && handleAddBlacklist()}
                      style={{ flex: 1 }}
                    />
                    <Button
                      id="blacklist-add-btn"
                      variant="outline"
                      onClick={handleAddBlacklist}
                      disabled={addingBL || !novoTermoBL.trim()}
                      style={{ borderColor: '#fca5a5', color: '#dc2626' }}
                    >
                      {addingBL ? <Spinner /> : <Plus style={{ width: '1rem', height: '1rem' }} />}
                      Adicionar
                    </Button>
                  </div>

                  {/* Blacklist accordion */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.375rem' }}>
                    {filteredBlacklistTerms.length === 0 ? (
                      <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-muted)' }}>
                        {blacklistSearch ? 'Nenhum termo encontrado.' : 'Blacklist vazia.'}
                      </p>
                    ) : (
                      filteredBlacklistTerms.map((termo) => {
                        const excecoes = Array.from(new Set(blacklist.excecoes[termo] || [])).sort((a, b) => a.localeCompare(b, 'pt-BR'));
                        const isExpanded = expandedTermos.has(termo);
                        const temExcecoes = excecoes.length > 0;

                        return (
                          <div key={termo} className="blacklist-item">
                            {/* Header */}
                            <div
                              className="blacklist-item-header"
                              onClick={() => {
                                setExpandedTermos((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(termo)) next.delete(termo);
                                  else next.add(termo);
                                  return next;
                                });
                              }}
                            >
                              <ChevronRight
                                className={`blacklist-item-chevron ${isExpanded ? 'expanded' : ''}`}
                                style={{ width: '0.875rem', height: '0.875rem' }}
                              />
                              <span className="blacklist-item-term">{termo}</span>
                              {!temExcecoes && (
                                <span title="Sem exceções — qualquer ocorrência é penalizada">
                                  <AlertTriangle style={{ width: '0.75rem', height: '0.75rem', color: '#d97706' }} />
                                </span>
                              )}
                              <span className="blacklist-item-weight">-15pts</span>
                              <button
                                id={`blacklist-remove-${termo.replace(/\s+/g, '-')}`}
                                onClick={(e) => { e.stopPropagation(); handleRemoveBlacklist(termo); }}
                                style={{ padding: '0.25rem', background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-muted)' }}
                                title={`Remover "${termo}"`}
                                aria-label={`Remover "${termo}"`}
                              >
                                <Trash2 style={{ width: '0.875rem', height: '0.875rem' }} />
                              </button>
                            </div>

                            {/* Body */}
                            {isExpanded && (
                              <div className="blacklist-item-body">
                                {!temExcecoes ? (
                                  <span className="blacklist-no-exceptions">
                                    <AlertTriangle style={{ width: '0.75rem', height: '0.75rem' }} />
                                    Sem exceções — qualquer ocorrência do termo gera penalidade
                                  </span>
                                ) : (
                                  <div className="blacklist-exceptions-row">
                                    {excecoes.map((exc) => (
                                      <TermTag
                                        key={exc}
                                        term={exc}
                                        variant="exception"
                                        onRemove={() => handleRemoveExcecao(termo, exc)}
                                      />
                                    ))}
                                  </div>
                                )}

                                {/* Add exception */}
                                {addingExcecaoFor === termo ? (
                                  <div className="add-exception-inline">
                                    <input
                                      id={`excecao-input-${termo.replace(/\s+/g, '-')}`}
                                      className="add-exception-input"
                                      placeholder={`ex: "${termo} digital", "${termo} tecnológico"...`}
                                      value={novaExcecao}
                                      autoFocus
                                      onChange={(e) => setNovaExcecao(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleAddExcecao(termo);
                                        if (e.key === 'Escape') { setAddingExcecaoFor(null); setNovaExcecao(''); }
                                      }}
                                    />
                                    <Button variant="ghost" onClick={() => handleAddExcecao(termo)} style={{ height: '1.75rem', fontSize: 'var(--font-size-xs)', padding: '0 0.5rem' }}>
                                      ✓
                                    </Button>
                                    <Button variant="ghost" onClick={() => { setAddingExcecaoFor(null); setNovaExcecao(''); }} style={{ height: '1.75rem', fontSize: 'var(--font-size-xs)', padding: '0 0.5rem' }}>
                                      ✕
                                    </Button>
                                  </div>
                                ) : (
                                  <button
                                    id={`add-excecao-${termo.replace(/\s+/g, '-')}`}
                                    onClick={(e) => { e.stopPropagation(); setAddingExcecaoFor(termo); setNovaExcecao(''); }}
                                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: 'var(--font-size-xs)', color: '#166534', background: '#f0fdf4', border: '1px dashed #86efac', borderRadius: 'var(--radius-sm)', padding: '0.2rem 0.5rem', cursor: 'pointer' }}
                                  >
                                    <Plus style={{ width: '0.75rem', height: '0.75rem' }} />
                                    + Exceção
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {activeTab === 'simulador' && <SimuladorFiltros onErro={(msg) => addToast('error', 'Erro na simulação', msg)} />}
            </div>
          </>
        )}
      </div>
    </MainLayout>
  );
}
