"use client"

import { useEffect, useRef, useState } from "react"
import { Sparkles } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import type { AndamentoPortal, EventoBusca, ProgressoBusca, SituacaoPortal } from "@/lib/scraper/progresso-busca"
import type { ResumoFunilFailFast } from "@/lib/busca-failfast/tipos"
import { consultarProgresso, ehFimDaBusca, pedirParadaBusca, textoTempoRestante } from "./fluxo-busca"

const ROTULO_SITUACAO: Record<SituacaoPortal, string> = {
  aguardando: "Aguardando",
  consultando: "Consultando",
  concluido: "Concluído",
  falhou: "Falhou",
}

// Cor só reforça o texto: a situação também vem escrita
// Depois desse tempo sem a etapa final, a janela fecha mesmo assim (o worker segue até o próximo ponto de parada)
const TEMPO_LIMITE_PARADA_MS = 60 * 1000

const CLASSE_SITUACAO: Record<SituacaoPortal, string> = {
  aguardando: "text-slate-500 dark:text-slate-400",
  consultando: "font-medium text-blue-700 dark:text-blue-300",
  concluido: "text-emerald-700 dark:text-emerald-400",
  falhou: "font-medium text-red-700 dark:text-red-400",
}

/**
 * Janela com a animação e a barra de andamento da busca por novos editais.
 * Consulta o job pelo jobId; ao chegar à etapa final, chama onFinal uma vez.
 */
