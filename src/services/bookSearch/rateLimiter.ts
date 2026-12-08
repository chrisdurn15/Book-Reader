export class RateLimiter {
  private lastCall = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private minIntervalMs: number) {}

  schedule<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const now = Date.now();
      const wait = this.minIntervalMs - (now - this.lastCall);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastCall = Date.now();
      return fn();
    });
    this.queue = run.then(() => undefined, () => undefined);
    return run as Promise<T>;
  }
}
