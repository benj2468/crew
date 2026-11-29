/**
 * Lane ownership: which author role owns which path, and which gates a path
 * trips.
 *
 * This is the logic behind guardrail layer 2 (design 01): after a run, the
 * branch's changed files are classified here, and the PR is labelled from that
 * answer rather than from what the agent says it did.
 */
import picomatch from "picomatch";
import { authors, parsePathspec, type Config, type RepoPath } from "./config.js";

/** A path claimed by more than one lane, outside `shared`. */
export interface Overlap {
  path: RepoPath;
  /** The author roles whose lanes all include it, in declaration order. */
  roles: string[];
}

/** A compiled pathspec. */
type Matcher = (p: RepoPath) => boolean;

/**
 * Compile a pathspec. `dot: true` because a lane that owns `server/**` owns
 * `server/.env.example` too; a dotfile is not a reason to fall out of a lane.
 */
export function compilePathspec(spec: string, repos: readonly string[]): Matcher {
  const { repo, glob } = parsePathspec(spec, repos);
  const match = picomatch(glob, { dot: true });
  return (p) => p.repo === repo && match(p.path);
}

const any = (ms: readonly Matcher[], p: RepoPath) => ms.some((m) => m(p));

/** Compiled lane, shared and gate matchers for one config. */
export class Lanes {
  readonly #lanes: { role: string; include: Matcher[]; exclude: Matcher[] }[];
  readonly #shared: Matcher[];
  readonly #gates: { name: string; paths: Matcher[] }[];

  constructor(config: Config) {
    const c = (s: string) => compilePathspec(s, config.repos);
    this.#lanes = authors(config).map(([role, r]) => ({
      role,
      include: r.lane.include.map(c),
      exclude: r.lane.exclude.map(c),
    }));
    this.#shared = config.shared.map(c);
    this.#gates = config.gates.map((g) => ({ name: g.name, paths: g.paths.map(c) }));
  }

  /** Author roles whose lane includes `p` (and does not exclude it). */
  ownersOf(p: RepoPath): string[] {
    return this.#lanes.filter((l) => any(l.include, p) && !any(l.exclude, p)).map((l) => l.role);
  }

  /** Whether `p` is in `role`'s lane. */
  inLane(role: string, p: RepoPath): boolean {
    return this.ownersOf(p).includes(role);
  }

  /** The files among `files` that are outside `role`'s lane, in input order. */
  outOfLane(role: string, files: readonly RepoPath[]): RepoPath[] {
    return files.filter((f) => !this.inLane(role, f));
  }

  /** Names of the gates `p` trips, in declaration order. */
  gatesFor(p: RepoPath): string[] {
    return this.#gates.filter((g) => any(g.paths, p)).map((g) => g.name);
  }

  /** Whether `p` matches a `shared` pathspec. */
  isShared(p: RepoPath): boolean {
    return any(this.#shared, p);
  }

  /** Every path in `files` that two or more lanes claim and `shared` does not cover. */
  overlaps(files: readonly RepoPath[]): Overlap[] {
    const out: Overlap[] = [];
    for (const path of files) {
      const roles = this.ownersOf(path);
      if (roles.length > 1 && !this.isShared(path)) out.push({ path, roles });
    }
    return out;
  }
}
