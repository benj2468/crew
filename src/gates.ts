/**
 * Gates: which path sets a PR's changed files trip.
 *
 * After a run, the branch's changed files are classified here, and an
 * approved PR that trips a gate goes to a human whoever wrote it. Lanes are
 * not paths: whether a PR leaves its author's lane is the reviewer's call
 * (design 01, "Lanes").
 */
import picomatch from "picomatch";
import { parsePathspec, type Config, type RepoPath } from "./config.js";

/** A compiled pathspec. */
type Matcher = (p: RepoPath) => boolean;

/**
 * Compile a pathspec. `dot: true` because a gate on `server/**` covers
 * `server/.env.example` too; a dotfile is not a way around a gate.
 */
export function compilePathspec(spec: string, repos: readonly string[]): Matcher {
  const { repo, glob } = parsePathspec(spec, repos);
  const match = picomatch(glob, { dot: true });
  return (p) => p.repo === repo && match(p.path);
}

/** Compiled gate matchers for one config. */
export class Gates {
  readonly #gates: { name: string; paths: Matcher[] }[];

  constructor(config: Config) {
    this.#gates = config.gates.map((g) => ({ name: g.name, paths: g.paths.map((s) => compilePathspec(s, config.repos)) }));
  }

  /** Names of the gates `p` trips, in declaration order. */
  gatesFor(p: RepoPath): string[] {
    return this.#gates.filter((g) => g.paths.some((m) => m(p))).map((g) => g.name);
  }

  /** Names of the gates any of `files` trips, in declaration order. */
  tripped(files: readonly RepoPath[]): string[] {
    return this.#gates.filter((g) => files.some((f) => g.paths.some((m) => m(f)))).map((g) => g.name);
  }
}
