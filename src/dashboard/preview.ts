/**
 * The editor's preview: what an edit would do, before anything is proposed.
 *
 * It runs the same `parseConfig` and `checkProject` the CLI does, on the
 * config the edit would produce, and reports the check as a delta against the
 * current config so the manager sees what *this* change breaks or fixes.
 */
import { checkProject, showPath, type Problem, type ProjectView } from "../check.js";
import { parseConfig, type Config, type RepoPath } from "../config.js";
import { applyRoleEdit, describeRoleChanges, type RoleEdit } from "./edit.js";
import { previewLane, type LanePreview } from "./lanesview.js";
import { prBody, prTitle, proposalBranch, type BodyInput, type FileChange, type Proposal } from "./proposal.js";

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
  let text: string;
  try {
    text = applyRoleEdit(snap.configText, edit, isNew);
  } catch (e) {
    return { ok: false, errors: [(e as Error).message] };
  }
  const parsed = parseConfig(text);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  const newConfig = parsed.config;

  const currentPrompt = snap.readFile(edit.prompt);
  const promptChanged = currentPrompt !== edit.promptText;
  const configChanged = text !== snap.configText;
  if (!configChanged && !promptChanged) {
    return { ok: false, errors: ["nothing changed: the role and its prompt are as they are on the default branch"] };
  }

  const view = (exists: (p: string) => boolean): ProjectView => ({ files: snap.files, unchecked: snap.unchecked, fileExists: exists });
  const exists = (p: string) => snap.readFile(p) !== null;
  const before = checkProject(snap.config, view(exists));
  const after = checkProject(newConfig, view((p) => p === edit.prompt || exists(p)));
  const key = (x: Problem) => `${x.level}\0${x.message}`;
  const beforeKeys = new Set(before.map(key));
  const afterKeys = new Set(after.map(key));
  const introduced = after.filter((x) => !beforeKeys.has(key(x)));
  const resolved = before.filter((x) => !afterKeys.has(key(x)));
  const blocking = introduced.some((x) => x.level === "error");

  const lane = edit.kind === "author" ? previewLane(snap.config, newConfig, edit.name, snap.files) : undefined;
  const changes = describeRoleChanges(snap.config, newConfig, edit.name);
  if (!isNew && promptChanged) changes.push(`prompt ${edit.prompt} ${currentPrompt === null ? "created" : "edited"}`);

  const files: FileChange[] = [];
  const warnings: string[] = [];
  if (configChanged) {
    files.push({
      path: snap.configPath ?? DEFAULT_CONFIG_PATH,
      kind: snap.configPath === null ? "create" : "update",
      before: snap.configText,
      after: text,
    });
    if (snap.configPath === null) {
      warnings.push(
        `the config was read from a file outside the control repo (dev mode), so this PR would create ${DEFAULT_CONFIG_PATH} there; the diff shown is against the file that was read`,
      );
    }
  }
  if (promptChanged) {
    files.push({ path: edit.prompt, kind: currentPrompt === null ? "create" : "update", before: currentPrompt ?? "", after: edit.promptText });
  }
  if (blocking) warnings.push("this change introduces crew check errors; fix them before proposing");

  const title = prTitle(edit.name, isNew);
  const bodyInput: BodyInput = {
    role: edit.name,
    isNew,
    changes,
    introduced: introduced.map((x) => `${x.level}: ${x.message}`),
    resolved: resolved.map((x) => `${x.level}: ${x.message}`),
    files: files.map((f) => f.path),
    warnings,
  };
  if (lane) {
    const shown = (ps: readonly RepoPath[]) => ps.map((p) => showPath(newConfig, p));
    bodyInput.lane = { gained: shown(lane.gained), lost: shown(lane.lost), after: lane.after };
  }
  const proposal: Proposal = {
    repo: snap.repo,
    base: snap.base,
    branch: proposalBranch(edit.name, now),
    title,
    body: prBody(bodyInput),
    commitMessage: title,
    files,
    warnings,
    createdAt: now.toISOString(),
  };

  const out: EditPreview = { ok: true, newConfigText: text, newConfig, changes, introduced, resolved, proposal, blocking };
  if (lane) out.lane = lane;
  return out;
}
