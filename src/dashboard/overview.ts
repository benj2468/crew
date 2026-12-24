/**
 * The view models behind the home page and the role page, built around the
 * questions the manager opens the dashboard with: what needs me, what is each
 * agent doing, what changed, and (per role) what should I change.
 *
 * Pure: runs, GitHub data and the check's problems in, plain data out.
 */
import type { Problem } from "../check.js";
import type { Config } from "../config.js";
import { isBlocking, openQuestions, type GhData, type LogRecord, type Question } from "./ghdata.js";
import { cronInterval, describeCron, duration, modelName, nextRun, reasonPhrases, taskPhrase } from "./humanize.js";
import type { Run, Session } from "./runs.js";
import { agentToRole, outOfLanePrs, prOwners, roleStats } from "./stats.js";

/** Everything the overview reads. `gh` is absent until GitHub has answered once. */
export interface OverviewInput {
  config: Config;
  now: Date;
  /** Every run on disk, any order. */
  runs: readonly Run[];
  gh?: GhData;
  problems: readonly Problem[];
  /** Free space where the agents build, if it could be read. */
  disk?: DiskSpace;
}

/** Space on the filesystem holding the agents' worktrees. */
export interface DiskSpace {
  /** The path that was measured. */
  path: string;
  freeBytes: number;
  totalBytes: number;
}

