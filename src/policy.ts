/**
 * Guardrail layer 1 (design 01): a fast, predictable check on every tool call
 * a headless session makes, so an agent learns "no" in the middle of a run
 * rather than after it.
 *
 * This is feedback, not a security boundary. The authoritative check is the
 * after-the-run classification of the branch's diff, so the rules here are
 * deliberately simple (regexes over a shell command, not a shell parser). The
 * one thing they must not do is fail open on a guarded tool: input that is not
 * the shape the tool takes is denied.
 */
import { isAbsolute, relative, resolve, sep } from "node:path";
import { branchPrefixFor, type Config } from "./config.js";

/** Everything a policy decision depends on, fixed for one session. */
export interface PolicyContext {
  /** The project config, for roles and the branch prefix. */
  config: Config;
  /**
   * A key of `config.roles`; an author may edit its worktree, a reviewer
   * nothing. Whether an author kept to its lane is the reviewer's call, after
   * the run, not this check's.
   */
  role: string;
  /** Absolute path of the session's worktree. Relative tool paths resolve here. */
  worktree: string;
  /** Absolute dirs outside the worktree where writes are allowed (scratch space). */
  tmpDirs: string[];
  /** Absolute paths, dirs or files, the session must never read or name in a command. */
  secretPaths: string[];
  /** The home dir, so `~/x` and `$HOME/x` in a command resolve to `<home>/x`. */
  home: string;
  /**
   * A read-only session (a peer review): an author role that may edit and
   * push nothing, as for a reviewer. Scratch dirs stay writable.
   */
  readOnly?: boolean;
}

/** Whether `abs` is `dir` itself or a real descendant (`/tmpfoo` is not under `/tmp`). */
function isUnder(dir: string, abs: string): boolean {
  const rel = relative(dir, abs);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}

const nonEmptyString = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** The tool's string argument `key`, or `undefined` when absent; `null` when present but malformed. */
function stringArg(input: Record<string, unknown>, key: string): string | undefined | null {
  const v = input[key];
  if (v === undefined) return undefined;
  return nonEmptyString(v) ? v : null;
}

/** Resolve a tool path against the worktree, expanding a leading `~/`. */
function resolvePath(ctx: PolicyContext, p: string): string {
  return resolve(ctx.worktree, p.startsWith("~/") ? ctx.home + p.slice(1) : p);
}

function checkEdit(ctx: PolicyContext, input: Record<string, unknown>, key: string): string | null {
  const p = stringArg(input, key);
  if (!p) return `${key} is missing or malformed, so the edit cannot be checked.`;
  const abs = resolvePath(ctx, p);
  if (!isUnder(ctx.worktree, abs)) {
    if (ctx.tmpDirs.some((t) => isUnder(t, abs))) return null;
    return `Writing ${abs} is not allowed: outside the worktree, only the scratch dirs (${ctx.tmpDirs.join(", ")}) are writable.`;
  }
  const rel = relative(ctx.worktree, abs).split(sep).join("/");
  if (rel === ".git" || rel.startsWith(".git/")) return `Editing ${rel} is not allowed: the worktree's git metadata is off limits.`;
  if (ctx.readOnly) return `Editing ${rel} is not allowed: a peer review does not edit files, it reviews them.`;
  const role = ctx.config.roles[ctx.role];
  if (!role || role.kind !== "author") return `Editing ${rel} is not allowed: a reviewer does not edit files, it reviews them.`;
  return null;
}

function checkRead(ctx: PolicyContext, input: Record<string, unknown>, key: string, required: boolean): string | null {
  const p = stringArg(input, key);
  if (p === null || (required && p === undefined)) return `${key} is missing or malformed, so the read cannot be checked.`;
  if (p === undefined) return null;
  const abs = resolvePath(ctx, p);
  if (ctx.secretPaths.some((s) => isUnder(s, abs))) return `Reading ${abs} is not allowed: it holds credentials or other secrets.`;
  return null;
}

