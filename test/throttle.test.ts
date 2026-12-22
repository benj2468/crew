import { Octokit } from "@octokit/rest";
import { describe, expect, it } from "vitest";
import { rateLimitWait, throttledFetch } from "../src/throttle.js";

const SECONDARY = JSON.stringify({ message: "You have exceeded a secondary rate limit. Please wait a few minutes before you try again." });
const json = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "content-type": "application/json", ...headers } });

/** A clock that `sleep` moves, so no test waits. */
function clock() {
  let t = 1_000_000;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => t,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
  };
}

/** A fetch that answers from `answers` in order, then 200s. */
function scripted(...answers: Response[]) {
  const calls: (RequestInit | undefined)[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    calls.push(init);
    return answers.shift() ?? json("[]");
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

describe("throttledFetch", () => {
  it("never has more than the cap in flight, and finishes them all", async () => {
    let active = 0;
    let peak = 0;
    let done = 0;
    const f = throttledFetch({
      concurrency: 8,
      fetch: (async () => {
        peak = Math.max(peak, ++active);
        await new Promise((r) => setTimeout(r, 1));
        active--;
        done++;
        return json("[]");
      }) as typeof fetch,
    });
    await Promise.all(Array.from({ length: 90 }, () => f("https://x")));
    expect(peak).toBe(8);
    expect(done).toBe(90);
  });

  it("frees its slot when a request throws", async () => {
    let n = 0;
    const f = throttledFetch({
      concurrency: 1,
      fetch: (async () => {
        if (n++ === 0) throw new Error("socket");
        return json("[]");
      }) as typeof fetch,
    });
    const [a, b] = await Promise.allSettled([f("https://x"), f("https://x")]);
    expect([a!.status, b!.status]).toEqual(["rejected", "fulfilled"]);
  });

  it("returns a refusal at once by default", async () => {
    const c = clock();
    const s = scripted(json(SECONDARY, 403));
    const res = await throttledFetch({ ...c, fetch: s.fetch })("https://x");
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("secondary");
    expect(s.calls).toHaveLength(1);
    expect(c.sleeps).toEqual([]);
  });

  it("waits as long as retry-after says, then repeats the same request", async () => {
    const c = clock();
    const s = scripted(json(SECONDARY, 403, { "retry-after": "30" }));
    const res = await throttledFetch({ ...c, fetch: s.fetch, maxWaitMs: 600_000 })("https://x", { method: "POST", body: "b" });
    expect(res.status).toBe(200);
    expect(c.sleeps).toEqual([30_000]);
    expect(s.calls).toEqual([{ method: "POST", body: "b" }, { method: "POST", body: "b" }]);
  });

  it("waits longer each time when GitHub names no time, and gives up past maxWaitMs", async () => {
    const c = clock();
    const s = scripted(...Array.from({ length: 9 }, () => json(SECONDARY, 403)));
    const res = await throttledFetch({ ...c, fetch: s.fetch, maxWaitMs: 200_000 })("https://x");
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("secondary");
    expect(c.sleeps).toEqual([60_000, 120_000]);
  });

  it("pauses the other requests too, and reports the pause once", async () => {
    const c = clock();
    const waits: number[] = [];
    const sentAt: number[] = [];
    const s = scripted(json(SECONDARY, 403, { "retry-after": "30" }));
    const start = c.now();
    const f = throttledFetch({
      ...c,
      concurrency: 1,
      maxWaitMs: 600_000,
      onWait: (ms) => waits.push(ms),
      fetch: ((u: string, i?: RequestInit) => {
        sentAt.push(c.now() - start);
        return s.fetch(u, i);
      }) as typeof fetch,
    });
    const all = await Promise.all([f("https://x"), f("https://x"), f("https://x")]);
    expect(all.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(waits).toEqual([30_000]);
    // One queued request may already hold the freed slot when the refusal is read.
    expect(sentAt.filter((t) => t < 30_000).length).toBeLessThanOrEqual(2);
  });

  it("carries an Octokit client through a limit", async () => {
    const c = clock();
    const s = scripted(json(SECONDARY, 403));
    const octokit = new Octokit({ request: { fetch: throttledFetch({ ...c, fetch: s.fetch, maxWaitMs: 600_000 }) } });
    await expect(octokit.paginate(octokit.rest.pulls.list, { owner: "a", repo: "b" })).resolves.toEqual([]);
    expect(s.calls).toHaveLength(2);
  });
});

describe("rateLimitWait", () => {
  it("is null for a success and for an ordinary 403", async () => {
    expect(await rateLimitWait(json("[]"), 0, 0)).toBeNull();
    expect(await rateLimitWait(json('{"message":"Resource not accessible by integration"}', 403), 0, 0)).toBeNull();
  });

  it("waits for the reset when the hourly quota is spent", async () => {
    const res = json("{}", 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "100" });
    expect(await rateLimitWait(res, 0, 40_000)).toBe(60_000);
  });
});