/** What kind of thing needs the manager. */
export type AttentionKind = "question" | "sign-off" | "blocked" | "config" | "merge" | "stale" | "failed" | "spend" | "disk";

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

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** First line, trimmed, at most `max` characters. */
function oneLine(s: string, max = 180): string {
  const line = s.trim().split("\n")[0]!.trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

const prUrl = (config: Config, n: number) => `https://github.com/${config.repos[0]}/pull/${n}`;
const ms = (iso: string) => Date.parse(iso);

/** A session with its run and the role it belongs to. */
interface Ref {
  runId: string;
  session: Session;
  role: string | null;
}

/** Every session, newest start first. */
function sessions(input: OverviewInput): Ref[] {
  const out: Ref[] = [];
  for (const run of input.runs) {
    for (const s of run.sessions) out.push({ runId: run.id, session: s, role: agentToRole(input.config, s.agent) });
  }
  return out.sort((a, b) => ms(b.session.startedAt) - ms(a.session.startedAt));
}

function sessionHref(r: Ref): string {
  return r.session.id ? `/runs/${r.runId}/${r.session.id}` : `/runs/${r.runId}`;
}

const failed = (s: Session) => s.endedAt !== undefined && ((s.exit !== undefined && s.exit !== 0) || s.result.kind === "none");

/** `90m` → milliseconds. */
function durationMs(spec: string): number {
  const m = /^(\d+)([smh])$/.exec(spec);
  if (!m) return 90 * 60_000;
  return Number(m[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[m[2] as "s" | "m" | "h"];
}

/**
 * How long a scheduled author has gone without its orchestrator run, when
 * that is well past its schedule (three intervals, and at least two hours);
 * null otherwise. A role that has never run is not overdue: it may be new.
 */
function overdue(input: OverviewInput, role: string): number | null {
  const expr = input.config.schedule[role];
  if (!expr || input.config.roles[role]?.kind !== "author") return null;
  const interval = cronInterval(expr);
  if (interval === null) return null;
  let last = -Infinity;
  for (const run of input.runs) {
    const mine = run.command === `work-${role}` || run.sessions.some((s) => agentToRole(input.config, s.agent) === role);
    if (mine) last = Math.max(last, ms(run.startedAt));
  }
  if (last === -Infinity) return null;
  const gap = input.now.getTime() - last;
  return gap > Math.max(3 * interval * 60_000, 2 * 3_600_000) ? gap : null;
}

/** The latest flag or escalation reason for a PR, from the runs. */
function latestReason(input: OverviewInput, pr: number): string | null {
  let best: { at: number; text: string } | null = null;
  for (const run of input.runs) {
    for (const e of run.events) {
      if ((e.kind === "flagged" || e.kind === "escalated") && e.pr === pr && (!best || ms(e.at) > best.at)) best = { at: ms(e.at), text: e.text };
    }
  }
  return best?.text ?? null;
}

/** The local calendar day of a time, `YYYY-MM-DD`. */
function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const usd = (n: number) => `$${n.toFixed(2)}`;

/** Why an agent is blocked, from its own log first, else its latest session; null if it is not. */
function blockedReason(input: OverviewInput, role: string, mine: readonly Ref[]): { text: string; href: string; at: string } | null {
  const log = input.gh?.logs[role];
  const lastEnded = mine.find((r) => r.session.endedAt !== undefined);
  if (log?.blocked !== undefined && isBlocking(log.blocked)) {
    // A session that ended after the log entry supersedes it, unless that session was blocked too.
    if (!lastEnded || ms(lastEnded.session.endedAt!) <= ms(log.at) + 5 * 60_000 || lastEnded.session.result.kind === "blocked") {
      return { text: oneLine(log.blocked), href: log.url, at: log.at };
    }
  }
  if (lastEnded?.session.result.kind === "blocked" && input.now.getTime() - ms(lastEnded.session.endedAt!) < DAY_MS) {
    return { text: oneLine(lastEnded.session.result.reason || "no reason given"), href: sessionHref(lastEnded), at: lastEnded.session.endedAt! };
  }
  return null;
}

/**
 * The manager's action list, most urgent first: questions from agents,
 * blocked agents, sign-offs (with the loop's reason in plain words), config
 * errors, approved PRs ready to merge, agents overdue for a run, sessions
 * that failed in the last day, and spend well above a role's usual level.
 */
/**
 * Low disk, the one thing that stops every agent at once without saying so
 * anywhere but its run logs. Below `env.minFreeGb` a run refuses to start, so
 * that outranks everything. Below twice that is a softer warning: the loop
 * clears build caches on its own before then, so still being there means it
 * couldn't.
 */
function diskAttention(input: OverviewInput): AttentionItem | null {
  if (!input.disk) return null;
  const min = input.config.env.minFreeGb ?? 6;
  const free = input.disk.freeBytes / 1024 ** 3;
  const freeText = `${free.toFixed(1)} GB free on ${input.disk.path}`;
  if (free < min) {
    return {
      kind: "disk",
      urgency: 0,
      title: "The disk is full: agents can't run",
      why: `${freeText}; a run needs ${min} GB to start. Clear build caches or old Nix generations.`,
      href: "/runs",
    };
  }
  if (free < 2 * min) {
    return {
      kind: "disk",
      urgency: 45,
      title: "The disk is getting full",
      why: `${freeText}; runs stop below ${min} GB.`,
      href: "/runs",
    };
  }
  return null;
}

export function buildAttention(input: OverviewInput): AttentionItem[] {
  const { config } = input;
  const now = input.now.getTime();
  const items: AttentionItem[] = [];
  const all = sessions(input);

  const questions = new Map<number, Question>();
  for (const q of input.gh ? openQuestions(input.gh.posts) : []) {
    const prev = questions.get(q.pr);
    if (!prev || ms(q.at) > ms(prev.at)) questions.set(q.pr, q);
  }

  for (const st of input.gh?.statuses ?? []) {
    const q = questions.get(st.number);
    const reason = latestReason(input, st.number);
    const phrases = reason ? reasonPhrases(reason).join("; ") : "";
    const base = { pr: st.number, role: st.role, title: `#${st.number} ${st.title}` };
    if (q) {
      const who = q.agent ? `${q.agent.replace(/-engineer$/, "")} asks` : "An agent asks";
      const item: AttentionItem = { ...base, kind: "question", urgency: 10, why: `${who}: ${oneLine(q.text)}`, href: q.url, at: q.at };
      if (phrases) item.detail = `Sent to you because ${phrases}.`;
      items.push(item);
    } else if (st.state === "needs-human") {
      const item: AttentionItem = { ...base, kind: "sign-off", urgency: 20, why: phrases || "the loop handed it to you", href: prUrl(config, st.number) };
      if (reason) item.detail = reason;
      items.push(item);
    } else if (st.state === "approved") {
      items.push({
        ...base,
        kind: "merge",
        urgency: 30,
        why: `Approved after ${st.rounds} review round${st.rounds === 1 ? "" : "s"}, with no gate that needs your sign-off.`,
        href: prUrl(config, st.number),
      });
    }
  }

  for (const [name, r] of Object.entries(config.roles)) {
    if (r.kind !== "author") continue;
    const mine = all.filter((x) => x.role === name);
    const blocked = blockedReason(input, name, mine);
    if (blocked) items.push({ kind: "blocked", urgency: 15, role: name, title: `${name} is blocked`, why: blocked.text, href: blocked.href, at: blocked.at });

    const gap = overdue(input, name);
    if (gap !== null) {
      items.push({
        kind: "stale",
        urgency: 35,
        role: name,
        title: `${name} hasn't run for ${duration(gap)}`,
        why: `It is scheduled ${describeCron(config.schedule[name]!)}, so its timer may be stopped.`,
        href: `/roles/${name}`,
      });
    }
  }

  for (const name of Object.keys(config.roles)) {
    const bad = all.filter((x) => x.role === name && failed(x.session) && now - ms(x.session.endedAt!) < DAY_MS);
    if (bad.length) {
      items.push({
        kind: "failed",
        urgency: 40,
        role: name,
        title: `${name}: ${bad.length} session${bad.length === 1 ? "" : "s"} ended without a result today`,
        why: "A timeout, a crash or the budget cap; the transcript shows which.",
        href: sessionHref(bad[0]!),
        at: bad[0]!.session.endedAt!,
      });
    }
  }

  // Spend: today's cost against the median of the role's other days this week.
  const today = localDay(input.now);
  for (const name of Object.keys(config.roles)) {
    const byDay = new Map<string, number>();
    for (const x of all) {
      if (x.role !== name || x.session.costUsd === undefined || now - ms(x.session.startedAt) > WEEK_MS) continue;
      const d = localDay(new Date(x.session.startedAt));
      byDay.set(d, (byDay.get(d) ?? 0) + x.session.costUsd);
    }
    const spent = byDay.get(today) ?? 0;
    const others = [...byDay].filter(([d]) => d !== today).map(([, v]) => v).sort((a, b) => a - b);
    if (!others.length) continue;
    const median = others[Math.floor(others.length / 2)]!;
    if (spent > 5 && spent > 2 * median) {
      items.push({
        kind: "spend",
        urgency: 50,
        role: name,
        title: `${name} is spending more than usual`,
        why: `${usd(spent)} today, against a usual ${usd(median)} a day (API-equivalent).`,
        href: `/runs?role=${encodeURIComponent(name)}`,
      });
    }
  }

  for (const p of input.problems) {
    if (p.level === "error") items.push({ kind: "config", urgency: 25, title: "The team's config has a problem", why: p.message, href: "/config" });
  }

  const disk = diskAttention(input);
  if (disk) items.push(disk);

  return items.sort((a, b) => a.urgency - b.urgency || (b.at ? ms(b.at) : 0) - (a.at ? ms(a.at) : 0));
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
  /** Well past its schedule: `nextRun` is what the config promises, not what the timer will do. */
  overdue: boolean;
  log?: LogRecord;
  /** API-equivalent cost over the last 7 days. */
  costWeek: number;
}

/** What a finished session did, in words. */
export function didPhrase(s: Session): string {
  const r = s.result;
  switch (r.kind) {
    case "opened":
      return `opened #${r.pr}`;
    case "updated":
      return `pushed changes to #${r.pr}`;
    case "reviewed":
      if (r.verdict === "approve") return `approved #${r.pr}`;
      if (r.verdict === "reject") return `rejected #${r.pr}`;
      return r.verdict === "changes" ? `asked for changes on #${r.pr}` : `gave a peer review on #${r.pr}`;
    case "noop":
      return "found nothing to do";
    case "blocked":
      return "got blocked";
    case "none":
      return "ended without a result";
  }
}

/**
 * The sessions still running: no end line, started less than the session
 * time limit ago, in a run no later run has superseded. Runs hold the
 * project's lock for their whole length, so once a later run has started a
 * session, an earlier run's open session was left by a killed orchestrator.
 * (A later run with no sessions may be one that gave up waiting for the lock,
 * so it supersedes nothing.)
 */
function liveSessions(input: OverviewInput): Set<Session> {
  const now = input.now.getTime();
  const timeout = durationMs(input.config.limits.runTimeout);
  const withSessions = input.runs.filter((r) => r.sessions.length);
  const newest = Math.max(...withSessions.map((r) => ms(r.startedAt)));
  const live = new Set<Session>();
  for (const run of withSessions) {
    if (ms(run.startedAt) < newest) continue;
    for (const s of run.sessions) {
      if (s.endedAt === undefined && s.result.kind === "none" && now - ms(s.startedAt) < timeout) live.add(s);
    }
  }
  return live;
}

/**
 * The id of the run going on now, between sessions included, or null. Runs
 * hold the project's lock, so only the newest can be live; it is until it
 * logs `done` or a fatal error, or has been silent past the session limit
 * (its orchestrator was killed).
 */
export function liveRunId(config: Config, runs: readonly Run[], now: Date): string | null {
  const held = runs.filter((r) => !r.events.some((e) => e.kind === "lock-skip"));
  if (!held.length) return null;
  const run = held.reduce((a, b) => (ms(b.startedAt) > ms(a.startedAt) ? b : a));
  if (run.events.some((e) => e.kind === "fatal" || (e.kind === "other" && e.text === "done"))) return null;
  const last = Math.max(ms(run.startedAt), ...run.events.map((e) => ms(e.at)), ...run.sessions.map((s) => ms(s.endedAt ?? s.startedAt)));
  return now.getTime() - last < durationMs(config.limits.runTimeout) ? run.id : null;
}

/** A run with a session still going, for "Running now". */
export interface CurrentRun {
  runId: string;
  href: string;
  /** What the run is, in words: `backend's work run`, `the review run`. */
  what: string;
  startedAt: string;
  /** The sessions still going (one, unless the log is unusual). */
  live: {
    role: string | null;
    agent: string;
    model: string;
    /** `answering review on #5`. */
    doing: string;
    startedAt: string;
    href: string;
    /** The session time limit, in milliseconds: a session is stopped once it has run this long. */
    limitMs: number;
  }[];
  /** The run's sessions that have ended, oldest first. */
  done: { role: string | null; agent: string; text: string; at: string; href: string; failed: boolean }[];
  /** API-equivalent cost of the ended sessions so far. */
  costUsd: number;
}

/** A run's command in words: `work-backend` → `backend's work run`, `review` → `the review run`. */
export function runWords(command: string): string {
  const m = /^work-(.+)$/.exec(command);
  return m ? `${m[1]}'s work run` : `the ${command} run`;
}

/** The runs going on right now, newest first. Empty when nothing is running. */
export function currentRuns(input: OverviewInput): CurrentRun[] {
  const live = liveSessions(input);
  const limitMs = durationMs(input.config.limits.runTimeout);
  const out: CurrentRun[] = [];
  for (const run of input.runs) {
    if (!run.sessions.some((s) => live.has(s))) continue;
    const ref = (s: Session): Ref => ({ runId: run.id, session: s, role: agentToRole(input.config, s.agent) });
    const ended = run.sessions.filter((s) => s.endedAt !== undefined);
    out.push({
      runId: run.id,
      href: `/runs/${run.id}`,
      what: runWords(run.command),
      startedAt: run.startedAt,
      live: run.sessions
        .filter((s) => live.has(s))
        .map((s) => ({
          role: ref(s).role,
          agent: s.agent,
          model: modelName(s.model),
          doing: taskPhrase(s.task),
          startedAt: s.startedAt,
          href: sessionHref(ref(s)),
          limitMs,
        })),
      done: ended.map((s) => ({ role: ref(s).role, agent: s.agent, text: didPhrase(s), at: s.endedAt!, href: sessionHref(ref(s)), failed: failed(s) })),
      costUsd: ended.reduce((a, s) => a + (s.costUsd ?? 0), 0),
    });
  }
  return out.sort((a, b) => ms(b.startedAt) - ms(a.startedAt));
}

/** One card per role, in config order. */
export function agentCards(input: OverviewInput): AgentCard[] {
  const { config } = input;
  const now = input.now.getTime();
  const all = sessions(input);
  const statuses = input.gh?.statuses ?? [];
  const running = liveSessions(input);

  return Object.entries(config.roles).map(([name, r]) => {
    const mine = all.filter((x) => x.role === name);
    const live = mine.find((x) => running.has(x.session));
    const lastEnded = mine.find((x) => x.session.endedAt !== undefined);
    const expr = config.schedule[name];
    const card: AgentCard = {
      role: name,
      title: r.title ?? name,
      kind: r.kind,
      model: modelName(r.model),
      health: "ok",
      status: "Idle",
      nextRun: expr ? nextRun(expr, input.now) : null,
      overdue: overdue(input, name) !== null,
      costWeek: mine.filter((x) => now - ms(x.session.startedAt) < WEEK_MS).reduce((a, x) => a + (x.session.costUsd ?? 0), 0),
    };
    if (expr) card.schedule = describeCron(expr);
    const log = input.gh?.logs[name];
    if (log) card.log = log;
    if (lastEnded) card.last = { text: didPhrase(lastEnded.session), at: lastEnded.session.endedAt!, href: sessionHref(lastEnded) };
    else if (mine[0] && mine[0] !== live) {
      card.last = { text: "started a session that never finished", at: mine[0].session.startedAt, href: sessionHref(mine[0]) };
    }

    const set = (status: string, health: Health, pr?: number) => {
      card.status = status;
      card.health = health;
      if (pr !== undefined) card.statusPr = pr;
    };

    if (r.kind === "reviewer") {
      const queue = statuses.filter((s) => s.state === "needs-review").length;
      if (live) set(`Working now: ${taskPhrase(live.session.task)}`, "ok");
      else if (queue) set(`${queue} PR${queue === 1 ? "" : "s"} waiting for review`, "ok");
      else set("Nothing to review", "ok");
      return card;
    }

    const prs = statuses.filter((s) => s.role === name);
    const pick = (...states: string[]) => prs.find((p) => states.includes(p.state));
    const blocked = blockedReason(input, name, mine);
    const gap = overdue(input, name);
    let p;
    if (live) set(`Working now: ${taskPhrase(live.session.task)}`, "ok");
    else if (blocked) set(`Blocked: ${blocked.text}`, "problem");
    else if (gap !== null) set(`Hasn't run for ${duration(gap)}`, "problem");
    else if ((p = pick("needs-human", "approved"))) set(`Waiting for you on #${p.number}`, "attention", p.number);
    else if ((p = pick("changes"))) set(`Revising #${p.number} after review`, "ok", p.number);
    else if ((p = pick("needs-review", "untracked"))) set(`Waiting for review on #${p.number}`, "ok", p.number);
    else if ((p = pick("draft"))) set(`Has a draft open, #${p.number}`, "ok", p.number);
    else set("Idle, nothing open", "ok");
    if (card.health === "ok" && lastEnded && failed(lastEnded.session)) card.health = "attention";
    return card;
  });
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
  const { config } = input;
  const from = since.getTime();
  const titles = new Map<number, string>();
  for (const s of input.gh?.statuses ?? []) titles.set(s.number, s.title);
  for (const c of input.gh?.closed ?? []) titles.set(c.number, c.title);
  const withTitle = (text: string, pr: number | undefined) => (pr !== undefined && titles.has(pr) ? `${text}: ${titles.get(pr)}` : text);
  const owners = prOwners(config, input.runs, input.gh?.statuses ?? []);
  const out: FeedItem[] = [];

  for (const x of sessions(input)) {
    const s = x.session;
    if (s.endedAt === undefined || ms(s.endedAt) < from) continue;
    const r = s.result;
    let kind: FeedItem["kind"] | null = null;
    if (r.kind === "opened" || r.kind === "updated" || r.kind === "blocked") kind = r.kind;
    // A peer review has no verdict: input to the reviewer, not news.
    else if (r.kind === "reviewed" && r.verdict) kind = r.verdict === "approve" ? "approved" : r.verdict === "reject" ? "closed" : "changes";
    if (!kind) continue;
    const text = kind === "blocked" ? `got blocked: ${oneLine(r.reason || "no reason given", 140)}` : withTitle(didPhrase(s), r.pr);
    const item: FeedItem = { at: s.endedAt, kind, text, href: r.pr !== undefined ? prUrl(config, r.pr) : sessionHref(x) };
    if (x.role) item.role = x.role;
    out.push(item);
  }

  for (const run of input.runs) {
    for (const e of run.events) {
      if ((e.kind !== "flagged" && e.kind !== "escalated") || e.pr === undefined || ms(e.at) < from) continue;
      const verb = e.kind === "flagged" ? "sent" : "escalated";
      const item: FeedItem = { at: e.at, kind: e.kind, text: `${verb} #${e.pr} to you: ${reasonPhrases(e.text).join("; ")}`, href: prUrl(config, e.pr) };
      const owner = owners.get(e.pr);
      if (owner) item.role = owner;
      out.push(item);
    }
  }

  for (const c of input.gh?.closed ?? []) {
    if (ms(c.closedAt) < from) continue;
    out.push({
      at: c.closedAt,
      kind: c.merged ? "merged" : "closed",
      role: c.role,
      text: `#${c.number} ${c.merged ? "merged" : "closed without merging"}: ${c.title}`,
      href: c.url,
    });
  }

  return out.sort((a, b) => ms(b.at) - ms(a.at));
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

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "How is this agent doing, and what should I change?" for one role. */
export function roleReport(input: OverviewInput, role: string): { summary: WeekSummary; insights: Insight[] } {
  const { config } = input;
  const since = new Date(input.now.getTime() - WEEK_MS);
  const runs = input.runs.filter((r) => ms(r.startedAt) >= since.getTime());
  const statuses = input.gh?.statuses ?? [];
  const st = roleStats(config, runs, { statuses }).get(role);
  const owners = prOwners(config, input.runs, statuses);
  const edit = `/roles/${encodeURIComponent(role)}/edit`;

  const mineSessions = runs.flatMap((r) => r.sessions).filter((s) => agentToRole(config, s.agent) === role);
  const prs = new Set<number>();
  const opened = new Set<number>();
  for (const s of mineSessions) {
    if (s.result.pr !== undefined && (s.result.kind === "opened" || s.result.kind === "updated")) prs.add(s.result.pr);
    if (s.result.kind === "opened" && s.result.pr !== undefined) opened.add(s.result.pr);
  }
  for (const sig of st?.prSignals ?? []) prs.add(sig.pr);

  const rounds = new Map<number, number>();
  for (const s of runs.flatMap((r) => r.sessions)) {
    const r = s.result;
    if (r.kind === "reviewed" && r.verdict && r.pr !== undefined && owners.get(r.pr) === role) rounds.set(r.pr, (rounds.get(r.pr) ?? 0) + 1);
  }
  const totalRounds = [...rounds.values()].reduce((a, b) => a + b, 0);
  const summary: WeekSummary = {
    opened: opened.size,
    merged: (input.gh?.closed ?? []).filter((c) => c.role === role && c.merged && ms(c.closedAt) >= since.getTime()).length,
    prs: prs.size,
    roundsPerPr: rounds.size ? Math.round((totalRounds / rounds.size) * 10) / 10 : null,
    blocked: st?.blocked.length ?? 0,
    failed: st?.failed.length ?? 0,
  };

  const insights: Insight[] = [];
  if (!st) return { summary, insights };

  // Out of lane: the PRs the reviewer judged outside its lane.
  const flagged = outOfLanePrs(st.prSignals);
  if (flagged.length && (flagged.length >= 2 || flagged.length / Math.max(1, prs.size) >= 0.3)) {
    insights.push({
      kind: "out-of-lane",
      text: `The reviewer judged ${flagged.length} of its ${plural(Math.max(prs.size, flagged.length), "PR")} this week outside its lane.`,
      advice: "Say more plainly in its lane what it owns and where the edges are, or tell it to file an issue for the owning role instead.",
      action: { label: "Edit lane", href: edit },
      detail: flagged.map((n) => `#${n}`),
    });
  }

  const changed = new Set(st.prSignals.filter((s) => s.kind === "changes").map((s) => s.pr));
  if (changed.size && changed.size / Math.max(1, rounds.size) >= 0.5) {
    insights.push({
      kind: "changes",
      text: `The reviewer asked for changes on ${changed.size} of its ${plural(rounds.size, "reviewed PR")}, ${summary.roundsPerPr} rounds each on average.`,
      advice: "Read what the reviewer keeps asking for, and say it in the prompt so the first round gets it right.",
      action: { label: "Edit prompt", href: edit },
      detail: [...rounds].map(([n, k]) => `#${n}: ${plural(k, "round")}`),
    });
  }

  const capped = st.prSignals.filter((s) => s.kind === "escalated" && /review rounds/.test(s.reason));
  if (capped.length) {
    const last = capped.at(-1)!;
    insights.push({
      kind: "round-cap",
      text: `${plural(new Set(capped.map((s) => s.pr)).size, "PR")} hit the review-round cap.`,
      advice: "The agent and the reviewer could not agree. Read the thread, decide, and put the decision in the prompt.",
      action: { label: `Open #${last.pr}`, href: prUrl(config, last.pr) },
      detail: capped.map((s) => `#${s.pr}: ${s.reason}`),
    });
  }

  if (st.blocked.length) {
    insights.push({
      kind: "blocked",
      text: `It was blocked ${plural(st.blocked.length, "time")} this week.`,
      advice: "If it keeps needing the same thing, give it that in the prompt or the environment.",
      action: { label: "Edit prompt", href: edit },
      detail: st.blocked.map((b) => b.session.result.reason || "no reason given"),
    });
  }

  if (st.failed.length >= 2) {
    const budget = config.roles[role]?.budgetUsd;
    insights.push({
      kind: "failed",
      text: `${plural(st.failed.length, "session")} ended without a result: a timeout, a crash or the budget cap.`,
      advice: budget !== undefined ? `Check the transcripts. If they ran out of budget, raise it from ${usd(budget)}.` : "Check the transcripts for what stopped them.",
      action: { label: "Edit role", href: edit },
      detail: st.failed.map((f) => `${f.runId}: ${f.session.task} (exit ${f.session.exit ?? "?"})`),
    });
  }

  return { summary, insights };
}

/** `crew check` findings, split into what needs fixing and a quiet note. */
export interface ConfigNotes {
  errors: Problem[];
  warnings: Problem[];
  /** e.g. `2 gates name paths that don't exist yet`; absent when there are none. */
  note?: string;
}

/** Split check problems: errors stay loud; "matches no file" warnings fold into one note. */
export function configNotes(problems: readonly Problem[]): ConfigNotes {
  const errors = problems.filter((p) => p.level === "error");
  const warnings = problems.filter((p) => p.level === "warning");
  const gates = new Set<string>();
  for (const w of warnings) {
    const m = /^gate (\S+): path .* matches no file$/.exec(w.message);
    if (m) gates.add(m[1]!);
  }
  const out: ConfigNotes = { errors, warnings };
  if (gates.size) out.note = `${plural(gates.size, "gate")} ${gates.size === 1 ? "names" : "name"} paths that don't exist yet`;
  return out;
}
