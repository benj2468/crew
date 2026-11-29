/**
 * `crew check`: validate a parsed config against the project's actual files.
 *
 * Lane overlap is decided on real paths, not by intersecting globs: two globs
 * that *could* both match a path are fine until a file exists that they both
 * do, and that is what matters for attributing a PR.
 */
import type { Config, RepoPath } from "./config.js";

/** One finding. Errors make `crew check` exit non-zero; warnings do not. */
export interface Problem {
  level: "error" | "warning";
  message: string;
}

/** What `checkProject` may look at in the project. */
export interface ProjectView {
  /** Every tracked file in each repo that is checked out locally. */
  files: readonly RepoPath[];
  /** Repos (`owner/name`) with no local checkout: their globs go unchecked. */
  unchecked: readonly string[];
  /** Whether a path relative to the control repo's root exists. */
  fileExists(path: string): boolean;
}

/**
 * Check a config against the project.
 *
 * - error: a role's prompt file does not exist;
 * - error: a path is claimed by two lanes and not listed in `shared`;
 * - warning: a lane include, an exclude, a `shared` entry or a gate pathspec
 *   matches no file (usually a typo), unless its repo is unchecked.
 */
export function checkProject(_config: Config, _view: ProjectView): Problem[] {
  throw new Error("not implemented");
}
