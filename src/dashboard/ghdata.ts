/**
 * The GitHub reads behind the home page: open agent PRs and their
 * conversation, each role's latest log entry, and recently closed PRs.
 *
 * Trust is crew's one rule, `classifyPost` (design 01, "Guardrails"): a post
 * counts as the team's only when the App wrote it, or when a human's account
 * wrote it signed `🤖` (wayfinder's agents still post as Ben). Anyone else's
 * post is ignored, so a stranger cannot put an item on the manager's list.
 */
import type { Config } from "../config.js";
import { toSnapshot, type GitHubAccess, type RawEvent } from "../github.js";
import { agentRoleOf, computeStatus, type PrSnapshot, type PrStatus } from "../status.js";
import { classifyPost } from "../trust.js";
import { beanWork, type BeanWork } from "./beanwork.js";

/** Who wrote a post, as far as the dashboard trusts it. */
export type PostAuthor = { kind: "agent"; agent?: string } | { kind: "human" };

/** One trusted post on an open agent PR (a review or an issue comment). */
export interface TeamPost {
  pr: number;
  /** ISO-8601. */
  at: string;
  kind: "agent" | "human";
  /** The agent named in a `🤖 **name**` signature, when there is one. */
  agent?: string;
  body: string;
  /** The post's own URL. */
  url: string;
}

/** A question an agent put to the human that no later human post answered. */
export interface Question {
  pr: number;
  at: string;
  agent?: string;
  /** The question's text, one line. */
  text: string;
  url: string;
}

/** One Done/Next/Blocked entry from a role's agent-log issue. */
export interface LogEntry {
  agent?: string;
  /** The rest of the signature line, e.g. `run 2026-11-29 (work)`. */
  heading?: string;
  done?: string;
  next?: string;
  blocked?: string;
}

/** A log entry with where and when it was posted. */
export interface LogRecord extends LogEntry {
  at: string;
  url: string;
}

/** A recently closed agent PR. */
export interface ClosedPr {
  repo: string;
  number: number;
  title: string;
  role: string;
  merged: boolean;
  /** ISO-8601: merge time when merged, else close time. */
  closedAt: string;
  url: string;
}

/** Everything the home page reads from GitHub, fetched together. */
export interface GhData {
  statuses: PrStatus[];
  /** Trusted posts on open agent PRs, oldest first. */
  posts: TeamPost[];
  /** Latest log entry per role key. */
  logs: Record<string, LogRecord>;
  /** Agent PRs closed in the last week, newest first. */
  closed: ClosedPr[];
  /** The open PRs, agents' or not, that say which beans they work on. */
  work: BeanWork[];
  /** ISO-8601. */
  fetchedAt: string;
}


const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `<signature> **<agent-name>**…` at the start of a line: the name an agent signs a post with. */
function signedName(signature: string, body: string): RegExpExecArray | null {
  return new RegExp(`^\\s*${escapeRe(signature)}\\s*\\*\\*([a-z0-9-]+)\\*\\*:?[ \\t]*(.*)$`, "mu").exec(body);
}

/**
 * Classify a post's author with crew's one trust rule, `classifyPost`
 * (design 01, "Guardrails"): `team` posts are an agent's (named by its
 * signature when it signs one), `human` posts are the manager's word, and
 * anything `untrusted` is null and ignored.
 */
export function postAuthor(config: Config, login: string, body: string): PostAuthor | null {
  const trust = classifyPost(config, login, body);
  if (trust === "untrusted") return null;
  if (trust === "human") return { kind: "human" };
  const signed = signedName(config.agentSignature, body);
  return signed ? { kind: "agent", agent: signed[1]! } : { kind: "agent" };
}

const QUESTION = /^[\s>*-]*(?:\*\*)?(?:([A-Z][a-z]+) to confirm|For ([A-Z][a-z]+)|Questions? for ([A-Z][a-z]+))\s*:?(?:\*\*)?\s*:?\s*(\S.*)$/m;
const NOT_A_NAME = new Set(["Example", "Instance", "Now", "Context", "Reference", "Now", "Each", "All"]);

/**
 * Questions agents put to the human, per PR: lines like `Ben to confirm: …`,
 * `**For Ben:** …` or `Question for Ben: …` in an agent post made after the
 * PR's last human post. One per post (its first such line).
 */
export function openQuestions(posts: readonly TeamPost[]): Question[] {
  const lastHuman = new Map<number, number>();
  for (const p of posts) {
    if (p.kind === "human") lastHuman.set(p.pr, Math.max(lastHuman.get(p.pr) ?? 0, Date.parse(p.at)));
  }
  const out: Question[] = [];
  for (const p of posts) {
    if (p.kind !== "agent" || Date.parse(p.at) <= (lastHuman.get(p.pr) ?? -Infinity)) continue;
    const m = QUESTION.exec(p.body);
    if (!m) continue;
    const name = m[1] ?? m[2] ?? m[3] ?? "";
    if (NOT_A_NAME.has(name)) continue;
    const q: Question = { pr: p.pr, at: p.at, text: m[4]!.trim(), url: p.url };
    if (p.agent !== undefined) q.agent = p.agent;
    out.push(q);
  }
  return out;
}

/**
 * Parse a `**Done:** / **Next:** / **Blocked:**` log comment; null if it has
 * none of them. Says nothing about trust: callers parse only `team` posts.
 */
