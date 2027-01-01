/**
 * What one session is asked to do, and what it says it did. Shared by the
 * loop (which decides on tasks), the prompt builder (which words them) and
 * the backends (which run them).
 */
import type { PrRef } from "./plan.js";

/**
 * One session's assignment. `author`/`role` name the author role that runs it
 * (a peer review runs as `role`, on `author`'s PR); reviews and sweeps run as
 * the reviewer.
 */
export type Task =
  /** An author's own run: pick work, or answer a human on its PRs. `open` counts its open PRs that crew opened. */
  | { mode: "work"; role: string; open: number }
  /** An author answers the reviewer's requested changes on its PR. */
  | { mode: "respond"; pr: PrRef; author: string }
  /** An author acts on an approval's non-blocking notes. `final`: the last round, so it may only file or decline them. */
  | { mode: "notes"; pr: PrRef; author: string; final: boolean }
  /** The reviewer reviews a PR's head commit. */
  | {
      mode: "review";
      pr: PrRef;
      /** Null for a PR that is no role's. */
      author: string | null;
      round: number;
      restarts: number;
      head: string;
      gates: string[];
    }
  /** Another author role reviews a PR's head commit, read-only, as input to the reviewer. */
  | { mode: "peer-review"; pr: PrRef; role: string; author: string | null; head: string }
  /** The reviewer's periodic sweep over whatever the loop missed. */
  | { mode: "sweep" }
  /** An author's retro over the last `days` of runs, summarised in `digest`. */
  | { mode: "retro"; role: string; days: number; digest: string };

/**
 * A session's own account of its outcome (its `RESULT:` line). Advisory: the
 * loop decides state from GitHub, and only `blocked` changes what it does.
 */
export type RunResult =
  | { kind: "noop" }
  | { kind: "opened"; pr: number }
  | { kind: "updated"; pr: number }
  | { kind: "reviewed"; pr: number; verdict?: "approve" | "changes" | "reject" }
  | { kind: "blocked"; reason: string };
