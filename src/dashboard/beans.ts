/**
 * The project's backlog as beans (https://github.com/hmans/beans): one
 * Markdown file per item under `.beans/`, its title, status, priority, tags
 * and links in YAML front matter, its description below.
 *
 * The board reads beans at the same ref as everything else and never writes
 * one in place. The manager stages moves, edits and new beans in the browser;
 * {@link planBeanChanges} checks them and turns them into whole files, and
 * {@link beansProposal} into one pull request a human merges.
 *
 * An edit changes the front matter by lines of text, not by a YAML
 * round-trip: only the keys whose values change are rewritten (plus
 * `updated_at`), so the diff is exactly the edit and everything else in the
 * file (quoting, key order, unknown keys, the body) stays byte for byte.
 */
import { parse, stringify } from "yaml";
import { z } from "zod";
import type { Config } from "../config.js";
import { isRepoRelativePath, type FileChange, type Proposal } from "./proposal.js";

/** The statuses beans knows, in the board's column order. */
export const BEAN_STATUSES = ["draft", "todo", "in-progress", "completed", "scrapped"] as const;
/** The priorities beans knows, most urgent first. */
export const BEAN_PRIORITIES = ["critical", "high", "normal", "low", "deferred"] as const;
/** The types beans knows. */
export const BEAN_TYPES = ["milestone", "epic", "feature", "bug", "task"] as const;

/** One bean, as its file says. */
export interface Bean {
  id: string;
  /** The file, relative to the repo's root. */
  path: string;
  title: string;
  status: string;
  type: string;
  /** `normal` when the front matter has none, as beans itself reads it. */
  priority: string;
  tags: string[];
  blockedBy: string[];
  /** The Markdown below the front matter. */
  body: string;
  createdAt?: string;
  updatedAt?: string;
}

/** Where beans live and how new ones are named, from `.beans.yml`. */
export interface BeansSettings {
  dir: string;
  /** e.g. `wf-`. */
  prefix: string;
  /** Characters in a new bean's random id. */
  idLength: number;
}

const FRONT = /^---\n([\s\S]*?\n)---(?:\n|$)/;

/** `.beans.yml`'s settings; anything missing or unsafe falls back to beans' defaults. */
export function beansSettings(configText: string | null): BeansSettings {
  const out: BeansSettings = { dir: ".beans", prefix: "", idLength: 4 };
  let beans: Record<string, unknown> | undefined;
  try {
    beans = (parse(configText ?? "") as { beans?: Record<string, unknown> } | null)?.beans;
  } catch {
    return out;
  }
  if (!beans || typeof beans !== "object") return out;
  if (typeof beans.path === "string") {
    const clean = beans.path.replace(/\/+$/, "");
    if (isRepoRelativePath(clean)) out.dir = clean;
  }
  if (typeof beans.prefix === "string" && /^[a-z0-9-]{0,16}$/.test(beans.prefix)) out.prefix = beans.prefix;
  if (typeof beans.id_length === "number" && Number.isInteger(beans.id_length) && beans.id_length >= 3 && beans.id_length <= 12) {
    out.idLength = beans.id_length;
  }
  return out;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** The body: what follows the closing fence, less the one blank line beans puts after it. */
function bodyOf(text: string, frontLength: number): string {
  const rest = text.slice(frontLength);
  return rest.startsWith("\n") ? rest.slice(1) : rest;
}

/** A bean from its file, or null if the file has no front matter with a title. */
export function parseBean(path: string, text: string): Bean | null {
  const m = FRONT.exec(text);
  if (!m) return null;
  let doc: Record<string, unknown>;
  try {
    const v: unknown = parse(m[1]!);
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    doc = v as Record<string, unknown>;
  } catch {
    return null;
  }
  const title = str(doc.title);
  if (!title) return null;
  const comment = /^# (\S+)\n/.exec(m[1]!);
  const file = path.split("/").pop()!;
  const bean: Bean = {
    id: comment?.[1] ?? file.replace(/\.md$/, "").split("--")[0]!,
    path,
    title,
    status: str(doc.status) ?? "todo",
    type: str(doc.type) ?? "task",
    priority: str(doc.priority) ?? "normal",
    tags: strings(doc.tags),
    blockedBy: strings(doc.blocked_by),
    body: bodyOf(text, m[0].length),
  };
  const created = str(doc.created_at);
  const updated = str(doc.updated_at);
  if (created) bean.createdAt = created;
  if (updated) bean.updatedAt = updated;
  return bean;
}

/** The beans directly in `dir` (not its `archive/`), of the repo's `files`. */
export function listBeans(files: readonly string[], readFile: (path: string) => string | null, dir: string): Bean[] {
  const out: Bean[] = [];
  for (const path of files) {
    if (!path.startsWith(`${dir}/`) || !path.endsWith(".md") || path.slice(dir.length + 1).includes("/")) continue;
    const text = readFile(path);
    const bean = text === null ? null : parseBean(path, text);
    if (bean) out.push(bean);
  }
  return out;
}

/**
 * The roles that own `bean`: the role an `agent::<role>` tag names, and each
 * author whose `beanTags` shares a tag with it. Config order; none if no role
 * claims it.
 */
export function beanOwners(config: Config, bean: Pick<Bean, "tags">): string[] {
  const tags = new Set(bean.tags);
  return Object.entries(config.roles)
    .filter(([name, role]) => tags.has(`agent::${name}`) || (role.kind === "author" && (role.beanTags ?? []).some((t) => tags.has(t))))
    .map(([name]) => name);
}

// ---------------------------------------------------------------- editing

/** One staged change, as the board sends it: an edit of the bean `id`, or a new bean when `id` is absent. */
export const BeanEditSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/, "not a bean id").optional(),
    title: z
      .string()
      .trim()
      .min(1, "a bean needs a title")
      .max(200, "titles are at most 200 characters")
      .refine((t) => !/[\r\n]/.test(t), "a title is one line")
      .optional(),
    status: z.enum(BEAN_STATUSES).optional(),
    type: z.enum(BEAN_TYPES).optional(),
    priority: z.enum(BEAN_PRIORITIES).optional(),
    tags: z.array(z.string().regex(/^[A-Za-z0-9_.:+-]{1,64}$/, "tags are letters, digits and _ . : + -")).max(30).optional(),
    blockedBy: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/, "not a bean id")).max(30).optional(),
    body: z.string().max(100_000, "a body is at most 100 kB").optional(),
  })
  .strict();
