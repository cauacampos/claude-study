/**
 * Vagas para um trabalho pesado: no máximo `max` ao mesmo tempo, os outros esperam na ordem em
 * que chegaram. `enter` devolve a função que libera a vaga (chame num `finally`).
 */
export class Turns {
  private busy = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly max: number) {}

  async enter(): Promise<() => void> {
    if (this.busy < this.max) this.busy++;
    else await new Promise<void>((next) => this.waiting.push(next)); // a vaga passa direto para o próximo
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.busy--;
    };
  }
}
