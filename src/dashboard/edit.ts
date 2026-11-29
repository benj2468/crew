/**
 * Role edits: what the editor form submits, and how it becomes new
 * `crew.yaml` text.
 *
 * The config is edited as a YAML *document*, not re-serialised from the
 * parsed object, so the comments that explain wayfinder's lanes survive and
 * the PR diff shows only what the manager changed.
 */
import type { Config } from "../config.js";

/** One role as the editor sees it. */
export interface RoleEdit {
  name: string;
  kind: "author" | "reviewer";
  title?: string;
  model: string;
  budgetUsd?: number;
  /** Prompt file path, relative to the control repo's root. */
  prompt: string;
  /** Authors only. */
  lane?: { include: string[]; exclude: string[] };
  /** A cron expression, authors only; absent means "not scheduled". */
  schedule?: string;
  /** The prompt file's full new text. */
  promptText: string;
}

/** The editor's starting point for an existing role. */
export function roleEditFrom(config: Config, name: string, promptText: string): RoleEdit {
  throw new Error("not implemented");
}

/** The outcome of {@link parseRoleForm}. */
export type FormResult = { ok: true; edit: RoleEdit } | { ok: false; errors: string[] };

/**
 * Read the editor form: `name`, `kind`, `title`, `model`, `budgetUsd`,
 * `prompt`, `include`/`exclude` (one pathspec per line; blank lines and lines
 * starting with `#` dropped), `schedule`, `promptText`.
 *
 * Normalises browser line endings (`\r\n` → `\n`) in `promptText`, since a
 * textarea submits CRLF and the PR would otherwise rewrite every line.
 * Rejects a missing name, model or prompt path, an unknown kind, a budget
 * that is not a positive number, and a prompt path that is absolute or
 * climbs out of the repo (`..`).
 */
export function parseRoleForm(form: URLSearchParams): FormResult {
  throw new Error("not implemented");
}

/**
 * Apply `edit` to `configText`, changing only the keys whose values differ.
 * For a new role (`isNew`), appends it to `roles`. Sets or removes
 * `schedule.<name>`.
 *
 * @throws if `isNew` and the role exists, if not `isNew` and it does not, if
 *   the edit changes an existing role's kind, or if `configText` is not YAML.
 */
export function applyRoleEdit(configText: string, edit: RoleEdit, isNew: boolean): string {
  throw new Error("not implemented");
}

/**
 * Field-level changes to one role between two configs, as short lines for a
 * PR body: `model: sonnet → opus`, `lane include: + libs/x/**`,
 * `schedule: (none) → 0 * * * *`, `new author role`.
 */
export function describeRoleChanges(before: Config, after: Config, name: string): string[] {
  throw new Error("not implemented");
}