export type BeanEdit = z.infer<typeof BeanEditSchema>;

/** The order front matter keys go in when one is added. */
const KEY_ORDER = ["title", "status", "type", "priority", "tags", "parent", "blocking", "blocked_by", "created_at", "updated_at"];

/** `value` as a one-line YAML scalar, quoted only when it must be, in single quotes as beans writes them. */
function scalar(value: string): string {
  return stringify(value, { singleQuote: true, lineWidth: 0 }).trimEnd();
}

/** The lines of `key: value` as beans writes it; no lines for an empty list. */
function render(key: string, value: string | readonly string[]): string[] {
  if (typeof value === "string") return [`${key}: ${scalar(value)}`];
  if (!value.length) return [];
  return [`${key}:`, ...value.map((v) => `    - ${scalar(v)}`)];
}

/** The block of `key` in the front matter: its line and the indented lines under it, as `[start, end)`. */
function blockOf(front: readonly string[], key: string): [number, number] | null {
  const start = front.findIndex((l) => l.startsWith(`${key}:`));
  if (start < 0) return null;
  let end = start + 1;
  while (end < front.length && /^[ \t]/.test(front[end]!)) end++;
  return [start, end];
}

/**
 * A list's lines, reusing each item's original line when the item was there
 * before, so an added tag does not requote the ones beside it.
 */
function renderList(front: readonly string[], key: string, values: readonly string[]): string[] {
  const block = blockOf(front, key);
  const old = new Map<string, string>();
  for (const line of block ? front.slice(block[0] + 1, block[1]) : []) {
    const m = /^\s+-\s+(.*)$/.exec(line);
    if (!m) continue;
    try {
      const v: unknown = parse(m[1]!);
      if (typeof v === "string") old.set(v, line);
    } catch {
      // An item YAML cannot read is rewritten.
    }
  }
  const lines = render(key, values);
  return lines.map((l, i) => (i === 0 ? l : (old.get(values[i - 1]!) ?? l)));
}