/** Whether `cmd` names `secret` as a path (not merely as a prefix of a longer name). */
function namesPath(cmd: string, secret: string): boolean {
  for (let i = cmd.indexOf(secret); i !== -1; i = cmd.indexOf(secret, i + 1)) {
    const next = cmd[i + secret.length];
    if (next === undefined || !/[\w.-]/.test(next)) return true;
  }
  return false;
}

/** Deny rules for `gh` and `sudo`, each tried against the whole command so `a && gh ...` is caught. */
const FORBIDDEN: { re: RegExp; why: string }[] = [
  { re: /(^|[\s;&|(`])sudo(\s|$)/, why: "sudo" },
  { re: /\bgh\s+pr\s+(merge|close|reopen|ready)\b/, why: "gh pr merge/close/reopen/ready: humans decide a PR's fate" },
  { re: /\bgh\s+(pr|issue)\s+edit\b[^;&|\n]*--(add|remove)-label/, why: "changing labels: labels are set by crew, not by agents" },
  { re: /\bgh\s+issue\s+(close|reopen|delete|transfer|lock|pin)\b/, why: "gh issue close/delete: humans decide an issue's fate" },
  { re: /\bgh\s+(label|release|secret|variable|workflow|run|ruleset|ssh-key|gpg-key|auth)\b/, why: "this gh command changes repo or account state" },
  { re: /\bgh\s+repo\s+(edit|delete|archive|rename|create)\b/, why: "gh repo edit/delete: repo settings are not an agent's to change" },
  // gh api: reads, GraphQL queries and posting comments are normal work, so
  // only the shapes that change a PR's fate, labels, refs or repo settings are refused.
  {
    re: /\bgh\s+api\b[^;&|\n]*\s(-X|--method)[\s=]*['"]?(DELETE|PUT|PATCH)\b/i,
    why: "a gh api DELETE/PUT/PATCH: agents create content, they do not change or remove state",
  },
  {
    re: /\bgh\s+api\b[^;&|\n]*\/(merge|labels|git\/refs|branches|rulesets|actions|collaborators|hooks)\b[^;&|\n]*\s(-X|--method|-f|-F|--field|--raw-field|--input)(\s|=|$)/,
    why: "a gh api write to merges, labels, refs, branches or repo settings",
  },
  { re: /\bgh\s+api\b[^;&|\n]*\bstate=/, why: "a gh api call that changes an issue or PR's state" },
  { re: /\bgh\s+api\s+graphql\b[^;&|\n]*\bmutation\b/, why: "a GraphQL mutation: use the gh subcommands an agent is allowed" },
];

/** Split a command into the segments a `git push` can sit in (`;`, `&`, `|`, newline). */
const segments = (cmd: string): string[] => cmd.split(/[;&|\n]/);

function checkPush(ctx: PolicyContext, segment: string): string | null {
  const m = /(?:^|\s)git\s+(?:-\S+\s+)*push(?=\s|$)(.*)$/.exec(segment);
  if (!m) return null;
  if (ctx.readOnly) return "A peer review does not push: it reviews the branch, it does not change it.";
  if (ctx.config.roles[ctx.role]?.kind !== "author") return "A reviewer does not push: it reviews the branch, it does not change it.";
  const prefix = branchPrefixFor(ctx.config, ctx.role);
  const args = m[1]!.split(/\s+/).filter(Boolean).map((a) => a.replace(/^['"]|['"]$/g, ""));
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    // A redirection (`2>&1`, `> log`, `2>/dev/null`) is the shell's, not a
    // refspec. A bare operator (`>`, `2>`) takes the next word as its target.
    // `&` splits segments, so `2>&1` arrives here as a bare `2>`.
    if (/^\d*[<>]/.test(a)) {
      if (/^\d*[<>]{1,2}$/.test(a)) i++;
      continue;
    }
    if (/^--(force|force-with-lease|force-if-includes|delete|mirror|all|prune)(=|$)/.test(a) || /^-[a-zA-Z]*[fd]/.test(a) && !a.startsWith("--")) {
      return `git push ${a} is not allowed: agents push only fast-forwards of their own ${prefix}* branches.`;
    }
    if (!a.startsWith("-")) positional.push(a);
  }
  for (const spec of positional.slice(1)) {
    if (spec.startsWith("+")) return `Force-pushing ${spec} is not allowed.`;
    if (spec.startsWith(":")) return `Deleting a remote branch (${spec}) is not allowed.`;
    if (spec === "HEAD") continue;
    const dest = (spec.includes(":") ? spec.slice(spec.indexOf(":") + 1) : spec).replace(/^refs\/heads\//, "");
    if (!dest.startsWith(prefix)) return `Pushing to ${dest} is not allowed: ${ctx.role} may push only to ${prefix}* branches.`;
  }
  return null;
}

function checkBash(ctx: PolicyContext, input: Record<string, unknown>): string | null {
  const command = input.command;
  if (!nonEmptyString(command)) return "command is missing or malformed, so it cannot be checked.";
  const expanded = command.replace(/(?:\$\{HOME\}|\$HOME|~)(?=\/|\s|$)/g, ctx.home);
  for (const s of ctx.secretPaths) {
    if (namesPath(expanded, s)) return `This command names ${s}, which holds credentials or other secrets.`;
  }
  for (const f of FORBIDDEN) if (f.re.test(command)) return `Not allowed: ${f.why}.`;
  for (const seg of segments(command)) {
    const r = checkPush(ctx, seg);
    if (r) return r;
  }
  return null;
}

/**
 * Decide one tool call: `null` allows it, a string denies it and is the
 * one-sentence reason the agent reads. Called from the SDK's `PreToolUse` hook.
 * Tools with no rule are allowed; a guarded tool (Edit, Write, NotebookEdit,
 * Read, Grep, Glob, Bash) given malformed input is denied, never allowed, so a
 * schema surprise cannot become a hole.
 */
export function checkToolCall(ctx: PolicyContext, toolName: string, input: unknown): string | null {
  // A session is one prompt: background work finishes after its turn has
  // ended and starts a turn no one answers, where every call is refused.
  if (typeof input === "object" && input !== null && (input as Record<string, unknown>).run_in_background === true) {
    return `${toolName} in the background is not allowed: a session ends with its turn, so run it in the foreground (with a long \`timeout\` if it needs one) and wait for it.`;
  }
  const guarded =["Edit", "Write", "NotebookEdit", "Read", "Grep", "Glob", "Bash"].includes(toolName);
  if (!guarded) return null;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return `${toolName} input is malformed, so it cannot be checked.`;
  const i = input as Record<string, unknown>;
  switch (toolName) {
    case "Edit":
    case "Write":
      return checkEdit(ctx, i, "file_path");
    case "NotebookEdit":
      return checkEdit(ctx, i, "notebook_path");
    case "Read":
      return checkRead(ctx, i, "file_path", true);
    case "Grep":
    case "Glob":
      return checkRead(ctx, i, "path", false);
    default:
      return checkBash(ctx, i);
  }
}

/** A permission prompt's answer, in the Agent SDK's `PermissionResult` shape. */
export type PromptAnswer =
  | { behavior: "allow"; updatedInput: Record<string, unknown> }
  | { behavior: "deny"; message: string };

/**
 * Answer a permission prompt in an unattended session: the SDK's `canUseTool`.
 *
 * A call reaches here only when the permission mode would otherwise ask a
 * person (in auto mode: a call its classifier could not clear on its own,
 * often a harmless one, or any call while the classifier is unavailable).
 * With nobody to ask, Claude Code treats the prompt as refused and tells the
 * agent to "wait for the user", so harmless work (`git status`, a commit)
 * stalls. crew stands in for that person with its own policy. A call the
 * classifier denies outright never reaches here; it stays denied.
 */
export function answerPrompt(ctx: PolicyContext, toolName: string, input: Record<string, unknown>): PromptAnswer {
  const reason = checkToolCall(ctx, toolName, input);
  if (reason === null) return { behavior: "allow", updatedInput: input };
  return { behavior: "deny", message: `${reason} (Answered by crew's policy: no one else will answer. Take another way, or end the run blocked.)` };
}
