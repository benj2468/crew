/**
 * Per-role signals from runs and PRs: what each role did, what it cost, and
 * where it is struggling. This is the evidence the role page puts beside the
 * prompt, so the manager edits the prompt against what actually happened.
 */
import type { Config } from "../config.js";
import type { PrStatus } from "../status.js";
import type { ResultKind, Run, Session } from "./runs.js";

/** A session, with the run it belongs to. */
export interface SessionRef {
  runId: string;
  session: Session;
}

/** A PR-level event attributed to the PR's author role. */
export interface PrSignal {
  runId: string;
  at: string;
  pr: number;
  /** `changes` (a reviewer verdict), `escalated` or `flagged` (sent to a human). */
  kind: "changes" | "escalated" | "flagged";
  /** The escalation or flag reason; empty for a verdict. */
  reason: string;
}

/** Everything the dashboard knows about one role's recent behaviour. */
export interface RoleStats {
  role: string;
  sessions: number;
  results: Record<ResultKind, number>;
  costUsd: number;
  /** Cost by local day (`YYYY-MM-DD`). */
  costByDay: Record<string, number>;
  /** Sessions that reported `blocked`. */
  blocked: SessionRef[];
  /** Ended sessions with a non-zero exit, or no `RESULT:` line (a crash, timeout or exhausted budget). */
  failed: SessionRef[];
  /**
   * Sessions with no end line: still running, or the orchestrator itself was
   * killed. Kept apart from `failed`, since neither is the role's doing.
   */
  unfinished: SessionRef[];
  /** `changes` verdicts, escalations and flags on the role's PRs. */
  prSignals: PrSignal[];
  /** The role's sessions, newest first. */
  recent: SessionRef[];
}

/**
 * The role key an orchestrator agent name refers to: a role whose `title`
 * is the name, else a role whose key is the name, else null.
 */
export function agentToRole(config: Config, agent: string): string | null {
  const entries = Object.entries(config.roles);
  return entries.find(([, r]) => r.title === agent)?.[0] ?? (agent in config.roles ? agent : null);
}

const isAuthor = (config: Config, role: string | null): role is string => role !== null && config.roles[role]?.kind === "author";

/**
 * Which author role each PR number belongs to. Sources, later ones winning:
 * an author session that opened or updated it, an `adopted` event naming an
 * agent, and the open PR status rows (attributed by branch prefix, the
 * authoritative answer for open PRs).
 */
export function prOwners(config: Config, runs: readonly Run[], statuses: readonly PrStatus[]): Map<number, string> {
  const owners = new Map<number, string>();
  // Oldest run first, so later attributions overwrite earlier ones.
  const ordered = [...runs].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  for (const run of ordered) {
    for (const s of run.sessions) {
      const role = agentToRole(config, s.agent);
      if ((s.result.kind === "opened" || s.result.kind === "updated") && s.result.pr !== undefined && isAuthor(config, role)) {
        owners.set(s.result.pr, role);
      }
    }
  }
  for (const run of ordered) {
    for (const e of run.events) {
      if (e.kind !== "adopted" || e.pr === undefined || e.agent === undefined) continue;
      const role = agentToRole(config, e.agent);
      if (isAuthor(config, role)) owners.set(e.pr, role);
    }
  }
  for (const row of statuses) owners.set(row.number, row.role);
  return owners;
}

function emptyStats(role: string): RoleStats {
  return {
    role,
    sessions: 0,
    results: { opened: 0, updated: 0, reviewed: 0, noop: 0, blocked: 0, none: 0 },
    costUsd: 0,
    costByDay: {},
    blocked: [],
    failed: [],
    unfinished: [],
    prSignals: [],
    recent: [],
  };
}

/** A file outside the role's lane, and the PRs that were flagged for it. */
export interface OutOfLaneFile {
  path: string;
  /** Distinct PR numbers, ascending. */
  prs: number[];
}

