/**
 * "Since your last visit", without server-side state.
 *
 * One cookie holds two times: when the previous visit ended (`seen`) and the
 * last request (`last`). The home page refreshes itself every minute, so a
 * request within {@link SESSION_GAP_MS} of the last one is the same visit and
 * `seen` stays put; after a longer gap, `seen` moves to where the previous
 * visit ended.
 */

/** The cookie's name. */
export const VISIT_COOKIE = "crew_visit";
/** A pause longer than this starts a new visit. */
export const SESSION_GAP_MS = 30 * 60_000;

/** What {@link visit} decides. */
export interface Visit {
  /** Show changes since this time; null on a first visit (the page then shows the last 24 hours). */
  since: Date | null;
  /** The `Set-Cookie` header value to send back. */
  setCookie: string;
}

/** Read the `Cookie` header and decide this request's "since" and the new cookie. */
export function visit(cookieHeader: string | undefined, now: Date): Visit {
  const t = now.getTime();
  let seen = 0;
  let last = 0;
  for (const part of (cookieHeader ?? "").split(";")) {
    const [k, v] = part.trim().split("=", 2);
    if (k !== VISIT_COOKIE || v === undefined) continue;
    const m = /^(\d{1,15})\.(\d{1,15})$/.exec(v);
    if (!m) continue;
    const a = Number(m[1]);
    const b = Number(m[2]);
    // Reject times in the future or out of order: a tampered or clock-skewed cookie.
    if (b <= t && a <= b) {
      seen = a;
      last = b;
    }
  }
  if (last && t - last > SESSION_GAP_MS) seen = last;
  return {
    since: seen ? new Date(seen) : null,
    setCookie: `${VISIT_COOKIE}=${seen}.${t}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict`,
  };
}