/** Front matter lines with `key`'s block replaced by `lines`. */
function setKey(front: string[], key: string, lines: string[]): string[] {
  const block = blockOf(front, key);
  if (block) return [...front.slice(0, block[0]), ...lines, ...front.slice(block[1])];
  if (!lines.length) return front;
  // Before the first existing key that comes after this one, else at the end.
  const later = KEY_ORDER.slice(KEY_ORDER.indexOf(key) + 1);
  const at = front.findIndex((l) => later.some((k) => l.startsWith(`${k}:`)));
  return at >= 0 ? [...front.slice(0, at), ...lines, ...front.slice(at)] : [...front, ...lines];
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const stamp = (now: Date) => now.toISOString().slice(0, 19) + "Z";

/**
 * `text` with `edit` applied. Only the keys whose values change are
 * rewritten, then `updated_at` is set to `now`; the body is replaced only if
 * it changed.
 */
export function editBeanText(text: string, edit: BeanEdit, now: Date): { ok: true; text: string; changes: string[] } | { ok: false; error: string } {
  const m = FRONT.exec(text);
  const bean = m ? parseBean("x.md", text) : null;
  if (!m || !bean) return { ok: false, error: "no front matter with a title" };
  let front = m[1]!.slice(0, -1).split("\n");
  const changes: string[] = [];
  const scalarField = (field: "title" | "status" | "type" | "priority", key: string) => {
    const v = edit[field];
    if (v === undefined || v === bean[field]) return;
    front = setKey(front, key, render(key, v));
    changes.push(field === "title" ? "title edited" : `${field}: ${bean[field]} → ${v}`);
  };
  scalarField("title", "title");
  scalarField("status", "status");
  scalarField("type", "type");
  scalarField("priority", "priority");
  if (edit.tags && !sameList(edit.tags, bean.tags)) {
    front = setKey(front, "tags", renderList(front, "tags", edit.tags));
    const added = edit.tags.filter((t) => !bean.tags.includes(t));
    const removed = bean.tags.filter((t) => !edit.tags!.includes(t));
    changes.push(`tags: ${[...added.map((t) => `+${t}`), ...removed.map((t) => `-${t}`)].join(" ") || "reordered"}`);
  }
  if (edit.blockedBy && !sameList(edit.blockedBy, bean.blockedBy)) {
    front = setKey(front, "blocked_by", renderList(front, "blocked_by", edit.blockedBy));
    changes.push(`blocked by: ${edit.blockedBy.join(", ") || "nothing"}`);
  }
  let body = bean.body;
  if (edit.body !== undefined && normalizeBody(edit.body) !== normalizeBody(bean.body)) {
    body = normalizeBody(edit.body);
    changes.push("description edited");
  }
  if (!changes.length) return { ok: false, error: "nothing changed" };
  front = setKey(front, "updated_at", render("updated_at", stamp(now)));
  const rest = body === bean.body ? text.slice(m[0].length) : `\n${body}`;
  return { ok: true, text: `---\n${front.join("\n")}\n---\n${rest}`, changes };
}

/** A body with Windows line ends made plain and exactly one final newline (none when empty). */
function normalizeBody(body: string): string {
  const b = body.replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  return b ? `${b}\n` : "";
}

/** A new bean's file name, as beans makes it: `<id>--<title, lowercased, punctuation dropped, at most 50 characters>.md`. */
export function beanFileName(id: string, title: string): string {
  let slug = title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/[\s-]+/g, "-");
  if (slug.length > 50) slug = slug.slice(0, 50).replace(/-[^-]*$/, "") || slug.slice(0, 50);
  return `${id}--${slug || "bean"}.md`;
}

/** A new bean's whole file. */
export function newBeanText(id: string, edit: BeanEdit, now: Date): string {
  const front = [
    `# ${id}`,
    ...render("title", edit.title!),
    ...render("status", edit.status ?? "todo"),
    ...render("type", edit.type ?? "task"),
    ...render("priority", edit.priority ?? "normal"),
    ...render("tags", edit.tags ?? []),
    ...render("blocked_by", edit.blockedBy ?? []),
    ...render("created_at", stamp(now)),
    ...render("updated_at", stamp(now)),
  ];
  const body = normalizeBody(edit.body ?? "");
  return `---\n${front.join("\n")}\n---\n${body ? `\n${body}` : ""}`;
}

/** What {@link planBeanChanges} needs. */
export interface PlanInput {
  settings: BeansSettings;
  /** The beans at the ref. */
  beans: readonly Bean[];
  readFile: (path: string) => string | null;
  /** The board's staged changes, unchecked. */
  edits: unknown;
  now: Date;
  /** A random character of `[0-9a-z]`, for new beans' ids. */
  randomChar: () => string;
}

/** One bean's part of a plan. */
export interface PlannedBean {
  id: string;
  title: string;
  isNew: boolean;
  changes: string[];
  file: FileChange;
}

/**
 * Check the staged changes and turn them into files: each edit against its
 * bean's file at the ref, each new bean into a new file with a fresh id.
 * Refuses (listing every problem, changing nothing) an unknown bean, the same
 * bean twice, a new bean without a title, a link to a bean that does not
 * exist, and an edit that changes nothing.
 */
