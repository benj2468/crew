/**
 * The editor's preview: what an edit would do, before anything is proposed.
 *
 * It runs the same `parseConfig` and `checkProject` the CLI does, on the
 * config the edit would produce, and reports the check as a delta against the
 * current config so the manager sees what *this* change breaks or fixes.
 */
import type { Problem } from "../check.js";
import type { Config, RepoPath } from "../config.js";
import type { RoleEdit } from "./edit.js";
import type { LanePreview } from "./lanesview.js";
import type { Proposal } from "./proposal.js";

/** The control repo as of its default branch: what an edit is judged against. */
export interface ProjectSnapshot {
  /** The control repo, `owner/name` (`config.repos[0]`). */
  repo: string;
  /** The default branch's name, e.g. `main`. */
  base: string;
  /** The current config's text and parse. */
  configText: string;
  config: Config;
  /**
   * The config's path in the control repo. `null` in dev mode, when the
   * config was read from a file outside it (`--config`): a proposal then
   * creates `.crew/crew.yaml`.
   */
  configPath: string | null;
  /** Tracked files of every checked-out project repo, at the ref. */
  files: readonly RepoPath[];
  /** Repos with no local checkout. */
  unchecked: readonly string[];
  /** A control-repo file's text at the ref, or null if absent. */
  readFile(path: string): string | null;
}

/** Where a dev-mode proposal puts the config. */
export const DEFAULT_CONFIG_PATH = ".crew/crew.yaml";

/** The outcome of {@link previewEdit}. */
export type EditPreview =
  | { ok: false; errors: string[] }
  | {
      ok: true;
      newConfigText: string;
      newConfig: Config;
      changes: string[];
      /** `crew check` problems the edit adds and removes. */
      introduced: Problem[];
      resolved: Problem[];
      /** For author roles. */
      lane?: LanePreview;
      proposal: Proposal;
      /** True when the edit introduces a check error: the UI refuses to propose it. */
      blocking: boolean;
    };

/**
 * Preview `edit` against `snap`. Fails (with every reason) when the form's
 * edit cannot be applied, the new config does not parse, or nothing changed.
 * The edited prompt file counts as existing for the check, since the PR adds
 * it.
 */
export function previewEdit(snap: ProjectSnapshot, edit: RoleEdit, isNew: boolean, now: Date): EditPreview {
  throw new Error("not implemented");
}