export function ProgressoBuscaEditais({
  ativo,
  jobId,
  onFinal,
}: {
  ativo: boolean
  jobId: string | null
  onFinal: (progresso: ProgressoBusca) => void
}) {
  const [p, setP] = useState<ProgressoBusca | null>(null)
  const [confirmarParada, setConfirmarParada] = useState(false)
  const [parando, setParando] = useState(false)
  const [erroParada, setErroParada] = useState<string | null>(null)

  useEffect(() => {
    if (!ativo || !jobId) {
      setP(null)
      setParando(false)
      setErroParada(null)
      return
    }
    let parar = false
    const ler = async () => {
      const progresso = await consultarProgresso(jobId)
      if (!progresso || parar) return
      setP(progresso)
      if (ehFimDaBusca(progresso)) {
        parar = true
        clearInterval(timer)
        onFinal(progresso)
      }
    }
    ler()
    const timer = setInterval(ler, 1500)
    return () => {
      parar = true
      clearInterval(timer)
    }
    // onFinal muda a cada render da página; o ciclo de consulta depende só de ativo e do job
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ativo, jobId])

  // Com a parada pedida, a janela espera a etapa final; se o worker demorar demais, fecha assim mesmo
  useEffect(() => {
    if (!parando || !p || ehFimDaBusca(p)) return
    const limite = setTimeout(() => {
      onFinal({ ...p, etapa: "cancelada", atual: null, percentual: null, estimativaSegundos: null })
    }, TEMPO_LIMITE_PARADA_MS)
    return () => clearTimeout(limite)
    // Só o início da parada arma o limite; as consultas seguintes não o reiniciam
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parando])

  if (!ativo) return null

  const coletando = !p || p.etapa === "coletando" || p.percentual === null
  const pct = p?.percentual ?? 0
  // Enquanto a busca não terminou (inclui "ociosa", antes da coleta começar), o botão de parar aparece
  const podeParar = !p || !["concluida", "erro", "cancelada"].includes(p.etapa)
  const temPortais = (p?.portais?.length ?? 0) > 0

  // Snapshot antigo não traz estimativa: nesse caso não se mostra tempo, em vez de "calculando" para sempre
  const tempoRestante = p?.estimativaSegundos !== undefined ? textoTempoRestante(p.estimativaSegundos) : null
  const portalAtual = p?.portalAtual ?? null
  const nomePortalAtual = portalAtual && p?.portais ? p.portais[portalAtual.indice - 1]?.nome : undefined
  let situacao = coletando
    ? nomePortalAtual && portalAtual
      ? `Consultando ${nomePortalAtual} (portal ${portalAtual.indice} de ${portalAtual.total})`
      : "Consultando os portais cadastrados..."
    : p?.atual
      ? `Verificando: ${p.atual}`
      : "Verificando os editais encontrados..."
  if (tempoRestante) situacao += ` · ${tempoRestante}`

  const pararBusca = async () => {
    if (!jobId) return
    setConfirmarParada(false)
    setParando(true)
    setErroParada(null)
    const resultado = await pedirParadaBusca(jobId)
    // Se deu certo, a próxima consulta traz a etapa cancelada e fecha a janela por onFinal
    if (!resultado.ok) {
      setParando(false)
      setErroParada(resultado.mensagem)
    }
  }

  const itens = p
    ? [
        { rotulo: "Verificados", valor: `${p.verificados} de ${p.total}` },
        { rotulo: "São editais", valor: p.saoEditais },
        { rotulo: "Úteis", valor: p.uteis },
        { rotulo: "Para revisar", valor: p.paraRevisar },
        { rotulo: "Descartados", valor: p.descartados },
        { rotulo: "Já existiam", valor: p.jaExistentes },
      ]
    : []

  return (
    <div role="status" aria-live="polite" className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm">
      <div className={`bg-white dark:bg-slate-900 rounded-xl p-6 shadow-2xl w-[90%] border border-slate-200 dark:border-slate-800 flex flex-col items-center text-center gap-4 ${temPortais || (p?.log?.length ?? 0) > 0 ? "max-w-2xl" : "max-w-md"}`}>
        <div className="relative flex items-center justify-center w-16 h-16 rounded-full bg-blue-50 dark:bg-blue-950/40">
          <Spinner className="w-10 h-10 text-blue-600 dark:text-blue-400 border-2 border-slate-200 border-t-blue-600" />
          <Sparkles className="absolute w-5 h-5 text-amber-500 animate-pulse" />
        </div>
        <div className="w-full">
          <div className="flex items-center justify-center gap-2">
            <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-50">Buscando novos editais</h3>
            {p?.motor === "failfast" && (
              <span className="rounded-full bg-indigo-100 dark:bg-indigo-950/60 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                Fail-Fast
              </span>
            )}
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-2">{situacao}</p>
        </div>

        <div className="w-full">
          <div className="flex justify-between text-xs text-slate-500 dark:text-slate-400 mb-1">
            <span>Andamento da busca</span>
            <span>{coletando ? "Calculando..." : `${pct}%`}</span>
          </div>
          <div
            className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-2.5 overflow-hidden"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={coletando ? undefined : pct}
          >
            {coletando ? (
              <div className="bg-blue-600 h-full w-1/3 rounded-full animate-loading-bar" />
            ) : (
              <div className="bg-blue-600 h-full rounded-full transition-all duration-500" style={{ width: `${pct}%` }} />
            )}
          </div>
        </div>

        {!coletando && (
          <dl className="grid grid-cols-3 gap-2 w-full">
            {itens.map((i) => (
              <div key={i.rotulo} className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-2">
                <dd className="text-base font-semibold text-slate-900 dark:text-slate-50">{i.valor}</dd>
                <dt className="text-xs text-slate-500 dark:text-slate-400">{i.rotulo}</dt>
              </div>
            ))}
          </dl>
        )}

        {temPortais && p?.portais && <TabelaPortais portais={p.portais} />}

        {p?.funilFailFast && <PainelFunilFailFast funil={p.funilFailFast} />}

        {p?.log && p.log.length > 0 && <LogBusca eventos={p.log} />}

        {podeParar && (
          <div className="flex flex-col items-center gap-1">
            <Button variant="outline" disabled={parando} onClick={() => setConfirmarParada(true)}>
              {parando ? "Parando..." : "Parar busca"}
            </Button>
            {parando && <p className="text-xs text-slate-500 dark:text-slate-400">A busca termina o passo atual e para.</p>}
            {erroParada && <p role="alert" className="text-xs text-red-700 dark:text-red-400">{erroParada}</p>}
          </div>
        )}

        <p className="text-xs text-slate-400">Pode levar alguns minutos. Não feche esta página.</p>

        <ConfirmDialog
          aberto={confirmarParada}
          titulo="Parar a busca?"
          mensagem="O que já foi encontrado fica salvo."
          textoConfirmar="Parar busca"
          textoCancelar="Continuar"
          onConfirmar={pararBusca}
          onCancelar={() => setConfirmarParada(false)}
        />
      </div>
    </div>
  )
}

