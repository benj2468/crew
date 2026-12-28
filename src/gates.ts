/**
 * Gates: which path sets a PR's changed files trip.
 *
 * After a run, the branch's changed files are classified here, and an
 * approved PR that trips a gate goes to a human whoever wrote it. Lanes are
 * not paths: whether a PR leaves its author's lane is the reviewer's call
 * (design 01, "Lanes").
 */
import picomatch from "picomatch";
import { authors, parsePathspec, promptFiles, type Config, type RepoPath } from "./config.js";

/**
 * Those of `files` that say how the agents behave: crew's config and prompts,
 * and what Claude Code reads. crew never merges a change to them by itself,
 * gated or not. A config kept under another name needs a gate of its own.
 */
export function ownRules(config: Config, files: readonly RepoPath[]): string[] {
  const named = new Set([...Object.keys(config.roles).flatMap((r) => promptFiles(config, r).map((f) => f.path)), ...authors(config).map(([, r]) => r.settings), config.env.settings]);
  return files
    .filter((f) => /(^|\/)(\.crew\/|\.claude\/|crew\.yaml$|CLAUDE\.md$)/.test(f.path) || (f.repo === config.repos[0] && named.has(f.path)))
    .map((f) => f.path);
}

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
