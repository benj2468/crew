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
import { isRepoRelativePath } from "./proposal.js";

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

function git(dir: string, args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "ignore"] });
}

function tryGit(dir: string, args: string[]): string | null {
  try {
    return git(dir, args);
  } catch {
    return null;
  }
}

/** Reads one repo checkout at one ref. */
export class GitRef {
  readonly dir: string;
  readonly ref: string;

  /**
   * @param dir a checkout; @param ref any ref `git rev-parse` accepts.
   * @throws if `ref` looks like an option.
   */
  constructor(dir: string, ref: string) {
    if (ref.startsWith("-") || ref.includes(":")) throw new Error(`not a ref: ${ref}`);
    this.dir = dir;
    this.ref = ref;
  }

  /** The default branch's remote-tracking ref: `origin/HEAD`'s target, else `origin/main`, else `HEAD`. */
  static defaultRef(dir: string): string {
    const head = tryGit(dir, ["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"])?.trim();
    if (head) return head;
    if (tryGit(dir, ["rev-parse", "--verify", "-q", "refs/remotes/origin/main"]) !== null) return "origin/main";
    return "HEAD";
  }

  /** The ref's commit, date and subject. */
  info(): RefInfo {
    const [sha, date, subject] = git(this.dir, ["log", "-1", "--format=%H%x00%cI%x00%s", this.ref, "--"]).trimEnd().split("\0") as [
      string,
      string,
      string,
    ];
    const full = tryGit(this.dir, ["rev-parse", "--symbolic-full-name", this.ref])?.trim() ?? "";
    let branch = this.ref;
    let m: RegExpExecArray | null;
    if ((m = /^refs\/remotes\/[^/]+\/(.+)$/.exec(full))) branch = m[1]!;
    else if ((m = /^refs\/heads\/(.+)$/.exec(full))) branch = m[1]!;
    return { ref: this.ref, branch, sha, date, subject };
  }

  /** Every file in the ref's tree, as `repo` paths. */
  files(repo: string): RepoPath[] {
    return git(this.dir, ["ls-tree", "-r", "-z", "--name-only", this.ref])
      .split("\0")
      .filter(Boolean)
      .map((path) => ({ repo, path }));
  }

  /** A file's text at the ref, or null if the tree has no such file. */
  readFile(path: string): string | null {
    if (!isRepoRelativePath(path) || path.includes(":")) return null;
    return tryGit(this.dir, ["cat-file", "blob", `${this.ref}:${path}`]);
  }
}
