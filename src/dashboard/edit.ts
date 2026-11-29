/**
 * Role edits: what the editor form submits, and how it becomes new
 * `crew.yaml` text.
 *
 * The config is edited as a YAML *document*, not re-serialised from the
 * parsed object, so the comments that explain wayfinder's lanes survive and
 * the PR diff shows only what the manager changed.
 */
import { isNode, isScalar, isSeq, parseDocument } from "yaml";
import type { Config } from "../config.js";
import { isRepoRelativePath } from "./proposal.js";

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
  const r = config.roles[name];
  if (!r) throw new Error(`there is no role ${name}`);
  const e: RoleEdit = { name, kind: r.kind, model: r.model, prompt: r.prompt, promptText };
  if (r.title !== undefined) e.title = r.title;
  if (r.budgetUsd !== undefined) e.budgetUsd = r.budgetUsd;
  if (r.kind === "author") e.lane = { include: [...r.lane.include], exclude: [...r.lane.exclude] };
  const sched = config.schedule[name];
  if (sched !== undefined) e.schedule = sched;
  return e;
}

/** The outcome of {@link parseRoleForm}. */
export type FormResult = { ok: true; edit: RoleEdit } | { ok: false; errors: string[] };

/** One pathspec per line; blank lines and `#` comments dropped. */
function specLines(s: string | null): string[] {
  return (s ?? "")
    .split(/\r?\n|\r/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
}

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
  const errors: string[] = [];
  const get = (k: string) => (form.get(k) ?? "").trim();
  const name = get("name");
  const kind = get("kind");
  const model = get("model");
  const prompt = get("prompt");
  const title = get("title");
  const budget = get("budgetUsd");
  const schedule = get("schedule");

  if (!/^[a-z][a-z0-9-]*$/.test(name)) errors.push("name: required, lowercase kebab-case");
  if (kind !== "author" && kind !== "reviewer") errors.push("kind: must be author or reviewer");
  if (!model) errors.push("model: required");
  if (!isRepoRelativePath(prompt)) errors.push("prompt: required, a path inside the control repo (no leading /, no ..)");
  let budgetUsd: number | undefined;
  if (budget !== "") {
    budgetUsd = Number(budget);
    if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) errors.push("budgetUsd: must be a positive number");
  }
  if (errors.length) return { ok: false, errors };

  const edit: RoleEdit = {
    name,
    kind: kind as RoleEdit["kind"],
    model,
    prompt,
    promptText: (form.get("promptText") ?? "").replace(/\r\n?/g, "\n"),
  };
  if (title) edit.title = title;
  if (budgetUsd !== undefined) edit.budgetUsd = budgetUsd;
  if (edit.kind === "author") {
    edit.lane = { include: specLines(form.get("include")), exclude: specLines(form.get("exclude")) };
    if (schedule) edit.schedule = schedule;
  }
  return { ok: true, edit };
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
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
  const doc = parseDocument(configText);
  if (doc.errors.length) throw new Error(`the config is not valid YAML: ${doc.errors[0]!.message}`);
  const exists = doc.hasIn(["roles", edit.name]);
  if (isNew && exists) throw new Error(`role ${edit.name} already exists`);
  if (!isNew && !exists) throw new Error(`there is no role ${edit.name}`);
  let changed = false;

  if (isNew) {
    const role: Record<string, unknown> = { kind: edit.kind };
    if (edit.title !== undefined) role.title = edit.title;
    role.prompt = edit.prompt;
    role.model = edit.model;
    if (edit.budgetUsd !== undefined) role.budgetUsd = edit.budgetUsd;
    if (edit.kind === "author" && edit.lane) {
      role.lane = edit.lane.exclude.length ? { include: edit.lane.include, exclude: edit.lane.exclude } : { include: edit.lane.include };
    }
    doc.setIn(["roles", edit.name], doc.createNode(role));
    changed = true;
  } else {
    const base = ["roles", edit.name];
    const current = (path: string[]) => {
      const v = doc.getIn(path, false);
      return isNode(v) ? v.toJSON() : v;
    };
    const setIf = (key: string[], value: unknown) => {
      const path = [...base, ...key];
      if (value === undefined) {
        if (doc.hasIn(path)) {
          doc.deleteIn(path);
          changed = true;
        }
        return;
      }
      if (same(current(path), value)) return;
      const old = doc.getIn(path, false);
      if (isSeq(old) && Array.isArray(value)) {
        // Edit the list in place, reusing the node of every entry that stays, so its
        // quoting and comments survive and the sequence keeps its flow or block style.
        const pool = [...old.items];
        old.items = value.map((v) => {
          const i = pool.findIndex((n) => isScalar(n) && n.value === v);
          return i >= 0 ? pool.splice(i, 1)[0]! : doc.createNode(v);
        });
      } else {
        doc.setIn(path, doc.createNode(value));
      }
      changed = true;
    };
    if (current([...base, "kind"]) !== edit.kind) throw new Error(`role ${edit.name}: changing its kind is not supported`);
    setIf(["title"], edit.title);
    setIf(["prompt"], edit.prompt);
    setIf(["model"], edit.model);
    setIf(["budgetUsd"], edit.budgetUsd);
    if (edit.kind === "author" && edit.lane) {
      setIf(["lane", "include"], edit.lane.include);
      setIf(["lane", "exclude"], edit.lane.exclude.length ? edit.lane.exclude : undefined);
    }
  }

  const sched = ["schedule", edit.name];
  if (edit.schedule === undefined) {
    if (doc.hasIn(sched)) {
      doc.deleteIn(sched);
      changed = true;
    }
  } else if (doc.getIn(sched) !== edit.schedule) {
    doc.setIn(sched, edit.schedule);
    changed = true;
  }

  // `lineWidth: 0` and no flow padding make an untouched document print back byte for byte.
  return changed ? doc.toString({ lineWidth: 0, flowCollectionPadding: false }) : configText;
}

const show = (v: unknown) => (v === undefined ? "(none)" : String(v));

/**
 * Field-level changes to one role between two configs, as short lines for a
 * PR body: `model: sonnet → opus`, `lane include: + libs/x/**`,
 * `schedule: (none) → 0 * * * *`, `new author role`.
 */
export function describeRoleChanges(before: Config, after: Config, name: string): string[] {
  const b = before.roles[name];
  const a = after.roles[name];
  if (!a) return b ? ["role removed"] : [];
  if (!b) return [`new ${a.kind} role`];
  const out: string[] = [];
  for (const k of ["title", "model", "budgetUsd", "prompt"] as const) {
    if (b[k] !== a[k]) out.push(`${k}: ${show(b[k])} → ${show(a[k])}`);
  }
  const lb = b.kind === "author" ? b.lane : { include: [], exclude: [] };
  const la = a.kind === "author" ? a.lane : { include: [], exclude: [] };
  for (const part of ["include", "exclude"] as const) {
    for (const s of la[part]) if (!lb[part].includes(s)) out.push(`lane ${part}: + ${s}`);
    for (const s of lb[part]) if (!la[part].includes(s)) out.push(`lane ${part}: - ${s}`);
  }
  if (before.schedule[name] !== after.schedule[name]) {
    out.push(`schedule: ${show(before.schedule[name])} → ${show(after.schedule[name])}`);
  }
  return out;
}
