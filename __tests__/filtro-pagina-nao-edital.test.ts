import { describe, it, expect } from 'vitest';
import {
  linkEhPaginaNaoEdital,
  linkEhListagemDeChamadas,
  linkEhChamadaDaListagem,
  textoTemVocabularioDeEdital,
} from '../lib/scraper/filtro-link-edital';

describe('linkEhPaginaNaoEdital: institucional e anexo não são edital', () => {
  it('marca Olimpíadas e anexo de critérios', () => {
    expect(linkEhPaginaNaoEdital('https://www.gov.br/cnpq/pt-br/assuntos/popularizacao-da-ciencia/olimpiadas-cientificas')).toBe(true);
    expect(linkEhPaginaNaoEdital('https://www.gov.br/cnpq/pt-br/chamadas/x/Anexo_I_Criterios_dos_CAs.pdf')).toBe(true);
    expect(linkEhPaginaNaoEdital('https://x.gov.br/a', 'Anexo I - Critérios para avaliação de Bolsas')).toBe(true);
  });
  it('deixa passar chamada real', () => {
    expect(linkEhPaginaNaoEdital('https://www.gov.br/cnpq/pt-br/financiamento/chamadas-abertas/chamada-33-2026', 'Chamada 33/2026')).toBe(false);
  });
});

describe('listagem de chamadas', () => {
  it('reconhece "Chamadas em Análise" como listagem, não como edital', () => {
    expect(linkEhListagemDeChamadas('https://www.gov.br/cnpq/pt-br/chamadas/analise-em-andamento')).toBe(true);
    expect(linkEhListagemDeChamadas('https://www.gov.br/cnpq/pt-br/chamadas/todas-as-chamadas/chamadas-2026/chamada-no-33-2026')).toBe(false);
  });
  it('só aproveita link de dentro da listagem que tem texto de chamada', () => {
    expect(linkEhChamadaDaListagem('https://www.gov.br/cnpq/pt-br/chamadas/chamada-33-2026', 'Chamada nº 33/2026 - Bolsas')).toBe(true);
    expect(linkEhChamadaDaListagem('https://www.gov.br/cnpq/pt-br/assuntos/noticias/x', 'Chamada publicada')).toBe(false);
    expect(linkEhChamadaDaListagem('https://www.gov.br/cnpq/pt-br/assuntos/popularizacao-da-ciencia/olimpiadas-cientificas', 'Olimpíadas Científicas (edital)')).toBe(false);
    expect(linkEhChamadaDaListagem('https://www.gov.br/cnpq/pt-br/sobre', 'Sobre o CNPq')).toBe(false);
  });
});

describe('textoTemVocabularioDeEdital: fallback HTML exige vocabulário de edital', () => {
  it('aceita texto de chamada e rejeita menu institucional', () => {
    expect(textoTemVocabularioDeEdital('Chamada Pública 33/2026 inscrições abertas até...')).toBe(true);
    expect(textoTemVocabularioDeEdital('Conheça o CNPq. Missão, visão e valores. Galeria de fotos.')).toBe(false);
  });
});