export function parseLogEntry(body: string, signature = "\u{1F916}"): LogEntry | null {
  const entry: LogEntry = {};
  const sig = signedName(signature, body);
  if (sig) {
    entry.agent = sig[1]!;
    if (sig[2]!.trim()) entry.heading = sig[2]!.trim();
  }
  const parts = [...body.matchAll(/^\s*\*\*(Done|Next|Blocked):\*\*/gm)];
  if (!parts.length) return null;
  parts.forEach((m, i) => {
    const start = m.index! + m[0].length;
    const end = i + 1 < parts.length ? parts[i + 1]!.index! : body.length;
    const key = m[1]!.toLowerCase() as "done" | "next" | "blocked";
    entry[key] = body.slice(start, end).trim();
  });
  return entry;
}

/** Whether a Blocked line says something is blocked (not `nothing`, `none`, `no`, `n/a`, `-` or empty). */
export function isBlocking(blocked: string): boolean {
  const s = blocked.trim();
  return s !== "" && !/^(nothing|none|no\b|n\/a|-+$)/i.test(s);
}

/** The role a log issue belongs to, from its title (`Agent log: <title or key>`), or null. */
export function logIssueRole(config: Config, title: string): string | null {
  const m = /^Agent log:\s*(\S+)\s*$/i.exec(title);
  if (!m) return null;
  const name = m[1]!;
  return Object.entries(config.roles).find(([, r]) => r.title === name)?.[0] ?? (name in config.roles ? name : null);
}

/** The window "recently closed" and log entries look back over. */
const WEEK_MS = 7 * 86_400_000;

/** Read {@link GhData} for the project. Read-only. */
export async function fetchGhData(access: GitHubAccess, config: Config, now: Date): Promise<GhData> {
  const weekAgo = new Date(now.getTime() - WEEK_MS).toISOString();
  const snaps: PrSnapshot[] = [];
  const posts: TeamPost[] = [];
  const closed: ClosedPr[] = [];
  const work: BeanWork[] = [];

  for (const repo of config.repos) {
    const octokit = access.forRepo(repo);
    const [owner, name] = repo.split("/") as [string, string];
    const q = { owner, repo: name, per_page: 100 };
    // Agent PRs by crew's rule (own repo, role branch, trusted opener), never by branch name alone.
    const isAgentPr = (p: Parameters<typeof toSnapshot>[2]) => agentRoleOf(config, toSnapshot(config, repo, p, [], [], []));
    const pulls = await octokit.paginate(octokit.rest.pulls.list, { ...q, state: "open" });
    work.push(...beanWork(config, repo, pulls));
    const open = pulls.filter((p) => isAgentPr(p) !== null);
    await Promise.all(
      open.map(async (p) => {
        const [reviews, comments, events] = await Promise.all([
          octokit.paginate(octokit.rest.pulls.listReviews, { ...q, pull_number: p.number }),
          octokit.paginate(octokit.rest.issues.listComments, { ...q, issue_number: p.number }),
          octokit.paginate(octokit.rest.issues.listEventsForTimeline, { ...q, issue_number: p.number }),
        ]);
        snaps.push(toSnapshot(config, repo, p, reviews, comments, events as RawEvent[]));
        const add = (login: string | undefined, body: string | null | undefined, at: string | null | undefined, url: string) => {
          if (!login || !body || !at) return;
          const who = postAuthor(config, login, body);
          if (!who) return;
          const post: TeamPost = { pr: p.number, at, kind: who.kind, body, url };
          if (who.kind === "agent" && who.agent !== undefined) post.agent = who.agent;
          posts.push(post);
        };
        for (const r of reviews) add(r.user?.login, r.body, r.submitted_at, r.html_url);
        for (const c of comments) add(c.user?.login, c.body, c.created_at, c.html_url);
      }),
    );

    const recent = await octokit.rest.pulls.list({ ...q, state: "closed", sort: "updated", direction: "desc", per_page: 50 });
    for (const p of recent.data) {
      const role = isAgentPr(p);
      const at = p.merged_at ?? p.closed_at;
      if (role === null || !at || at < weekAgo) continue;
      closed.push({ repo, number: p.number, title: p.title, role, merged: p.merged_at !== null, closedAt: at, url: p.html_url });
    }
  }

  // Log issues live in the control repo.
  const logs: Record<string, LogRecord> = {};
  const control = config.repos[0]!;
  const octokit = access.forRepo(control);
  const [owner, name] = control.split("/") as [string, string];
  const issues = await octokit.rest.issues.listForRepo({ owner, repo: name, labels: config.labels.log, state: "open", per_page: 50 });
  await Promise.all(
    issues.data.map(async (issue) => {
      const role = logIssueRole(config, issue.title);
      if (role === null) return;
      const comments = await octokit.paginate(octokit.rest.issues.listComments, {
        owner,
        repo: name,
        issue_number: issue.number,
        since: weekAgo,
        per_page: 100,
      });
      for (const c of [...comments].reverse()) {
        // Only the team's own posts are log entries; anyone can comment on a public issue.
        if (!c.body || classifyPost(config, c.user?.login, c.body) !== "team") continue;
        const entry = parseLogEntry(c.body, config.agentSignature);
        if (!entry) continue;
        logs[role] = { ...entry, at: c.created_at, url: c.html_url };
        break;
      }
    }),
  );

  posts.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  closed.sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt));
  return { statuses: computeStatus(config, snaps), posts, logs, closed, work, fetchedAt: now.toISOString() };
}