const COR_EVENTO: Record<EventoBusca["nivel"], string> = {
  info: "text-slate-600 dark:text-slate-300",
  ok: "text-emerald-700 dark:text-emerald-400",
  erro: "text-red-700 dark:text-red-400",
}

/** Log da busca: uma linha por evento, do mais antigo ao mais novo, com rolagem automática para o último. */
function LogBusca({ eventos }: { eventos: EventoBusca[] }) {
  const fimRef = useRef<HTMLLIElement>(null)
  useEffect(() => {
    fimRef.current?.scrollIntoView({ block: "nearest" })
  }, [eventos.length])
  return (
    <div className="w-full text-left">
      <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Log da busca</p>
      <ol className="max-h-44 overflow-y-auto rounded-lg bg-slate-50 dark:bg-slate-800/60 p-2 space-y-1 text-xs font-mono">
        {eventos.map((e, i) => (
          <li
            key={`${e.hora}-${i}`}
            ref={i === eventos.length - 1 ? fimRef : undefined}
            className={COR_EVENTO[e.nivel]}
          >
            <span className="text-slate-400 dark:text-slate-500">{new Date(e.hora).toLocaleTimeString("pt-BR")}</span>
            {e.portal && <span className="font-semibold"> {e.portal}:</span>}
            <span> {e.mensagem}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** Andamento por portal. Portal que respondeu sem nenhum edital fica em âmbar: é o caso que antes ficava escondido. */
function TabelaPortais({ portais }: { portais: AndamentoPortal[] }) {
  return (
    <details open className="w-full text-left">
      <summary className="cursor-pointer text-sm font-medium text-slate-700 dark:text-slate-200">Andamento por portal</summary>
      <div className="mt-2 max-h-56 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400">
            <tr>
              <th scope="col" className="text-left font-medium py-1 px-2">Portal</th>
              <th scope="col" className="text-left font-medium py-1 pr-2">Situação</th>
              <th scope="col" className="text-right font-medium py-1 pr-2">Encontrados</th>
              <th scope="col" className="text-right font-medium py-1 pr-2">Novos</th>
              <th scope="col" className="text-right font-medium py-1 pr-2">Já existiam</th>
              <th scope="col" className="text-right font-medium py-1 pr-2">Descartados</th>
              <th scope="col" className="text-right font-medium py-1 pr-2">Tempo</th>
            </tr>
          </thead>
          <tbody className="text-slate-700 dark:text-slate-200">
            {portais.map((portal) => {
              const semResultado = portal.situacao === "concluido" && portal.encontrados === 0
              return (
                <tr key={portal.nome} className={`border-t border-slate-100 dark:border-slate-800 ${semResultado ? "bg-amber-50 dark:bg-amber-950/30" : ""}`}>
                  <td className="py-1 px-2 align-top">
                    <span className="font-medium text-slate-800 dark:text-slate-100">{portal.nome}</span>
                    {portal.situacao === "falhou" && portal.erro && (
                      <span className="block text-red-700 dark:text-red-400">{portal.erro}</span>
                    )}
                  </td>
                  <td className="py-1 pr-2 align-top">
                    <span className={CLASSE_SITUACAO[portal.situacao]}>{ROTULO_SITUACAO[portal.situacao]}</span>
                    {semResultado && <span className="block text-amber-800 dark:text-amber-300">nada encontrado</span>}
                  </td>
                  <td className="py-1 pr-2 text-right tabular-nums align-top">{portal.encontrados}</td>
                  <td className="py-1 pr-2 text-right tabular-nums align-top">{portal.novos}</td>
                  <td className="py-1 pr-2 text-right tabular-nums align-top">{portal.jaExistiam}</td>
                  <td className="py-1 pr-2 text-right tabular-nums align-top">{portal.descartados}</td>
                  <td className="py-1 pr-2 text-right tabular-nums align-top">{portal.segundos === null ? "—" : `${Math.round(portal.segundos)} s`}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </details>
  )
}

function formatarMb(bytes: number): string {
  if (bytes <= 0) return "0 KB"
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Telemetria em tempo real das 7 fases de curto-circuito do motor Fail-Fast. */
function PainelFunilFailFast({ funil }: { funil: ResumoFunilFailFast }) {
  return (
    <details className="w-full text-left">
      <summary className="cursor-pointer text-sm font-medium text-indigo-700 dark:text-indigo-300">
        Telemetria Fail-Fast (7 Fases) · {formatarMb(funil.bytesEconomizados)} poupados · {funil.chamadasIaEconomizadas} chamadas IA evitadas
      </summary>
      <div className="mt-2 space-y-2">
        <div className="grid grid-cols-4 gap-1.5 text-center text-[11px]">
          <div className="rounded bg-indigo-50 dark:bg-indigo-950/30 p-1.5">
            <div className="font-semibold text-slate-900 dark:text-slate-100">{formatarMb(funil.bytesEconomizados)}</div>
            <div className="text-slate-500 dark:text-slate-400">Banda poupada</div>
          </div>
          <div className="rounded bg-indigo-50 dark:bg-indigo-950/30 p-1.5">
            <div className="font-semibold text-slate-900 dark:text-slate-100">{funil.chamadasIaEconomizadas}</div>
            <div className="text-slate-500 dark:text-slate-400">IA poupadas</div>
          </div>
          <div className="rounded bg-indigo-50 dark:bg-indigo-950/30 p-1.5">
            <div className="font-semibold text-slate-900 dark:text-slate-100">{funil.espelhosMinHash}</div>
            <div className="text-slate-500 dark:text-slate-400">Espelhos MinHash</div>
          </div>
          <div className="rounded bg-indigo-50 dark:bg-indigo-950/30 p-1.5">
            <div className="font-semibold text-slate-900 dark:text-slate-100">{funil.ocrAcionados}</div>
            <div className="text-slate-500 dark:text-slate-400">OCR LlamaParse</div>
          </div>
        </div>
        <div className="max-h-44 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400">
              <tr>
                <th scope="col" className="text-left font-medium py-1 px-2">Fase</th>
                <th scope="col" className="text-right font-medium py-1 pr-2">Entrada</th>
                <th scope="col" className="text-right font-medium py-1 pr-2">Cortados</th>
                <th scope="col" className="text-right font-medium py-1 pr-2">Passaram</th>
                <th scope="col" className="text-left font-medium py-1 pr-2">Principais Cortes</th>
              </tr>
            </thead>
            <tbody className="text-slate-700 dark:text-slate-200">
              {funil.fases.map((f) => (
                <tr key={f.fase} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="py-1 px-2 font-medium">{f.fase}</td>
                  <td className="py-1 pr-2 text-right tabular-nums">{f.entraram}</td>
                  <td className="py-1 pr-2 text-right tabular-nums text-amber-700 dark:text-amber-400">{f.descartados}</td>
                  <td className="py-1 pr-2 text-right tabular-nums text-emerald-700 dark:text-emerald-400">{f.passaram}</td>
                  <td className="py-1 pr-2 text-[11px] text-slate-500 dark:text-slate-400">
                    {f.topMotivos.length > 0
                      ? f.topMotivos.map((m) => `${m.regra} (${m.qtd})`).join(", ")
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  )
}
