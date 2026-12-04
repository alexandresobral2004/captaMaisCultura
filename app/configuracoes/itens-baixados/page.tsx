'use client';

import { useState, useEffect, useCallback } from 'react';
import { MainLayout } from '@/components/layout/main-layout';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { useToast } from '@/contexts/toast-context';
import { formatDate } from '@/components/logs/tipos';
import { ItemBaixadoDrawer } from '@/components/itens-baixados/ItemBaixadoDrawer';
import {
  ItemBaixadoResposta,
  ListaItensBaixadosResposta,
  FiltroStatusUi,
  STATUS_BADGE,
  STATUS_LABEL,
  TIPO_ITEM_LABEL,
  TIPOS_ITEM,
  ehFiltroStatus,
} from '@/components/itens-baixados/tipos';
import { ChevronLeft, ChevronRight } from 'lucide-react';

const LIMITE = 20;

const statusOptions = [
  { value: 'pendente', label: 'Pendentes' },
  { value: 'valido', label: 'Válidos' },
  { value: 'invalido', label: 'Inválidos' },
  { value: 'todos', label: 'Todos' },
];

const tipoOptions = [
  { value: 'todos', label: 'Todos os tipos' },
  ...TIPOS_ITEM.map((valor) => ({ value: valor, label: TIPO_ITEM_LABEL[valor] })),
];

