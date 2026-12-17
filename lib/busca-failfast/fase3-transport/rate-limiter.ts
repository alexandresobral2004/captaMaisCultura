/**
 * Rate Limiter e controle de Politeness por hostname instanciado por execução.
 * Garante no máximo `maxConcorrenciaPorHost` conexões simultâneas e intervalo
 * mínimo entre requisições ao mesmo domínio governamental.
 */

export class HostRateLimiter {
  private readonly ultimoAcessoPorHost = new Map<string, number>();
  private readonly ativosPorHost = new Map<string, number>();
  private readonly filasEspera = new Map<string, Array<() => void>>();

  constructor(
    private readonly intervaloMinMs = 350,
    private readonly maxConcorrenciaPorHost = 2,
  ) {}

  async executar<T>(url: string, tarefa: () => Promise<T>): Promise<T> {
    let host = 'desconhecido';
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      // mantém host padrão
    }

    await this.adquirir(host);
    try {
      const agora = Date.now();
      const ultimo = this.ultimoAcessoPorHost.get(host) ?? 0;
      const falta = this.intervaloMinMs - (agora - ultimo);
      if (falta > 0) {
        await new Promise((resolve) => setTimeout(resolve, falta));
      }
      this.ultimoAcessoPorHost.set(host, Date.now());
      return await tarefa();
    } finally {
      this.liberar(host);
    }
  }

  private adquirir(host: string): Promise<void> {
    const ativos = this.ativosPorHost.get(host) ?? 0;
    if (ativos < this.maxConcorrenciaPorHost) {
      this.ativosPorHost.set(host, ativos + 1);
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const fila = this.filasEspera.get(host) ?? [];
      fila.push(() => {
        this.ativosPorHost.set(host, (this.ativosPorHost.get(host) ?? 0) + 1);
        resolve();
      });
      this.filasEspera.set(host, fila);
    });
  }

  private liberar(host: string): void {
    const ativos = Math.max(0, (this.ativosPorHost.get(host) ?? 1) - 1);
    this.ativosPorHost.set(host, ativos);
    const fila = this.filasEspera.get(host);
    if (fila && fila.length > 0 && ativos < this.maxConcorrenciaPorHost) {
      const proximo = fila.shift()!;
      proximo();
    }
  }
}
