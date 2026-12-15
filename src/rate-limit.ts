// Requests per client and minute, in this process's memory. Signed requests (RisoBuddy) get a
// higher limit than unsigned ones on the public routes.

export interface RateLimitOptions {
  signedPerMinute?: number;
  unsignedPerMinute?: number;
}

export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private readonly signed: number;
  private readonly unsigned: number;
  private readonly now: () => number;

  constructor(options: RateLimitOptions = {}, now: () => number = Date.now) {
    this.signed = options.signedPerMinute ?? 600;
    this.unsigned = options.unsignedPerMinute ?? 60;
    this.now = now;
  }

  // Seconds to wait, or 0 when the request may go ahead.
  take(client: string, signed: boolean): number {
    const now = this.now();
    const key = `${signed ? 's' : 'u'}:${client}`;
    let window = this.windows.get(key);
    if (!window || now - window.start >= 60_000) {
      if (this.windows.size > 10_000) this.sweep(now);
      window = { start: now, count: 0 };
      this.windows.set(key, window);
    }
    window.count += 1;
    const limit = signed ? this.signed : this.unsigned;
    return window.count > limit ? Math.ceil((window.start + 60_000 - now) / 1000) : 0;
  }

  private sweep(now: number): void {
    for (const [key, window] of this.windows) {
      if (now - window.start >= 60_000) this.windows.delete(key);
    }
  }
}
