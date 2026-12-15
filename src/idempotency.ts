// Remembers the answer to each order request for 24 hours, so RisoBuddy's retries never
// create a second order.

export interface StoredAnswer {
  // SHA-256 of the request body, to refuse the same key with a different order.
  bodyHash: string;
  status: number;
  body: string;
}

// Where answers are kept. The default lives in this process's memory: a store running several
// processes or servers must pass a shared one (Redis, its database), or a retry reaching
// another process could create a second order.
export interface IdempotencyStore {
  get(key: string): Promise<StoredAnswer | undefined>;
  set(key: string, answer: StoredAnswer, ttlSeconds: number): Promise<void>;
}

export const IDEMPOTENCY_TTL_S = 24 * 60 * 60;

export class MemoryIdempotencyStore implements IdempotencyStore {
  private readonly answers = new Map<string, { answer: StoredAnswer; expires: number }>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  async get(key: string): Promise<StoredAnswer | undefined> {
    const entry = this.answers.get(key);
    if (!entry) return undefined;
    if (entry.expires <= this.now()) {
      this.answers.delete(key);
      return undefined;
    }
    return entry.answer;
  }

  async set(key: string, answer: StoredAnswer, ttlSeconds: number): Promise<void> {
    const now = this.now();
    // Expired answers are removed as new ones arrive, so memory stays bounded by a day's orders.
    for (const [k, entry] of this.answers) {
      if (entry.expires > now) break;
      this.answers.delete(k);
    }
    this.answers.set(key, { answer, expires: now + ttlSeconds * 1000 });
  }
}
