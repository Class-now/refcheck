// Per-source politeness: rate limit + concurrency cap + retry with Retry-After + circuit breaker.
// Every outbound lookup goes through one of these so a 200-reference list never trips Crossref's
// 3 req/s search limit, and an upstream outage becomes "unverifiable" instead of "not found".

export class SourceUnavailable extends Error {
  constructor(source, reason) {
    super(`${source} unavailable: ${reason}`);
    this.source = source;
    this.reason = reason;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Limiter {
  /**
   * @param {string} name   source name used in errors and stats
   * @param {object} o
   * @param {number} o.rps          max request starts per second
   * @param {number} o.concurrency  max requests in flight
   * @param {number} [o.retries=2]  retries on 429 / 5xx / network error
   * @param {number} [o.backoffMs=500]  first back-off when the upstream sends no Retry-After (doubles per attempt)
   * @param {number} [o.breakAfter=5]  consecutive failures that open the circuit
   * @param {number} [o.coolMs=60000]  how long the circuit stays open
   * @param {() => number} [o.now]  clock (injectable for tests)
   * @param {(ms:number) => Promise<void>} [o.sleep]
   */
  constructor(name, { rps, concurrency, retries = 2, backoffMs = 500, breakAfter = 5, coolMs = 60_000, now = Date.now, sleep: sl = sleep } = {}) {
    this.name = name;
    this.gap = 1000 / rps;
    this.concurrency = concurrency;
    this.retries = retries;
    this.backoffMs = backoffMs;
    this.breakAfter = breakAfter;
    this.coolMs = coolMs;
    this.now = now;
    this.sleep = sl;
    this.inFlight = 0;
    this.nextStart = 0;
    this.waiters = [];
    this.failStreak = 0;
    this.openUntil = 0;
    this.stats = { calls: 0, retries: 0, throttled: 0, failed: 0 };
  }

  async #slot() {
    while (this.inFlight >= this.concurrency) await new Promise((r) => this.waiters.push(r));
    this.inFlight++;
    const t = this.now();
    const start = Math.max(t, this.nextStart);
    this.nextStart = start + this.gap;
    if (start > t) await this.sleep(start - t);
  }

  #release() {
    this.inFlight--;
    const w = this.waiters.shift();
    if (w) w();
  }

  /**
   * Run `doFetch()` (must return a fetch Response) under the limits.
   * Resolves to the Response for 2xx and 404 (caller decides what 404 means);
   * throws SourceUnavailable after retries are exhausted or while the circuit is open.
   */
  async run(doFetch) {
    if (this.now() < this.openUntil) throw new SourceUnavailable(this.name, 'circuit open');
    let lastReason = 'unknown';
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      await this.#slot();
      let res;
      try {
        this.stats.calls++;
        res = await doFetch();
      } catch (e) {
        lastReason = `network: ${e?.message || e}`;
      } finally {
        this.#release();
      }
      if (res && (res.ok || res.status === 404)) {
        this.failStreak = 0;
        return res;
      }
      if (res) {
        lastReason = `HTTP ${res.status}`;
        if (res.status !== 429 && res.status < 500) break; // 400/401/403: retrying will not help
        if (res.status === 429) this.stats.throttled++;
      }
      if (attempt < this.retries) {
        this.stats.retries++;
        const ra = Number(res?.headers?.get?.('retry-after'));
        const wait = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 10_000) : this.backoffMs * 2 ** attempt;
        // Back off the whole source, not just this call, so siblings don't hammer it meanwhile.
        this.nextStart = Math.max(this.nextStart, this.now() + wait);
        await this.sleep(wait);
      }
    }
    this.stats.failed++;
    if (++this.failStreak >= this.breakAfter) this.openUntil = this.now() + this.coolMs;
    throw new SourceUnavailable(this.name, lastReason);
  }
}

/** Default limits per source (2026-11 published limits; see ARCHITECTURE.md). Crossref values are its polite pool (requests carry a mailto). */
export const DEFAULT_LIMITS = {
  'crossref-doi': { rps: 8, concurrency: 3 },
  'crossref-search': { rps: 2.5, concurrency: 3 },
  arxiv: { rps: 1 / 3, concurrency: 1 },
  // The unauthenticated Semantic Scholar pool is shared by everyone and answers 429 in bursts:
  // wait longer, retry more, and re-close the circuit sooner than for the other sources.
  s2: { rps: 1, concurrency: 1, retries: 4, backoffMs: 1500, coolMs: 15_000 },
  openlibrary: { rps: 2, concurrency: 2 },
  doiorg: { rps: 5, concurrency: 2 },
};

/** Crossref's public pool (no mailto): DOI 5/s and search 1/s, one request in flight each (Crossref, Dec 2025). */
export const CROSSREF_PUBLIC = {
  'crossref-doi': { rps: 4, concurrency: 1 },
  'crossref-search': { rps: 0.9, concurrency: 1, retries: 3, backoffMs: 1000 },
};

/** Limits for a context: the polite pool when a Crossref contact address is configured, the public pool otherwise. */
export const limitsFor = ({ mailto } = {}) => (mailto ? {} : CROSSREF_PUBLIC);

export function makeLimiters(overrides = {}, opts = {}) {
  const out = {};
  for (const [k, v] of Object.entries({ ...DEFAULT_LIMITS, ...overrides })) out[k] = new Limiter(k, { ...DEFAULT_LIMITS[k], ...v, ...opts });
  return out;
}
