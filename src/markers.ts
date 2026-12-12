/**
 * Review markers: the one machine-readable line at the top of every reviewer
 * comment or review, which is where the loop keeps its per-PR state.
 *
 * ```
 * <!-- crew-review verdict=approve|changes|reject sha=<hex> [notes=N] [peers=a,b] [lane=in|out] [next=restart|human] -->
 * ```
 *
 * `next=ben` (wayfinder's spelling) is read as `next=human`. `peers` names
 * author roles the reviewer wants a peer review from (see `peers.ts`).
 * `lane=out` is the reviewer's judgement that the PR leaves its author's
 * lane: an approval that carries it goes to a human. `lane=in`, or no
 * `lane`, is the default.
 *
 * `reject` is the reviewer saying the PR should not exist at all: the loop
 * closes it (see `loop.ts`), and ignores any `notes`, `peers`, `lane` or `next`.
 *
 * A marker is a post's **first line, matched whole**, so a post carries at
 * most one. Anywhere else it could be smuggled in: a reviewer quoting the PR
 * description (which anyone can write) would bring a forged marker with it.
 */

/** One reviewer verdict. */
export interface Marker {
  verdict: "approve" | "changes" | "reject";
  /** The head commit the review was of. */
  sha: string;
  /** Non-blocking notes worth another round; 0 when absent. */
  notes: number;
  /** Author roles asked for a peer review (`peers=`); empty when absent. */
  peers: string[];
  /** The reviewer judged that the PR leaves its author's lane (`lane=out`). */
  outOfLane: boolean;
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

/** A post's first line, without trailing whitespace (or a CR). The only line a marker is read from. */
export function firstLine(body: string): string {
  return body.split("\n", 1)[0]!.replace(/\s+$/, "");
}

/** A comma-separated list of role names, as markers write them (the config's role-name rule). */
export const ROLE_LIST = "[a-z][a-z0-9-]*(?:,[a-z][a-z0-9-]*)*";

/**
 * The marker on `body`'s first line, if that whole line is one with a tag in
 * `tags`; otherwise null. Nothing past the first line is ever read.
 */
export function parseMarker(body: string, tags: readonly string[]): Marker | null {
  // Tags are validated as kebab-case by the config schema, so they need no escaping.
  const re = new RegExp(
    `^<!--\\s*(?:${tags.join("|")})\\s+verdict=(approve|changes|reject)\\s+sha=([0-9a-f]+)` +
      `(?:\\s+notes=(\\d+))?(?:\\s+peers=(${ROLE_LIST}))?(?:\\s+lane=(in|out))?(?:\\s+next=(restart|human|ben))?\\s*-->$`,
  );
  const match = re.exec(firstLine(body));
  if (!match) return null;
  const [, verdict, sha, notes, peers, lane, next] = match;
  const m: Marker = {
    verdict: verdict as Marker["verdict"],
    sha: sha!,
    notes: notes ? Number(notes) : 0,
    peers: peers ? peers.split(",") : [],
    outOfLane: lane === "out",
  };
  if (next) m.next = next === "restart" ? "restart" : "human";
  return m;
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
