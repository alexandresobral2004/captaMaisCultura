import { describe, it, expect } from 'vitest';
import { ehFimDaBusca, enfileirarBuscaManual, mensagemFinal, pedirParadaBusca, textoTempoRestante } from '../components/editais/fluxo-busca';
import type { ProgressoBusca } from '../lib/scraper/progresso-busca';

const progresso = (etapa: ProgressoBusca['etapa']): ProgressoBusca => ({
  etapa, total: 0, verificados: 0, saoEditais: 0, uteis: 0, paraRevisar: 0, descartados: 0, jaExistentes: 0,
  atual: null, percentual: null, atualizadoEm: '2026-12-04T00:00:00.000Z',
});

describe('fim da busca com cancelamento', () => {
  it('cancelada conta como fim, e a mensagem final é neutra (não fala em erro)', () => {
    const cancelada = progresso('cancelada');
    expect(ehFimDaBusca(cancelada)).toBe(true);
    expect(mensagemFinal(cancelada)).toMatch(/interrompida/i);
    expect(mensagemFinal(cancelada)).not.toMatch(/\berro\b/i);
  });

  it('coleta e processamento ainda não são fim', () => {
    expect(ehFimDaBusca(progresso('coletando'))).toBe(false);
    expect(ehFimDaBusca(progresso('processando'))).toBe(false);
  });
});

describe('texto do tempo restante', () => {
  it('sem estimativa, diz que está calculando', () => {
    expect(textoTempoRestante(null)).toBe('calculando o tempo restante...');
  });

  it('abaixo de 1 minuto, diz menos de 1 min', () => {
    expect(textoTempoRestante(40)).toBe('faltam menos de 1 min');
  });

  it('arredonda para minutos', () => {
    expect(textoTempoRestante(230)).toBe('faltam ~4 min');
  });
});

describe('pedido de parada', () => {
  it('faz POST com o jobId e devolve se a busca já foi encerrada', async () => {
    let url = '';
    let metodo = '';
    let corpoEnviado: unknown = null;
    const fetchFalso = async (u: string, init?: RequestInit) => {
      url = u;
      metodo = init?.method ?? '';
      corpoEnviado = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ encerrada: false }), { status: 200 });
    };

    const resultado = await pedirParadaBusca('job-1', fetchFalso);

    expect(url).toBe('/api/editais/busca/cancelar');
    expect(metodo).toBe('POST');
    expect(corpoEnviado).toEqual({ jobId: 'job-1' });
    expect(resultado).toEqual({ ok: true, encerrada: false });
  });

  it('resposta 409 vira a mensagem do servidor, para a tela mostrar', async () => {
    const resultado = await pedirParadaBusca('job-1', async () =>
      new Response(JSON.stringify({ error: 'Esta busca já terminou; não há o que parar.' }), { status: 409 }),
    );
    expect(resultado).toEqual({ ok: false, mensagem: 'Esta busca já terminou; não há o que parar.' });
  });

  it('falha de rede vira mensagem para tentar de novo', async () => {
    const resultado = await pedirParadaBusca('job-1', async () => {
      throw new Error('offline');
    });
    expect(resultado.ok).toBe(false);
  });
});

describe('enfileirar busca com a parada pendente', () => {
  it('409 mostra a mensagem do servidor, que diz que a busca anterior ainda está parando', async () => {
    const mensagem = 'A busca anterior ainda está sendo interrompida. Tente de novo em alguns instantes.';
    const resultado = await enfileirarBuscaManual(async () =>
      new Response(JSON.stringify({ error: mensagem }), { status: 409 }),
    );
    expect(resultado).toEqual({ ok: false, motivo: 'em_andamento', mensagem });
  });
});