/**
 * The files a role's PRs were flagged for touching outside its lane, read
 * from the `flagged` signals' reasons (`… outside the <agent> lane (a,b) …`).
 * Most-flagged first, then by path. A file that keeps showing up here is a
 * lane the config draws too tight, or a prompt that lets the role wander.
 */
export function outOfLaneFiles(signals: readonly PrSignal[]): OutOfLaneFile[] {
  const prs = new Map<string, Set<number>>();
  for (const s of signals) {
    if (s.kind !== "flagged") continue;
    const m = /outside the \S+ lane \(([^)]*)\)/.exec(s.reason);
    if (!m) continue;
    for (const path of m[1]!.split(",").map((x) => x.trim()).filter(Boolean)) {
      if (!prs.has(path)) prs.set(path, new Set());
      prs.get(path)!.add(s.pr);
    }
  }
  return [...prs]
    .map(([path, set]) => ({ path, prs: [...set].sort((a, b) => a - b) }))
    .sort((a, b) => b.prs.length - a.prs.length || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Stats for every role in `config` (reviewers included: their own sessions,
 * results and cost). Runs that started before `since` (ISO) are ignored.
 * PR signals go to the PR's author role, per {@link prOwners}: a reviewer's
 * `reviewed #n changes` session, and the run's `escalated`/`flagged` events.
 */
export function roleStats(
  config: Config,
  runs: readonly Run[],
  opts: { since?: string; statuses?: readonly PrStatus[] } = {},
): Map<string, RoleStats> {
  const stats = new Map(Object.keys(config.roles).map((r) => [r, emptyStats(r)]));
  const owners = prOwners(config, runs, opts.statuses ?? []);
  const since = opts.since === undefined ? -Infinity : Date.parse(opts.since);
  const newestFirst = [...runs]
    .filter((r) => Date.parse(r.startedAt) >= since)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));

  // Signals are collected oldest first, so a role's list reads as a history.
  const signals: { role: string; signal: PrSignal }[] = [];
  for (const run of newestFirst) {
    const day = run.startedAt.slice(0, 10);
    const runSignals: { role: string; signal: PrSignal }[] = [];
    for (const s of [...run.sessions].reverse()) {
      const role = agentToRole(config, s.agent);
      const st = role === null ? undefined : stats.get(role);
      if (st) {
        const ref = { runId: run.id, session: s };
        st.sessions++;
        st.results[s.result.kind]++;
        if (s.costUsd !== undefined) {
          st.costUsd += s.costUsd;
          st.costByDay[day] = (st.costByDay[day] ?? 0) + s.costUsd;
        }
        if (s.result.kind === "blocked") st.blocked.push(ref);
        // A result is only ever read from an end line, so "no end line" means no result too.
        if (s.endedAt === undefined && s.result.kind === "none") st.unfinished.push(ref);
        else if ((s.exit !== undefined && s.exit !== 0) || s.result.kind === "none") st.failed.push(ref);
        st.recent.push(ref);
      }
      const r = s.result;
      if (r.kind === "reviewed" && r.verdict === "changes" && r.pr !== undefined) {
        const owner = owners.get(r.pr);
        if (owner) runSignals.unshift({ role: owner, signal: { runId: run.id, at: s.endedAt ?? s.startedAt, pr: r.pr, kind: "changes", reason: "" } });
      }
    }
    for (const e of run.events) {
      if ((e.kind === "escalated" || e.kind === "flagged") && e.pr !== undefined) {
        const owner = owners.get(e.pr);
        if (owner) runSignals.push({ role: owner, signal: { runId: run.id, at: e.at, pr: e.pr, kind: e.kind, reason: e.text } });
      }
    }
    runSignals.sort((a, b) => Date.parse(a.signal.at) - Date.parse(b.signal.at));
    signals.unshift(...runSignals);
  }
  for (const { role, signal } of signals) stats.get(role)?.prSignals.push(signal);
  return stats;
}
