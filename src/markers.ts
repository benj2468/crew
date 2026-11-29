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
export function parseMarkers(_body: string, _tags: readonly string[]): Marker[] {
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
  _posts: readonly ReviewPost[],
  _handbackAt: string | null,
  _tags: readonly string[],
): CycleCounts {
  throw new Error("not implemented");
}
