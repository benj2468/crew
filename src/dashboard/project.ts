/**
 * Reading the control repo at its default branch.
 *
 * Design 01 reads config and prompts from the default branch, never a working
 * tree, so an agent's uncommitted edit, or a checkout on some feature branch,
 * cannot change the rules. The dashboard reads the same way: `git show` and
 * `git ls-tree` against a ref, never the files on disk. It does not fetch, so
 * the ref is as fresh as the checkout's last fetch; {@link RefInfo} says how
 * fresh that is.
 */
import { execFileSync } from "node:child_process";
import type { RepoPath } from "../config.js";

/** The ref the dashboard reads, and its commit. */
export interface RefInfo {
  /** e.g. `origin/main`. */
  ref: string;
  /** The branch name a PR targets, e.g. `main`. */
  branch: string;
  sha: string;
  /** Committer date, ISO-8601. */
  date: string;
  subject: string;
}

/** Reads one repo checkout at one ref. */
export class GitRef {
  readonly dir: string;
  readonly ref: string;

  /** @param dir a checkout; @param ref any ref `git rev-parse` accepts. */
  constructor(dir: string, ref: string) {
    this.dir = dir;
    this.ref = ref;
  }

  /** The default branch's remote-tracking ref: `origin/HEAD`'s target, else `origin/main`, else `HEAD`. */
  static defaultRef(dir: string): string {
    void execFileSync;
    throw new Error("not implemented");
  }

  /** The ref's commit, date and subject. */
  info(): RefInfo {
    throw new Error("not implemented");
  }

  /** Every file in the ref's tree, as `repo` paths. */
  files(repo: string): RepoPath[] {
    throw new Error("not implemented");
  }

  /** A file's text at the ref, or null if the tree has no such file. */
  readFile(path: string): string | null {
    throw new Error("not implemented");
  }
}
