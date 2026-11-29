/**
 * The GitHub reads behind the home page: open agent PRs and their
 * conversation, each role's latest log entry, and recently closed PRs.
 *
 * The trust rules are the ones `github.ts` applies to review markers: a post
 * counts as the team's only when the App wrote it, or when a human's account
 * wrote it signed `🤖` (wayfinder's agents still post as Ben). Anyone else's
 * post is ignored, so a stranger cannot put an item on the manager's list.
 */
import type { Config } from "../config.js";
import type { GitHubAccess } from "../github.js";
import type { PrStatus } from "../status.js";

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
  /** ISO-8601. */
  fetchedAt: string;
}

/**
 * Classify a post's author: the App (an `agentLogins` login) is an agent; a
 * `humans` login is an agent when the body starts with `🤖`, else a human;
 * anyone else is null and ignored.
 */
export function postAuthor(config: Config, login: string, body: string): PostAuthor | null {
  throw new Error("not implemented");
}

/**
 * Questions agents put to the human, per PR: lines like `Ben to confirm: …`,
 * `**For Ben:** …` or `Question for Ben: …` in an agent post made after the
 * PR's last human post. One per post (its first such line).
 */
export function openQuestions(posts: readonly TeamPost[]): Question[] {
  throw new Error("not implemented");
}

/** Parse a `**Done:** / **Next:** / **Blocked:**` log comment; null if it has none of them. */
export function parseLogEntry(body: string): LogEntry | null {
  throw new Error("not implemented");
}

/** Whether a Blocked line says something is blocked (not `nothing`, `none`, `no`, `n/a`, `-` or empty). */
export function isBlocking(blocked: string): boolean {
  throw new Error("not implemented");
}

/** The role a log issue belongs to, from its title (`Agent log: <title or key>`), or null. */
export function logIssueRole(config: Config, title: string): string | null {
  throw new Error("not implemented");
}

/** Read {@link GhData} for the project. Read-only. */
export async function fetchGhData(access: GitHubAccess, config: Config, now: Date): Promise<GhData> {
  throw new Error("not implemented");
}