export function planBeanChanges(i: PlanInput): { ok: true; beans: PlannedBean[] } | { ok: false; errors: string[] } {
  const parsed = z.array(BeanEditSchema).min(1, "no changes").max(100, "at most 100 changes at once").safeParse(i.edits);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((x) => (x.path.length ? `${x.path.join(".")}: ${x.message}` : x.message)) };
  const byId = new Map(i.beans.map((b) => [b.id, b]));
  const errors: string[] = [];
  const out: PlannedBean[] = [];
  const seen = new Set<string>();
  const taken = new Set(byId.keys());
  for (const [n, edit] of parsed.data.entries()) {
    const where = edit.id ?? `new bean ${n + 1}`;
    for (const link of edit.blockedBy ?? []) if (!byId.has(link)) errors.push(`${where}: blocked by ${link}, which does not exist`);
    if (edit.id !== undefined) {
      const bean = byId.get(edit.id);
      if (!bean) {
        errors.push(`${edit.id}: no such bean at the ref`);
        continue;
      }
      if (seen.has(edit.id)) {
        errors.push(`${edit.id}: changed twice`);
        continue;
      }
      seen.add(edit.id);
      if (edit.blockedBy?.includes(edit.id)) errors.push(`${edit.id}: cannot block itself`);
      const before = i.readFile(bean.path);
      if (before === null) {
        errors.push(`${edit.id}: ${bean.path} cannot be read`);
        continue;
      }
      const r = editBeanText(before, edit, i.now);
      if (!r.ok) {
        errors.push(`${edit.id}: ${r.error}`);
        continue;
      }
      out.push({ id: edit.id, title: edit.title ?? bean.title, isNew: false, changes: r.changes, file: { path: bean.path, kind: "update", before, after: r.text } });
    } else {
      if (edit.title === undefined) {
        errors.push(`${where}: a new bean needs a title`);
        continue;
      }
      let id = "";
      for (let tries = 0; tries < 100 && (!id || taken.has(id)); tries++) {
        id = i.settings.prefix + Array.from({ length: i.settings.idLength }, i.randomChar).join("");
      }
      if (taken.has(id)) {
        errors.push(`${where}: no free id found`);
        continue;
      }
      taken.add(id);
      const path = `${i.settings.dir}/${beanFileName(id, edit.title)}`;
      const text = newBeanText(id, edit, i.now);
      const bean = parseBean(path, text)!;
      out.push({
        id,
        title: edit.title,
        isNew: true,
        changes: [`new ${bean.type}, ${bean.status}, ${bean.priority} priority`],
        file: { path, kind: "create", before: "", after: text },
      });
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, beans: out };
}

// ---------------------------------------------------------------- the PR

/** The branch for a backlog PR: `crew-beans/<what>-<YYYYMMDD-HHMMSS>` (UTC), outside every role's prefix. */
export function beanBranch(what: string, now: Date): string {
  const time = now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  return `crew-beans/${what}-${time}`;
}

const statusWords = (s: string) => (s === "todo" ? "to do" : s.replaceAll("-", " "));

/** A PR title for one bean's change. */
function oneTitle(b: PlannedBean, before: Bean | undefined): string {
  if (b.isNew) return `chore(beans): add ${b.id}`;
  const after = parseBean(b.file.path, b.file.after)!;
  const moves: string[] = [];
  if (before && after.priority !== before.priority) moves.push(`${after.priority} priority`);
  if (before && after.status !== before.status) moves.push(statusWords(after.status));
  const onlyMoves = b.changes.every((c) => c.startsWith("priority:") || c.startsWith("status:"));
  return onlyMoves && moves.length ? `chore(beans): move ${b.id} to ${moves.join(", ")}` : `chore(beans): update ${b.id}`;
}

/** Inputs for {@link beansProposal}. */
export interface BeansProposalInput {
  repo: string;
  base: string;
  /** The beans at the ref, to say what each moved from. */
  beans: readonly Bean[];
  planned: readonly PlannedBean[];
  now: Date;
}

/** One PR carrying every planned bean: a title that says what moved, a body listing each bean's changes. */
export function beansProposal(i: BeansProposalInput): Proposal {
  const byId = new Map(i.beans.map((b) => [b.id, b]));
  const added = i.planned.filter((b) => b.isNew).length;
  const updated = i.planned.length - added;
  const title =
    i.planned.length === 1
      ? oneTitle(i.planned[0]!, byId.get(i.planned[0]!.id))
      : `chore(beans): ${[added && `add ${added}`, updated && `update ${updated}`].filter(Boolean).join(", ")} beans`;
  const tick = (s: string) => s.replaceAll("`", "'");
  const body = [
    "## Summary",
    "",
    ...i.planned.flatMap((b) => [`- \`${b.id}\`${b.isNew ? " (new)" : ""}: ${tick(b.title)}`, ...b.changes.map((c) => `  - ${tick(c)}`)]),
    "",
    "## Files",
    "",
    ...i.planned.map((b) => `- \`${b.file.path}\``),
    "",
    "---",
    "",
    "Made by a human through the crew dashboard's backlog board. " + "It is not an agent PR and the review loop does not track it.",
    "",
  ].join("\n");
  const what = i.planned.length === 1 ? i.planned[0]!.id : `${i.planned.length}-beans`;
  return {
    repo: i.repo,
    base: i.base,
    branch: beanBranch(what, i.now),
    title,
    body,
    commitMessage: title,
    files: i.planned.map((b) => b.file),
    warnings: [],
    createdAt: i.now.toISOString(),
  };
}
