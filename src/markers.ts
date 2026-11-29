/**
 * Review markers: the one machine-readable line at the top of every reviewer
 * comment or review, which is where the loop keeps its per-PR state.
 *
 * ```
 * <!-- crew-review verdict=approve|changes sha=<hex> [notes=N] [next=restart|human] -->
 * ```
 *
 * `next=ben` (wayfinder's spelling) is read as `next=human`.
 */

/** One reviewer verdict. */
export interface Marker {
  verdict: "approve" | "changes";
  /** The head commit the review was of. */
  sha: string;
  /** Non-blocking notes worth another round; 0 when absent. */
  notes: number;
  /** What the reviewer chose after the round cap: start over, or hand to a human. */
  next?: "restart" | "human";
}

/** A reviewer post that may carry a marker. */
export interface ReviewPost {
  /** ISO-8601 timestamp. */
  submittedAt: string;
  body: string;
}

/** Rounds and restarts in the PR's current cycle. */
export interface CycleCounts {
  /** Reviews since the last restart (or the cycle's start). */
  rounds: number;
  /** `next=restart` reviews in this cycle. */
  restarts: number;
}

/** Every marker in `body` whose tag is one of `tags`, in order. Malformed lines are ignored. */
export function parseMarkers(body: string, tags: readonly string[]): Marker[] {
  // Tags are validated as kebab-case by the config schema, so they need no escaping.
  const re = new RegExp(
    `<!--\\s*(?:${tags.join("|")})\\s+verdict=(approve|changes)\\s+sha=([0-9a-f]+)` +
      `(?:\\s+notes=(\\d+))?(?:\\s+next=(restart|human|ben))?\\s*-->`,
    "g",
  );
  return [...body.matchAll(re)].map(([, verdict, sha, notes, next]) => {
    const m: Marker = { verdict: verdict as Marker["verdict"], sha: sha!, notes: notes ? Number(notes) : 0 };
    if (next) m.next = next === "restart" ? "restart" : "human";
    return m;
  });
}

/**
 * Count the current cycle's rounds and restarts.
 *
 * A cycle starts at the last time a human handed the PR back (`handbackAt`,
 * null if never), so only posts strictly after it count. A `next=restart`
 * review closes a round sequence: it counts as a restart, not a round, and
 * resets the round count.
 */
export function cycleCounts(
  posts: readonly ReviewPost[],
  handbackAt: string | null,
  tags: readonly string[],
): CycleCounts {
  const since = handbackAt === null ? -Infinity : Date.parse(handbackAt);
  let rounds = 0;
  let restarts = 0;
  for (const post of posts) {
    if (!(Date.parse(post.submittedAt) > since)) continue;
    for (const m of parseMarkers(post.body, tags)) {
      if (m.next === "restart") {
        restarts++;
        rounds = 0;
      } else {
        rounds++;
      }
    }
  }
  return { rounds, restarts };
}
