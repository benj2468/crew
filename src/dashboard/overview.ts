/**
 * The view models behind the home page and the role page, built around the
 * questions the manager opens the dashboard with: what needs me, what is each
 * agent doing, what changed, and (per role) what should I change.
 *
 * Pure: runs, GitHub data and the check's problems in, plain data out.
 */
import type { Problem } from "../check.js";
import type { Config } from "../config.js";
import type { GhData, LogRecord } from "./ghdata.js";
import type { Run } from "./runs.js";

/** Everything the overview reads. `gh` is absent until GitHub has answered once. */
export interface OverviewInput {
  config: Config;
  now: Date;
  /** Every run on disk, any order. */
  runs: readonly Run[];
  gh?: GhData;
  problems: readonly Problem[];
}

/** What kind of thing needs the manager. */
export type AttentionKind = "question" | "sign-off" | "blocked" | "config" | "merge" | "stale" | "failed" | "spend";

/** One entry in "What needs you". */
export interface AttentionItem {
  kind: AttentionKind;
  /** Lower is more urgent. */
  urgency: number;
  title: string;
  /** One line: why it needs the manager. */
  why: string;
  /** Where to act: usually the GitHub PR. */
  href: string;
  /** Extra context, shown collapsed. */
  detail?: string;
  pr?: number;
  role?: string;
  /** ISO-8601, when known. */
  at?: string;
}

/**
 * The manager's action list, most urgent first: questions from agents,
 * blocked agents, sign-offs (with the loop's reason in plain words), config
 * errors, approved PRs ready to merge, agents overdue for a run, sessions
 * that failed in the last day, and spend well above a role's usual level.
 */
export function buildAttention(input: OverviewInput): AttentionItem[] {
  throw new Error("not implemented");
}

/** How an agent is doing, at a glance. */
export type Health = "ok" | "attention" | "problem";

/** One agent's card on the home page. */
export interface AgentCard {
  role: string;
  title: string;
  kind: "author" | "reviewer";
  /** `Sonnet`, `Opus 5.5`. */
  model: string;
  health: Health;
  /** Plain-language status: `Working now: …`, `Waiting for you on #5`, `Blocked: …`, `Idle`. */
  status: string;
  /** The PR the status is about. */
  statusPr?: number;
  /** The last thing it did, in words. */
  last?: { text: string; at: string; href: string };
  /** Next scheduled run, from the config's schedule; null when unscheduled or unreadable. */
  nextRun: Date | null;
  /** The schedule in words. */
  schedule?: string;
  log?: LogRecord;
  /** API-equivalent cost over the last 7 days. */
  costWeek: number;
}

/** One card per role, in config order. */
export function agentCards(input: OverviewInput): AgentCard[] {
  throw new Error("not implemented");
}

/** One entry in "What happened". */
export interface FeedItem {
  at: string;
  kind: "opened" | "updated" | "approved" | "changes" | "blocked" | "escalated" | "flagged" | "merged" | "closed";
  role?: string;
  text: string;
  href: string;
}

/** What happened since `since`, newest first. Sessions that did nothing are left out. */
export function buildFeed(input: OverviewInput, since: Date): FeedItem[] {
  throw new Error("not implemented");
}

/** A role's last seven days, in numbers a person can read. */
export interface WeekSummary {
  /** PRs it opened. */
  opened: number;
  /** Its PRs merged. */
  merged: number;
  /** PRs it worked on at all. */
  prs: number;
  /** Review rounds per reviewed PR, or null if none was reviewed. */
  roundsPerPr: number | null;
  /** Sessions that ended blocked. */
  blocked: number;
  /** Sessions that ended with no result or a non-zero exit. */
  failed: number;
}

/** A struggle signal turned into a finding and what to do about it. */
export interface Insight {
  kind: "out-of-lane" | "changes" | "round-cap" | "blocked" | "failed";
  /** What is happening, one sentence. */
  text: string;
  /** What to change. */
  advice: string;
  action?: { label: string; href: string };
  /** The raw evidence, shown collapsed. */
  detail: string[];
}

/** "How is this agent doing, and what should I change?" for one role. */
export function roleReport(input: OverviewInput, role: string): { summary: WeekSummary; insights: Insight[] } {
  throw new Error("not implemented");
}

/** `crew check` findings, split into what needs fixing and a quiet note. */
export interface ConfigNotes {
  errors: Problem[];
  warnings: Problem[];
  /** e.g. `2 lanes and 1 gate name paths that don't exist yet`; absent when there are none. */
  note?: string;
}

/** Split check problems: errors stay loud; "matches no file" warnings fold into one note. */
export function configNotes(problems: readonly Problem[]): ConfigNotes {
  throw new Error("not implemented");
}
