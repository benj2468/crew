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
  throw new Error("not implemented");
}
