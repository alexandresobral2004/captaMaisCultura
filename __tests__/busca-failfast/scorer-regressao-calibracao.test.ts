import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  extrairFeatures,
  criarModeloPadraoRegressaoLogistica,
  avaliarComRegressaoLogistica,
  calcularProbabilidadeEncerrado,
  calibrarNovoModelo,
  type FeaturesEdital,
  type AmostrasParaTreinamento,
} from '../../lib/busca-failfast/fase7-governance/scorer-regressao-logistica';

describe('Scorer - Regressão Logística Calibração', () => {
  const hojeIso = '2026-12-16';
  const modelo = criarModeloPadraoRegressaoLogistica();

  it('deve carregar golden dataset e extrair features', () => {
    const manifestPath = path.join(
      process.cwd(),
      '__tests__',
      'fixtures',
      'golden-dataset',
      'manifest.json',
    );

    const corpus = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      hojeReferenciaIso: string;
      amostras: Array<{
        id: string;
        esperadoEditalValido: boolean;
        titulo: string;
        texto: string;
      }>;
    };

    expect(corpus.amostras.length).toBeGreaterThanOrEqual(20);

    const features = corpus.amostras.map((amostra) =>
      extrairFeatures({
        id: amostra.id,
        texto: amostra.texto,
        hojeIso: corpus.hojeReferenciaIso,
      }),
    );

    expect(features).toHaveLength(corpus.amostras.length);
    expect(features[0]).toHaveProperty('palavrasEncerramentoCount');
    expect(features[0]).toHaveProperty('palavrasAberturaCount');
  });

  it('deve detectar editais encerrados com probabilidade > 0.3', () => {
    const textosEncerrados = [
      'RESULTADO DIVULGADO - Edital Nº 01/2025. Os projetos aprovados encontram-se listados.',
      'EDITAL CONCLUÍDO - Processo de seleção foi encerrado. Candidatos selecionados.',
      'RESULTADO FINAL - Premiados e agraciados já foram publicados.',
      'INSCRIÇÃO FINALIZADA - Período encerrado em 31/10/2026. Nenhuma inscrição será aceita.',
    ];

    for (const texto of textosEncerrados) {
      const features = extrairFeatures({
        id: `teste-encerrado-${Math.random()}`,
        texto,
        hojeIso,
      });

      const resultado = avaliarComRegressaoLogistica({
        features,
        modelo,
      });

      // Deve ter probabilidade significativa (modelo é indicativo, não determinístico)
      expect(resultado.probEncerramentoPorModelo).toBeGreaterThan(0.3);
      console.log(`Encerrado: "${texto.substring(0, 40)}..." → Prob: ${resultado.probEncerramentoPorModelo.toFixed(3)}`);
    }
  });

  it('deve detectar editais abertos com baixa probabilidade de encerramento', () => {
    const textosAbertos = [
      'EDITAL Nº 03/2027 - FOMENTO À DANÇA. Inscrições abertas de 01/01/2027 até 15/02/2027. Elegibilidade: artistas residentes no Ceará.',
      'Chamada FUNCAP nº 11/2027 - Pesquisa em Blockchain. Abertura de inscrições programada para 02/01/2027. Fomento a startups.',
      'CHAMADA NACIONAL Nº 02/2027 - Patrimônio Cultural. Inscrições de 01/02 a 30/03/2027 no sistema Salic. Elegibilidade: ONGs e comunidades tradicionais.',
    ];

    for (const texto of textosAbertos) {
      const features = extrairFeatures({
        id: `teste-aberto-${Math.random()}`,
        texto,
        hojeIso,
      });

      const resultado = avaliarComRegressaoLogistica({
        features,
        modelo,
      });

      // Deve ter baixa probabilidade de ser encerrado
      expect(resultado.probEncerramentoPorModelo).toBeLessThan(0.6);
      console.log(`Aberto: "${texto.substring(0, 40)}..." → Prob: ${resultado.probEncerramentoPorModelo.toFixed(3)}`);
    }
  });

  it('deve extrair features corretas para caso positivo (edital aberto)', () => {
    const textoAberto = `EDITAL DE CHAMAMENTO PÚBLICO Nº 03/2027 - FOMENTO À DANÇA.
A Secretaria torna pública a abertura de inscrições para seleção de projetos de dança.
1. DO OBJETO: Fomentar a criação, produção e circulação de obras de dança.
2. DOS RECURSOS: R$ 2.800.000,00
3. ELEGIBILIDADE: Coreógrafos e grupos de dança domiciliados no Ceará.
4. DAS INSCRIÇÕES: Gratuitas de 01/01/2027 até 15/02/2027.
5. DOS CRITÉRIOS: Mérito coreográfico, relevância artística e acessibilidade.`;

    const features = extrairFeatures({
      id: 'teste-positivo',
      texto: textoAberto,
      hojeIso,
    });

    expect(features.palavrasAberturaCount).toBeGreaterThan(0); // Deve ter "abertura", "inscrições", "seleção", etc
    expect(features.palavrasEncerramentoCount).toBeLessThanOrEqual(1); // Editais abertos têm poucas palavras de encerramento
    expect(features.datasFuturasProximidade).toBeGreaterThan(0.3); // Datas futuras
  });

  it('deve extrair features corretas para caso negativo (edital encerrado)', () => {
    const textoEncerrado = `RESULTADO FINAL DIVULGADO - EDITAL Nº 01/2025.
A Secretaria comunica o resultado final da seleção realizada.
Os projetos aprovados e habilitados encontram-se listados abaixo.
1. RESULTADO DIVULGADO EM 15/12/2026.
2. PROJETOS SELECIONADOS:
   - Projeto A: 95 pontos (Aprovado)
   - Projeto B: 92 pontos (Aprovado)
3. Os candidatos aprovados deverão comparecer para assinatura de termo.
Este resultado é definitivo e encerrado para novas inscrições.`;

    const features = extrairFeatures({
      id: 'teste-negativo',
      texto: textoEncerrado,
      hojeIso,
    });

    expect(features.palavrasEncerramentoCount).toBeGreaterThan(1); // Deve ter "divulgado", "encerrado", "aprovado", etc
    expect(features.secoesResultadoCount).toBeGreaterThan(0); // Deve detectar seções de resultado
  });

  it('deve calcular probabilidade com regressão logística corretamente', () => {
    const features: FeaturesEdital = {
      id: 'teste-logistica',
      palavrasEncerramentoCount: 3,
      palavrasAberturaCount: 1,
      padroesConclusivosCount: 2,
      padroesFuturosCount: 0,
      datasFuturasProximidade: 0.1,
      secoesResultadoCount: 2,
      secoesAbertoCount: 0,
      extensaoDocumento: 0.3,
      denunciasTextoAntigo: 0,
    };

    const prob = calcularProbabilidadeEncerrado(features, modelo);

    expect(prob).toBeGreaterThanOrEqual(0);
    expect(prob).toBeLessThanOrEqual(1);
    expect(prob).toBeGreaterThan(0.5); // Deve indicar provável encerramento
  });

  it('deve treinar novo modelo a partir de amostras', () => {
    const amostras: AmostrasParaTreinamento[] = [
      {
        id: 'amostra-1',
        esperadoEncerrado: true,
        scoreBase: 10,
        features: {
          id: 'amostra-1',
          palavrasEncerramentoCount: 5,
          palavrasAberturaCount: 1,
          padroesConclusivosCount: 3,
          padroesFuturosCount: 0,
          datasFuturasProximidade: 0,
          secoesResultadoCount: 3,
          secoesAbertoCount: 0,
          extensaoDocumento: 0.5,
          denunciasTextoAntigo: 0,
        },
      },
      {
        id: 'amostra-2',
        esperadoEncerrado: false,
        scoreBase: 90,
        features: {
          id: 'amostra-2',
          palavrasEncerramentoCount: 0,
          palavrasAberturaCount: 4,
          padroesConclusivosCount: 0,
          padroesFuturosCount: 2,
          datasFuturasProximidade: 0.8,
          secoesResultadoCount: 0,
          secoesAbertoCount: 4,
          extensaoDocumento: 0.8,
          denunciasTextoAntigo: 0,
        },
      },
    ];

    const novoModelo = calibrarNovoModelo(amostras);

    expect(novoModelo.pesos).toBeDefined();
    expect(novoModelo.versao).toBe('2.0');

    // Teste com novo modelo
    const prob1 = calcularProbabilidadeEncerrado(amostras[0].features, novoModelo);
    const prob2 = calcularProbabilidadeEncerrado(amostras[1].features, novoModelo);

    expect(prob1).toBeGreaterThan(prob2);
  });

  it('deve providenciar motivos principais da decisão', () => {
    const features: FeaturesEdital = {
      id: 'teste-motivos',
      palavrasEncerramentoCount: 4,
      palavrasAberturaCount: 0,
      padroesConclusivosCount: 3,
      padroesFuturosCount: 0,
      datasFuturasProximidade: 0.1,
      secoesResultadoCount: 4,
      secoesAbertoCount: 0,
      extensaoDocumento: 0.4,
      denunciasTextoAntigo: 0,
    };

    const resultado = avaliarComRegressaoLogistica({
      features,
      modelo,
    });

    expect(resultado.motivosPrincipais.length).toBeGreaterThan(0);
    expect(resultado.motivosPrincipais.length).toBeLessThanOrEqual(5);
    console.log('Motivos:', resultado.motivosPrincipais);
  });

  it('deve fazer integração: golden dataset + features + modelo', () => {
    const manifestPath = path.join(
      process.cwd(),
      '__tests__',
      'fixtures',
      'golden-dataset',
      'manifest.json',
    );

    const corpus = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      hojeReferenciaIso: string;
      amostras: Array<{
        id: string;
        esperadoEditalValido: boolean;
        texto: string;
      }>;
    };

    const amostras: AmostrasParaTreinamento[] = corpus.amostras.map((item) => ({
      id: item.id,
      esperadoEncerrado: !item.esperadoEditalValido,
      scoreBase: item.esperadoEditalValido ? 80 : 20,
      features: extrairFeatures({
        id: item.id,
        texto: item.texto,
        hojeIso: corpus.hojeReferenciaIso,
      }),
    }));

    // Avalia com modelo padrão
    let acertos = 0;
    for (const amostra of amostras) {
      const resultado = avaliarComRegressaoLogistica({
        features: amostra.features,
        modelo,
      });

      const previsto = resultado.probEncerramentoPorModelo > 0.5;
      if (previsto === amostra.esperadoEncerrado) acertos += 1;
    }

    const acuracia = acertos / amostras.length;
    console.log(`Acurácia modelo padrão: ${(acuracia * 100).toFixed(1)}%`);

    // Treina novo modelo
    const novoModelo = calibrarNovoModelo(amostras);

    // Avalia com novo modelo
    let acertosNovo = 0;
    for (const amostra of amostras) {
      const resultado = avaliarComRegressaoLogistica({
        features: amostra.features,
        modelo: novoModelo,
      });

      const previsto = resultado.probEncerramentoPorModelo > 0.5;
      if (previsto === amostra.esperadoEncerrado) acertosNovo += 1;
    }

    const acuraciaNova = acertosNovo / amostras.length;
    console.log(`Acurácia modelo treinado: ${(acuraciaNova * 100).toFixed(1)}%`);

    // Novo modelo deve ser pelo menos razoável (>50% é baseline)
    expect(acuraciaNova).toBeGreaterThan(0.5);
  });
});
