/**
 * Peer reviews: another author role reviews a PR, read-only, as input to the
 * reviewer, whose verdict stays the only one. A peer review never changes a
 * PR's state by itself.
 *
 * Three markers, each a post's **first line, matched whole** (as in
 * `markers.ts`, and for the same reason):
 *
 * ```
 * <!-- crew-review-request role=<role>[,<role>...] -->               an author or a human asks
 * <!-- crew-review verdict=… sha=… peers=<role>[,<role>...] … -->    the reviewer asks, on its verdict
 * <!-- crew-peer-review role=<role> sha=<hex> verdict=approve|concerns|none -->   the peer answers
 * ```
 *
 * `verdict=none` is what the orchestrator posts on a peer's behalf when the
 * peer's session posted nothing, so a request is answered either way and the
 * loop cannot retry it forever. Only trusted posts (`PrSnapshot.reviews`)
 * are ever read.
 */
import { authors, type Config } from "./config.js";
import { firstLine, parseMarker, ROLE_LIST, type ReviewPost } from "./markers.js";

/** One peer's review of a PR. */
export interface PeerReview {
  /** The author role that reviewed. */
  role: string;
  /** The head commit it reviewed. */
  sha: string;
  /** `none`: the peer's session posted no review, and the orchestrator closed the request. */
  verdict: "approve" | "concerns" | "none";
}

/** A role with a peer review owed on a PR, and when it was (last) asked for. */
export interface PeerRequest {
  role: string;
  /** The latest request's `submittedAt`. A peer review strictly after it answers it. */
  at: string;
}

/** A role a request named that cannot give a peer review, and why. */
export interface IgnoredRequest {
  role: string;
  why: string;
}

/** The roles an author's or human's request on `body`'s first line names, or null if it carries none. */
export function parseReviewRequest(body: string): string[] | null {
  const m = new RegExp(`^<!--\\s*crew-review-request\\s+role=(${ROLE_LIST})\\s*-->$`).exec(firstLine(body));
  return m ? m[1]!.split(",") : null;
}

/** The peer-review marker on `body`'s first line, or null. */
export function parsePeerReview(body: string): PeerReview | null {
  const m = /^<!--\s*crew-peer-review\s+role=([a-z][a-z0-9-]*)\s+sha=([0-9a-f]+)\s+verdict=(approve|concerns|none)\s*-->$/.exec(
    firstLine(body),
  );
  return m ? { role: m[1]!, sha: m[2]!, verdict: m[3] as PeerReview["verdict"] } : null;
}

/** Whether `posts` hold a peer review by `role` posted strictly after `at`. */
export function hasPeerReview(posts: readonly ReviewPost[], role: string, at: string): boolean {
  const since = Date.parse(at);
  return posts.some((p) => Date.parse(p.submittedAt) > since && parsePeerReview(p.body)?.role === role);
}

/**
 * The peer reviews owed on a PR whose author role is `author` (null: no role's), in config
 * order, and the requests that cannot be honoured.
 *
 * Every role a request (`crew-review-request`) or a verdict's `peers=` names
 * is asked at that post's time. A role is owed a review while its latest
 * request has no peer review by it strictly after. Only another author role
 * can give one: a request naming an unknown role, the reviewer, or the PR's
 * own author is ignored (each such role is reported once).
 */
export function peerRequests(
  config: Config,
  posts: readonly ReviewPost[],
  author: string | null,
): { outstanding: PeerRequest[]; ignored: IgnoredRequest[] } {
  const latest = new Map<string, string>();
  const ignored = new Map<string, string>();
  for (const post of posts) {
    const roles = parseReviewRequest(post.body) ?? parseMarker(post.body, config.markerTags)?.peers ?? [];
    for (const role of roles) {
      const r = config.roles[role];
      const why =
        r === undefined
          ? "there is no role by that name"
          : r.kind === "reviewer"
            ? "it is the reviewer, whose review this is input to"
            : role === author
              ? "it is the PR's own author"
              : null;
      if (why !== null) {
        if (!ignored.has(role)) ignored.set(role, why);
        continue;
      }
      const seen = latest.get(role);
      if (seen === undefined || Date.parse(post.submittedAt) > Date.parse(seen)) latest.set(role, post.submittedAt);
    }
  }
  const outstanding = authors(config).flatMap(([role]) => {
    const at = latest.get(role);
    return at !== undefined && !hasPeerReview(posts, role, at) ? [{ role, at }] : [];
  });
  return { outstanding, ignored: [...ignored].map(([role, why]) => ({ role, why })) };
}
