"use client"

import { useEffect, useState, type ReactNode } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/contexts/toast-context';
import { formatDate } from '@/components/logs/tipos';
import {
  ItemBaixadoResposta,
  STATUS_BADGE,
  STATUS_LABEL,
  TIPO_ITEM_LABEL,
  ehLinkExterno,
} from './tipos';

interface Props {
  item: ItemBaixadoResposta;
  onFechar: () => void;
  /** Chamado depois que a validação foi gravada, para a tela recarregar. */
  onValidado: () => void;
}

function Campo({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <div>
      <h4 className="text-sm font-medium text-slate-500 mb-1">{titulo}</h4>
      <div className="text-slate-900 dark:text-slate-100 break-words">{children}</div>
    </div>
  );
}

export function ItemBaixadoDrawer({ item, onFechar, onValidado }: Props) {
  const { showError, showSuccess } = useToast();
  const [enviando, setEnviando] = useState(false);
  const [marcandoInvalido, setMarcandoInvalido] = useState(false);
  const [motivo, setMotivo] = useState('');

  useEffect(() => {
    const aoPressionarEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !enviando) onFechar();
    };
    window.addEventListener('keydown', aoPressionarEsc);
    return () => window.removeEventListener('keydown', aoPressionarEsc);
  }, [enviando, onFechar]);

  async function validar(status: 'valido' | 'invalido') {
    setEnviando(true);
    try {
      const res = await fetch(`/api/v1/itens-baixados/${item.id}/validacao`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(status === 'invalido' ? { status, motivo } : { status }),
      });
      const corpo: { success: boolean; error?: string } = await res.json().catch(() => ({ success: false }));
      if (!res.ok || !corpo.success) {
        throw new Error(corpo.error ?? 'Não foi possível gravar a validação.');
      }
      showSuccess(
        status === 'valido' ? 'Documento marcado como válido' : 'Documento marcado como inválido',
        'O edital continua disponível.'
      );
      onValidado();
    } catch (erro) {
      showError('Não foi possível salvar', erro instanceof Error ? erro.message : 'Tente de novo.');
    } finally {
      setEnviando(false);
    }
  }

  const linkDocumento = ehLinkExterno(item.urlDocumento) ? item.urlDocumento : null;
  const linkOrigem = ehLinkExterno(item.urlOrigem) ? item.urlOrigem : null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" onClick={() => !enviando && onFechar()}>
      <div className="absolute inset-0 bg-black/50" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="item-baixado-titulo"
        className="relative w-full max-w-lg bg-white dark:bg-slate-900 shadow-xl overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-700 p-4 flex items-center justify-between gap-3">
          <h3 id="item-baixado-titulo" className="font-semibold text-lg">Documento baixado</h3>
          <button
            type="button"
            onClick={() => onFechar()}
            disabled={enviando}
            aria-label="Fechar"
            className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-4 space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="default">{TIPO_ITEM_LABEL[item.tipoItem]}</Badge>
            <Badge variant={STATUS_BADGE[item.statusValidacao]}>{STATUS_LABEL[item.statusValidacao]}</Badge>
            {item.tipoConfianca !== null && (
              <span className="text-sm text-slate-500">Confiança {Math.round(item.tipoConfianca * 100)}%</span>
            )}
          </div>

          <Campo titulo="Título">{item.titulo || '-'}</Campo>
          <Campo titulo="Domínio">{item.dominio || '-'}</Campo>
          <Campo titulo="Portal">{item.portal || '-'}</Campo>
          <Campo titulo="Baixado em">{item.criadoEm ? formatDate(item.criadoEm) : '-'}</Campo>

          {item.tipoMotivo && <Campo titulo="Por que este tipo">{item.tipoMotivo}</Campo>}

          <div className="flex flex-wrap gap-4">
            {linkDocumento && (
              <a href={linkDocumento} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-blue-600 hover:underline">
                Abrir documento <ExternalLink className="h-4 w-4" />
              </a>
            )}
            {linkOrigem && (
              <a href={linkOrigem} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-blue-600 hover:underline">
                Abrir origem <ExternalLink className="h-4 w-4" />
              </a>
            )}
          </div>

          <Campo titulo="Cabeçalho">
            {item.cabecalho ? item.cabecalho : <span className="text-slate-500">Cabeçalho ainda não registrado</span>}
          </Campo>
          <Campo titulo="Palavras-chave">
            {item.palavrasChave.length > 0 ? item.palavrasChave.join(', ') : <span className="text-slate-500">Ainda não registradas</span>}
          </Campo>
          <Campo titulo="Decisão do documento">
            {item.decisaoDocumento ? item.decisaoDocumento : <span className="text-slate-500">Ainda não registrada</span>}
          </Campo>

          <div className="border-t border-slate-200 dark:border-slate-700 pt-4 space-y-3">
            <h4 className="text-sm font-medium text-slate-500">Validação</h4>
            {item.statusValidacao === 'invalido' && item.motivoValidacao && (
              <p className="text-sm text-slate-700 dark:text-slate-300">Motivo: {item.motivoValidacao}</p>
            )}

            {!marcandoInvalido ? (
              <div className="flex flex-col sm:flex-row sm:justify-end gap-2">
                <Button type="button" onClick={() => validar('valido')} disabled={enviando}>
                  Marcar como válido
                </Button>
                <Button type="button" variant="danger" onClick={() => setMarcandoInvalido(true)} disabled={enviando}>
                  Marcar como inválido
                </Button>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="motivo-invalido" className="text-sm font-medium text-slate-700 dark:text-slate-300">
                    Motivo (opcional)
                  </label>
                  <Textarea
                    id="motivo-invalido"
                    rows={3}
                    maxLength={500}
                    value={motivo}
                    onChange={(e) => setMotivo(e.target.value)}
                    disabled={enviando}
                    placeholder="Ex.: é uma notícia, não um edital"
                  />
                </div>
                <div className="flex flex-col sm:flex-row sm:justify-end gap-2">
                  <Button type="button" variant="outline" onClick={() => setMarcandoInvalido(false)} disabled={enviando}>
                    Cancelar
                  </Button>
                  <Button type="button" variant="danger" onClick={() => validar('invalido')} disabled={enviando}>
                    Confirmar inválido
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
