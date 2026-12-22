/**
 * Keeping crew inside GitHub's secondary rate limits.
 *
 * GitHub refuses bursts whatever is left of the hourly quota: at most 100
 * requests at once per account, and a cap on the server time they take. A
 * snapshot reads five lists per open PR, so a team with twenty PRs open could
 * trip it in one `Promise.all`. {@link throttledFetch} is the `fetch` under a
 * client, so every caller's requests share one cap without knowing it.
 */

/** Requests one client has in flight at once. */
export const MAX_CONCURRENT = 8;

/** GitHub's advice when a secondary limit names no time: a minute, then longer each time. */
const DEFAULT_WAIT_MS = 60_000;

export interface ThrottleOptions {
  concurrency?: number;
  /**
   * How long one request may go on waiting out rate limits, from its first
   * refusal. Default 0: a refusal is returned at once, for callers that will
   * ask again anyway (poke, the dashboard) and must not hang.
   */
  maxWaitMs?: number;
  /** Told once per pause, not once per refused request. */
  onWait?: (ms: number) => void;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * How long GitHub asks us to wait after `res`, or null if it is not a rate
 * limit (an ordinary 403 is a missing permission: waiting will not help).
 */
export async function rateLimitWait(res: Response, attempt: number, now: number): Promise<number | null> {
  if (res.status !== 403 && res.status !== 429) return null;
  const after = Number(res.headers.get("retry-after") ?? NaN);
  if (Number.isFinite(after)) return Math.max(after, 1) * 1000;
  const reset = Number(res.headers.get("x-ratelimit-reset") ?? NaN);
  if (res.headers.get("x-ratelimit-remaining") === "0" && Number.isFinite(reset)) return Math.max(reset * 1000 - now, 1000);
  if (res.status === 429 || /secondary rate limit/i.test(await res.clone().text())) return DEFAULT_WAIT_MS * 2 ** attempt;
  return null;
}

/**
 * A `fetch` that runs at most `concurrency` requests at once and, given
 * `maxWaitMs`, waits out a rate limit and asks again. A refusal pauses every
 * request, since asking on while limited prolongs it. Repeating a write is
 * safe: a refused request was never carried out.
 */
export function throttledFetch(opts: ThrottleOptions = {}): typeof fetch {
  const concurrency = opts.concurrency ?? MAX_CONCURRENT;
  const maxWaitMs = opts.maxWaitMs ?? 0;
  const send = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;

  let active = 0;
  const queue: (() => void)[] = [];
  let pausedUntil = 0;

  const acquire = async () => {
    if (active < concurrency) active++;
    else await new Promise<void>((r) => queue.push(r)); // release() hands its slot over
  };
  const release = () => {
    const next = queue.shift();
    if (next) next();
    else active--;
  };

  return async (input, init) => {
    let deadline: number | undefined;
    for (let attempt = 0; ; attempt++) {
      await acquire();
      let res: Response;
      try {
        while (pausedUntil > now()) await sleep(pausedUntil - now());
        res = await send(input, init);
      } finally {
        release();
      }
      if (maxWaitMs <= 0) return res;
      const wait = await rateLimitWait(res, attempt, now());
      if (wait === null) return res;
      const t = now();
      deadline ??= t + maxWaitMs;
      if (t + wait > deadline) return res;
      if (pausedUntil <= t) opts.onWait?.(wait);
      pausedUntil = Math.max(pausedUntil, t + wait);
      await res.body?.cancel();
    }
  };
}
