/**
 * GitHub reads for `status` and the loop.
 *
 * Split in two: {@link toSnapshot} is pure and holds every trust decision
 * (whose markers count, who can hand a PR back), so it is unit-tested; the
 * fetch functions only page through the REST API and hand it the results.
 */
import type { Config } from "./config.js";
import type { PrSnapshot } from "./status.js";

/** The fields of a REST pull request that crew reads. */
export interface RawPull {
  number: number;
  title: string;
  head: { ref: string };
  labels: { name?: string }[];
}

/** A PR review or an issue comment, as the REST API returns it. */
export interface RawPost {
  user: { login: string } | null;
  body?: string | null;
  /** Set on reviews. */
  submitted_at?: string | null;
  /** Set on issue comments. */
  created_at?: string;
}

/** An issue timeline event, as the REST API returns it. */
export interface RawEvent {
  event?: string;
  label?: { name: string };
  actor?: { login: string } | null;
  created_at?: string;
}

/**
 * Build a PR snapshot from raw API results.
 *
 * - Review posts are the PR's reviews and issue comments together (so both
 *   `review.style`s are read), oldest first, keeping only those written by a
 *   login in `humans` or `agentLogins`. A marker from anyone else would let
 *   them forge a verdict.
 * - `handbackAt` is the latest removal of the needs-human label by a login in
 *   `humans`; the orchestrator, or an agent, removing it is not a hand-back.
 */
export function toSnapshot(
  _config: Config,
  _repo: string,
  _pull: RawPull,
  _reviews: readonly RawPost[],
  _comments: readonly RawPost[],
  _events: readonly RawEvent[],
): PrSnapshot {
  throw new Error("not implemented");
}
