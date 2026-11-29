/**
 * Review markers: the one machine-readable line at the top of every reviewer
 * comment or review, which is where the loop keeps its per-PR state.
 *
 * ```
 * <!-- crew-review verdict=approve|changes sha=<hex> [notes=N] [next=restart|human] -->
 * ```
 *
 * `next=ben` (wayfinder's spelling) is read as `next=human`.
 *
 * A marker is a post's **first line, matched whole**, so a post carries at
 * most one. Anywhere else it could be smuggled in: a reviewer quoting the PR
 * description (which anyone can write) would bring a forged marker with it.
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

/**
 * The marker on `body`'s first line, if that whole line is one with a tag in
 * `tags`; otherwise null. Nothing past the first line is ever read.
 */
export function parseMarker(_body: string, _tags: readonly string[]): Marker | null {
  throw new Error("not implemented");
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
    const m = parseMarker(post.body, tags);
    if (m === null) continue;
    if (m.next === "restart") {
      restarts++;
      rounds = 0;
    } else {
      rounds++;
    }
  }
  return { rounds, restarts };
}
