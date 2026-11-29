/**
 * `crew status`: every open agent PR with its author role, loop state and
 * round count. Pure: the GitHub reads happen in `github.ts`, which hands this
 * module {@link PrSnapshot}s.
 */
import type { Config } from "./config.js";
import type { Marker, ReviewPost } from "./markers.js";

/** Everything `status` needs to know about one open PR. */
export interface PrSnapshot {
  /** `owner/name`. */
  repo: string;
  number: number;
  title: string;
  headRefName: string;
  labels: readonly string[];
  /** Posts that may carry a review marker, oldest first. */
  reviews: readonly ReviewPost[];
  /** When a human last removed the needs-human label, or null. */
  handbackAt: string | null;
}

/** A PR's position in the review loop. `untracked` means no state label yet. */
export type LoopState = "needs-human" | "approved" | "changes" | "needs-review" | "untracked";

/** One row of `crew status`. */
export interface PrStatus {
  repo: string;
  number: number;
  title: string;
  role: string;
  state: LoopState;
  rounds: number;
  restarts: number;
  /** The latest marker on the PR, across every cycle. */
  lastMarker: Marker | null;
}

/** The author role a branch belongs to, from `branchPrefix`, or null. */
export function roleOfBranch(_config: Config, _branch: string): string | null {
  throw new Error("not implemented");
}

/**
 * The loop state from a PR's labels. When several state labels are present
 * the strongest wins: needs-human, then approved, changes, needs-review.
 */
export function loopState(_config: Config, _labels: readonly string[]): LoopState {
  throw new Error("not implemented");
}

/** Status rows for the agent PRs among `prs`, sorted by repo then number. Non-agent PRs are dropped. */
export function computeStatus(_config: Config, _prs: readonly PrSnapshot[]): PrStatus[] {
  throw new Error("not implemented");
}

/**
 * Render rows as an aligned text table, one PR per line. PRs are shown as
 * `#n` for a one-repo project and `name#n` otherwise. No rows renders as
 * `no open agent PRs`.
 */
export function formatStatus(_config: Config, _rows: readonly PrStatus[]): string {
  throw new Error("not implemented");
}
