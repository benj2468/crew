/**
 * `crew check`: validate a parsed config against the project's actual files.
 */
import { parsePathspec, type Config, type RepoPath } from "./config.js";
import { compilePathspec } from "./gates.js";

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

/** `path` for a one-repo project, `name:path` otherwise. */
export function showPath(config: Config, p: RepoPath): string {
  return config.repos.length === 1 ? p.path : `${p.repo.split("/")[1]}:${p.path}`;
}

/**
 * Check a config against the project.
 *
 * - error: a role's prompt or settings file does not exist;
 * - error: a `prompts.preamble` or `prompts.authorPreamble` file does not exist;
 * - warning: a gate pathspec matches no file (usually a typo), unless its
 *   repo is unchecked.
 */
export function checkProject(config: Config, view: ProjectView): Problem[] {
  const problems: Problem[] = [];

  for (const [name, role] of Object.entries(config.roles)) {
    if (!view.fileExists(role.prompt)) {
      problems.push({ level: "error", message: `role ${name}: prompt ${role.prompt} does not exist` });
    }
    if (role.kind === "author" && role.settings !== undefined && !view.fileExists(role.settings)) {
      problems.push({ level: "error", message: `role ${name}: settings ${role.settings} does not exist` });
    }
  }

  for (const part of ["preamble", "authorPreamble"] as const) {
    const path = config.prompts[part];
    if (path !== undefined && !view.fileExists(path)) {
      problems.push({ level: "error", message: `prompts.${part}: ${path} does not exist` });
    }
  }

  const unmatched = (where: string, spec: string) => {
    if (view.unchecked.includes(parsePathspec(spec, config.repos).repo)) return;
    const m = compilePathspec(spec, config.repos);
    if (!view.files.some(m)) problems.push({ level: "warning", message: `${where} "${spec}" matches no file` });
  };
  for (const g of config.gates) for (const s of g.paths) unmatched(`gate ${g.name}: path`, s);

  return problems;
}