export default function ItensBaixadosPage() {
  const { showError } = useToast();

  const [itens, setItens] = useState<ItemBaixadoResposta[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPaginas, setTotalPaginas] = useState(1);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<FiltroStatusUi>('pendente');
  const [tipo, setTipo] = useState<string>('todos');
  const [dominioDigitado, setDominioDigitado] = useState('');
  const [dominio, setDominio] = useState('');
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [selecionado, setSelecionado] = useState<ItemBaixadoResposta | null>(null);

  // Espera o usuário parar de digitar no domínio antes de consultar
  useEffect(() => {
    const timer = setTimeout(() => {
      setDominio(dominioDigitado.trim());
      setPage(1);
    }, 400);
    return () => clearTimeout(timer);
  }, [dominioDigitado]);

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro(null);
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(LIMITE), status });
      if (tipo !== 'todos') params.append('tipoItem', tipo);
      if (dominio) params.append('dominio', dominio);

      const res = await fetch(`/api/v1/itens-baixados?${params.toString()}`);
      if (!res.ok) throw new Error('Não foi possível carregar a lista.');

      const corpo: ListaItensBaixadosResposta = await res.json();
      setItens(corpo.data);
      setTotal(corpo.pagination.total);
      setTotalPaginas(Math.max(1, corpo.pagination.pages));
    } catch (err) {
      const mensagem = 'Não foi possível carregar os documentos baixados. Verifique a conexão e tente de novo.';
      setErro(mensagem);
      showError('Erro ao carregar', err instanceof Error ? err.message : mensagem);
    } finally {
      setCarregando(false);
    }
  }, [page, status, tipo, dominio, showError]);

  useEffect(() => {
    carregar();
  }, [carregar]);

  const nomeStatus = status === 'todos'
    ? 'Nenhum documento encontrado com esses filtros'
    : `Nenhum item ${STATUS_LABEL[status].toLowerCase()}`;

  return (
    <MainLayout>
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <h2 className="dashboard-title">Documentos baixados</h2>
          <p className="dashboard-subtitle">
            Confira se cada arquivo trazido é mesmo um edital. Marque Válido ou Inválido; inválido não apaga nem bloqueia o edital.
          </p>
        </div>

        <Card>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Select
                label="Situação"
                options={statusOptions}
                value={status}
                onChange={(e) => {
                  if (ehFiltroStatus(e.target.value)) {
                    setStatus(e.target.value);
                    setPage(1);
                  }
                }}
              />
              <Select
                label="Tipo"
                options={tipoOptions}
                value={tipo}
                onChange={(e) => { setTipo(e.target.value); setPage(1); }}
              />
              <div className="flex flex-col gap-1.5">
                <label htmlFor="filtro-dominio" className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  Domínio
                </label>
                <Input
                  id="filtro-dominio"
                  type="text"
                  inputMode="url"
                  autoComplete="off"
                  maxLength={253}
                  placeholder="Ex.: portal.gov.br"
                  value={dominioDigitado}
                  onChange={(e) => setDominioDigitado(e.target.value)}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Itens ({total})</CardTitle>
          </CardHeader>
          <CardContent>
            {carregando ? (
              <div className="flex items-center justify-center py-8" role="status" aria-label="Carregando">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
              </div>
            ) : erro ? (
              <div className="text-center py-8 flex flex-col items-center gap-3">
                <p role="alert" className="text-slate-700 dark:text-slate-300">{erro}</p>
                <Button variant="outline" onClick={() => carregar()}>Tentar de novo</Button>
              </div>
            ) : itens.length === 0 ? (
              <div className="text-center py-8 text-slate-500">
                <p>{nomeStatus}.</p>
                <p className="text-sm mt-1">Os arquivos baixados pelas buscas aparecem aqui para conferência.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-700">
                      <th className="text-left py-3 px-4 text-sm font-medium text-slate-500">Título</th>
                      <th className="text-left py-3 px-4 text-sm font-medium text-slate-500">Domínio</th>
                      <th className="text-left py-3 px-4 text-sm font-medium text-slate-500">Tipo</th>
                      <th className="text-left py-3 px-4 text-sm font-medium text-slate-500">Confiança</th>
                      <th className="text-left py-3 px-4 text-sm font-medium text-slate-500">Data</th>
                      <th className="text-left py-3 px-4 text-sm font-medium text-slate-500">Status</th>
                      <th className="py-3 px-4"><span className="sr-only">Ações</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {itens.map((item) => (
                      <tr key={item.id} className="border-b border-slate-100 dark:border-slate-800">
                        <td className="py-3 px-4 text-sm text-slate-900 dark:text-slate-100 max-w-xs truncate">{item.titulo || '-'}</td>
                        <td className="py-3 px-4 text-sm text-slate-600 dark:text-slate-400">{item.dominio || '-'}</td>
                        <td className="py-3 px-4">
                          <Badge variant="default">{TIPO_ITEM_LABEL[item.tipoItem]}</Badge>
                        </td>
                        <td className="py-3 px-4 text-sm text-slate-500">
                          {item.tipoConfianca !== null ? `${Math.round(item.tipoConfianca * 100)}%` : '-'}
                        </td>
                        <td className="py-3 px-4 text-sm text-slate-600 dark:text-slate-400">
                          {item.criadoEm ? formatDate(item.criadoEm) : '-'}
                        </td>
                        <td className="py-3 px-4">
                          <Badge variant={STATUS_BADGE[item.statusValidacao]}>{STATUS_LABEL[item.statusValidacao]}</Badge>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <Button variant="ghost" size="sm" onClick={() => setSelecionado(item)}>
                            Ver<span className="sr-only"> documento {item.titulo ?? item.id}</span>
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {!carregando && !erro && itens.length > 0 && totalPaginas > 1 && (
              <div className="flex items-center justify-between mt-4 pt-4 border-t border-slate-200 dark:border-slate-700">
                <p className="text-sm text-slate-500">Página {page} de {totalPaginas}</p>
                <div className="flex items-center gap-2">
                  <Button variant="outline" size="sm" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1}>
                    <ChevronLeft className="h-4 w-4" /> Anterior
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setPage((p) => Math.min(totalPaginas, p + 1))} disabled={page >= totalPaginas}>
                    Próxima <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {selecionado && (
        <ItemBaixadoDrawer
          item={selecionado}
          onFechar={() => setSelecionado(null)}
          onValidado={() => {
            setSelecionado(null);
            carregar();
          }}
        />
      )}
    </MainLayout>
  );
}
