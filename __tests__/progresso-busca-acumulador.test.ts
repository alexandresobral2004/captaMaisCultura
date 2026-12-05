import { describe, it, expect } from 'vitest';
import { criarAcumuladorBusca } from '../lib/scraper/progresso-busca';

describe('acumulador de progresso por busca', () => {
  it('duas buscas independentes não misturam contagens', () => {
    const a = criarAcumuladorBusca();
    const b = criarAcumuladorBusca();

    a.comecarColeta();
    a.comecarProcessamento(3);
    a.registrarItem('edital_util', 'A1');

    b.comecarColeta();
    b.comecarProcessamento(5);

    expect(a.ler()).toMatchObject({ etapa: 'processando', total: 3, verificados: 1, uteis: 1 });
    expect(b.ler()).toMatchObject({ etapa: 'processando', total: 5, verificados: 0, uteis: 0 });
  });

  it('uma busca nova começa do zero, mesmo depois de outra ter terminado', () => {
    const primeira = criarAcumuladorBusca();
    primeira.comecarColeta();
    primeira.comecarProcessamento(2);
    primeira.registrarItem('descartado', 'X');
    primeira.terminarBusca();

    const segunda = criarAcumuladorBusca();
    expect(segunda.ler()).toMatchObject({ etapa: 'ociosa', verificados: 0, descartados: 0, total: 0 });

    segunda.comecarColeta();
    expect(segunda.ler()).toMatchObject({ etapa: 'coletando', verificados: 0, descartados: 0 });
  });

  it('ler devolve uma cópia: mexer nela não altera o acumulador', () => {
    const acumulador = criarAcumuladorBusca();
    acumulador.comecarColeta();
    const copia = acumulador.ler();
    copia.etapa = 'erro';
    expect(acumulador.ler().etapa).toBe('coletando');
  });
});

describe('andamento por portal e estimativa de tempo', () => {
  const portais = ['Prosas', 'Capta', 'FINEP', 'CNPq'];

  it('definirPortais deixa todos aguardando; iniciar e concluir mexem só no portal indicado', () => {
    const acumulador = criarAcumuladorBusca(() => 0);
    acumulador.comecarColeta();
    acumulador.definirPortais(portais);
    expect(acumulador.ler().portais?.map((p) => p.situacao)).toEqual(['aguardando', 'aguardando', 'aguardando', 'aguardando']);

    acumulador.iniciarPortal('Prosas');
    expect(acumulador.ler()).toMatchObject({ portalAtual: { indice: 1, total: 4 } });
    expect(acumulador.ler().portais?.[0]).toMatchObject({ nome: 'Prosas', situacao: 'consultando' });

    acumulador.concluirPortal('Prosas', 3, 12);
    expect(acumulador.ler().portais?.[0]).toMatchObject({ situacao: 'concluido', encontrados: 3, segundos: 12, erro: null });
    expect(acumulador.ler().portais?.[1]).toMatchObject({ nome: 'Capta', situacao: 'aguardando' });
  });

  it('falharPortal guarda a mensagem e o tempo, e os portais seguintes continuam', () => {
    const acumulador = criarAcumuladorBusca(() => 0);
    acumulador.comecarColeta();
    acumulador.definirPortais(portais);
    acumulador.iniciarPortal('Capta');
    acumulador.falharPortal('Capta', 'fora do ar', 4);
    acumulador.iniciarPortal('FINEP');

    expect(acumulador.ler().portais?.[1]).toMatchObject({ situacao: 'falhou', erro: 'fora do ar', segundos: 4 });
    expect(acumulador.ler().portais?.[2]).toMatchObject({ nome: 'FINEP', situacao: 'consultando' });
  });

  it('registrarItem soma as contagens no portal de origem', () => {
    const acumulador = criarAcumuladorBusca(() => 0);
    acumulador.comecarColeta();
    acumulador.definirPortais(['A', 'B']);
    acumulador.comecarProcessamento(3);
    acumulador.registrarItem('edital_util', 'x', 'A');
    acumulador.registrarItem('descartado', 'y', 'A');
    acumulador.registrarItem('ja_existia', 'z', 'B');

    expect(acumulador.ler().portais?.[0]).toMatchObject({ novos: 1, descartados: 1, jaExistiam: 0 });
    expect(acumulador.ler().portais?.[1]).toMatchObject({ novos: 0, descartados: 0, jaExistiam: 1 });
  });

  it('estimativa da coleta: média dos portais já terminados vezes os que faltam; null antes do primeiro', () => {
    const acumulador = criarAcumuladorBusca(() => 0);
    acumulador.comecarColeta();
    acumulador.definirPortais(portais);
    expect(acumulador.ler().estimativaSegundos).toBeNull();

    acumulador.iniciarPortal('Prosas');
    acumulador.concluirPortal('Prosas', 3, 12); // média 12 s, faltam 3 portais
    expect(acumulador.ler().estimativaSegundos).toBe(36);

    acumulador.iniciarPortal('Capta');
    acumulador.falharPortal('Capta', 'erro', 8); // média 10 s, faltam 2 portais
    expect(acumulador.ler().estimativaSegundos).toBe(20);
  });

  it('estimativa do processamento: ritmo medido com pelo menos 3 itens verificados; null antes', () => {
    let agora = 1_000_000;
    const acumulador = criarAcumuladorBusca(() => agora);
    acumulador.comecarColeta();
    acumulador.comecarProcessamento(10);

    agora += 10_000;
    acumulador.registrarItem('descartado', 'a');
    acumulador.registrarItem('descartado', 'b');
    expect(acumulador.ler().estimativaSegundos).toBeNull();

    agora += 20_000; // 3 itens em 30 s: 10 s por item, faltam 7
    acumulador.registrarItem('descartado', 'c');
    expect(acumulador.ler().estimativaSegundos).toBe(70);
  });

  it('sem estimativa quando a busca termina, falha ou é cancelada', () => {
    const acumulador = criarAcumuladorBusca(() => 0);
    acumulador.comecarColeta();
    acumulador.definirPortais(portais);
    acumulador.iniciarPortal('Prosas');
    acumulador.concluirPortal('Prosas', 3, 12);
    expect(acumulador.ler().estimativaSegundos).toBe(36);

    acumulador.cancelarBusca();
    expect(acumulador.ler()).toMatchObject({ etapa: 'cancelada', percentual: null, estimativaSegundos: null, portalAtual: null });

    acumulador.terminarBusca(true);
    expect(acumulador.ler()).toMatchObject({ etapa: 'erro', estimativaSegundos: null });
  });
});
