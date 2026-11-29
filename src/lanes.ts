/**
 * Lane ownership: which author role owns which path, and which gates a path
 * trips.
 *
 * This is the logic behind guardrail layer 2 (design 01): after a run, the
 * branch's changed files are classified here, and the PR is labelled from that
 * answer rather than from what the agent says it did.
 */
import type { Config, RepoPath } from "./config.js";

/** A path claimed by more than one lane, outside `shared`. */
export interface Overlap {
  path: RepoPath;
  /** The author roles whose lanes all include it, in declaration order. */
  roles: string[];
}

/** Compiled lane, shared and gate matchers for one config. */
export class Lanes {
  constructor(_config: Config) {
    throw new Error("not implemented");
  }

  /** Author roles whose lane includes `p` (and does not exclude it). */
  ownersOf(_p: RepoPath): string[] {
    throw new Error("not implemented");
  }

  /** Whether `p` is in `role`'s lane. */
  inLane(_role: string, _p: RepoPath): boolean {
    throw new Error("not implemented");
  }

  /** The files among `files` that are outside `role`'s lane, in input order. */
  outOfLane(_role: string, _files: readonly RepoPath[]): RepoPath[] {
    throw new Error("not implemented");
  }

  /** Names of the gates `p` trips, in declaration order. */
  gatesFor(_p: RepoPath): string[] {
    throw new Error("not implemented");
  }

  /** Whether `p` matches a `shared` pathspec. */
  isShared(_p: RepoPath): boolean {
    throw new Error("not implemented");
  }

  /** Every path in `files` that two or more lanes claim and `shared` does not cover. */
  overlaps(_files: readonly RepoPath[]): Overlap[] {
    throw new Error("not implemented");
  }
}
