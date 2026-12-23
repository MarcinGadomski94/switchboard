/**
 * D206 · the reads that can take long (they walk git working trees or files, or wait for a save point) and that
 * nothing urgent waits for. A browser opens at most six connections to Switchboard, one of them the `/hub` stream:
 * a few of these at once held up everything else, such as the card an agent waits with.
 */
export function isSlowRead(path: string): boolean {
  return /^\/api\/(terminals|sessions\/[^/?]+\/(checkpoints|files|turn-changes|diff\/count))(\?|$)/.test(path);
}

/** How many of them run at once: two connections stay free. */
export const SLOW_READS_MAX = 3;

/** Runs at most `max` works at once; the rest wait their turn, in order. */
export class Lane {
  #free: number;
  readonly #waiting: Array<() => void> = [];

  constructor(max: number) {
    this.#free = max;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.#free > 0) this.#free -= 1;
    else await new Promise<void>((go) => this.#waiting.push(go));
    try {
      return await work();
    } finally {
      // The place goes straight to the next one waiting.
      const next = this.#waiting.shift();
      if (next) next();
      else this.#free += 1;
    }
  }
}
