/**
 * The two pages built around the manager's questions.
 *
 * Home answers, in order: what needs me right now (and, beside it, what is
 * running right now), what is each agent doing and is it OK, and what
 * happened since I last looked. The role page answers
 * "how is this agent doing, and what should I change?", with config and the
 * full prompt after that. Everything else is a drill-down link away.
 */
import type { Config, PromptFile } from "../config.js";
import type { PrStatus } from "../status.js";
import type { LogRecord } from "./ghdata.js";
import { describeCron, duration, modelName, relTime, stateWords } from "./humanize.js";
import { html, type SafeHtml } from "./html.js";
import type { AgentCard, AttentionItem, AttentionKind, ConfigNotes, CurrentRun, FeedItem, Insight, WeekSummary } from "./overview.js";
import type { SessionRef } from "./stats.js";
import { freshness, inlineText, prLink, resultTag, runLink, usd, when, type GhState } from "./ui.js";

const KIND_LABEL: Record<AttentionKind, string> = {
  question: "Needs your answer",
  "sign-off": "Waiting for your sign-off",
  blocked: "Agent blocked",
  config: "Config problem",
  merge: "Ready to merge",
  stale: "Not running",
  failed: "Runs failing",
  spend: "Spending more than usual",
  disk: "Disk space",
};

const HEALTH_LABEL = { ok: "doing fine", attention: "waiting for you", problem: "needs a look" } as const;

/** Inputs for {@link homePage}. */
export interface HomeData {
  config: Config;
  now: Date;
  attention: AttentionItem[];
  /** The runs going on now, newest first. */
  running: CurrentRun[];
  cards: AgentCard[];
  feed: FeedItem[];
  /** The start of the feed: the end of the last visit, or null for "the last 24 hours". */
  since: Date | null;
  notes: ConfigNotes;
  gh: GhState;
}

function attentionList(config: Config, items: readonly AttentionItem[], now: Date): SafeHtml {
  if (!items.length) {
    return html`<section class="needs calm" aria-labelledby="needs-h"><h1 id="needs-h">Nothing needs you.</h1>
<p class="lede">No questions, sign-offs or stuck agents. The team is working on its own.</p></section>`;
  }
  const n = items.length;
  return html`<section class="needs" aria-labelledby="needs-h"><h1 id="needs-h">${n === 1 ? "One thing needs you" : `${n} things need you`}</h1>
<ol class="actions">${items.map(
    (i) => html`<li class="action k-${i.kind}">
<p class="kind">${KIND_LABEL[i.kind]}${i.at ? html`, ${when(i.at, now)}` : ""}</p>
<a class="act" href="${i.href}"${i.href.startsWith("http") ? html` rel="noreferrer"` : ""}>${i.title}</a>
<p class="why">${inlineText(config, i.why)}</p>
${i.detail ? html`<details><summary>More</summary><p>${i.detail}</p></details>` : ""}
</li>`,
  )}</ol></section>`;
}

const roleOrAgent = (role: string | null, agent: string) =>
  role ? html`<a href="/roles/${encodeURIComponent(role)}">${role}</a>` : agent;

function currentRun(config: Config, r: CurrentRun, now: Date): SafeHtml {
  return html`<article class="run-now">
<p class="what"><a href="${r.href}">${r.what}</a>, started ${when(r.startedAt, now)}</p>
${r.live.map((s) => {
    const elapsed = now.getTime() - Date.parse(s.startedAt);
    const late = elapsed > 0.8 * s.limitMs;
    return html`<p class="doing"><span class="pulse" aria-hidden="true"></span>${roleOrAgent(s.role, s.agent)} is ${inlineText(config, s.doing)}</p>
<p class="meta${late ? " late" : ""}">${s.model}, ${duration(elapsed)} in, of a ${duration(s.limitMs)} limit. <a href="${s.href}">${s.href === r.href ? "The run so far" : "Transcript so far"}</a></p>`;
  })}
${r.done.length ? html`<ol class="so-far">${r.done.map(
    (d) => html`<li${d.failed ? html` class="bad"` : ""}>${roleOrAgent(d.role, d.agent)} ${inlineText(config, d.text)} <a class="quiet" href="${d.href}">${when(d.at, now)}</a></li>`,
  )}</ol>` : ""}
${r.costUsd ? html`<p class="cost">${usd(r.costUsd)} so far</p>` : ""}
</article>`;
}

/** The next scheduled run, ignoring agents whose timers are not keeping their schedule. */
function nextUp(cards: readonly AgentCard[]): AgentCard | null {
  const due = cards.filter((c) => c.nextRun && !c.overdue).sort((a, b) => a.nextRun!.getTime() - b.nextRun!.getTime());
  return due[0] ?? null;
}

function runningNow(config: Config, runs: readonly CurrentRun[], cards: readonly AgentCard[], now: Date): SafeHtml {
  const next = nextUp(cards);
  return html`<section class="running" aria-labelledby="running-h"><h2 id="running-h">Running now</h2>
${runs.length ? runs.map((r) => currentRun(config, r, now)) : html`<p class="idle">Nothing is running.</p>`}
${next
    ? html`<p class="quiet next">Next: <a href="/roles/${encodeURIComponent(next.role)}">${next.role}</a> <time datetime="${next.nextRun!.toISOString()}" title="${next.schedule ?? ""}">${relTime(next.nextRun!, now)}</time>.</p>`
    : runs.length ? "" : html`<p class="quiet next">No runs are scheduled.</p>`}
</section>`;
}

/** Inputs for {@link projectsPage}: one per project, as the server summarised it. */
export interface ProjectListing {
  name: string;
  href: string;
  project?: string;
  running: CurrentRun[];
  error?: string;
}

/** `/` on a server of several projects: each project, and what it is running now. A whole document. */
export function projectsPage(list: readonly ProjectListing[], now: Date, refreshSeconds: number): SafeHtml {
  const row = (p: ProjectListing) => {
    const live = p.running.flatMap((r) => r.live);
    return html`<li class="project">
<h2><a href="${p.href}">${p.project ?? p.name}</a>${p.project && p.project !== p.name ? html` <span class="sub">${p.name}</span>` : ""}</h2>
${p.error
      ? html`<p class="bad">${p.error}</p>`
      : live.length
        ? live.map((s) => html`<p class="doing"><span class="pulse" aria-hidden="true"></span>${s.role ?? s.agent} is ${s.doing}, started ${when(s.startedAt, now)}</p>`)
        : html`<p class="quiet">Nothing running.</p>`}
</li>`;
  };
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="${refreshSeconds}">
<title>Projects – crew</title><link rel="stylesheet" href="/static/style.css"><link rel="icon" type="image/svg+xml" href="/static/crew.svg"></head>
<body><header class="top"><a class="brand" href="/"><img class="mark" src="/static/crew.svg" alt="" width="24" height="24">crew<span> projects</span></a></header>
<main><h1>Projects</h1><ul class="projects">${list.map(row)}</ul></main>
<footer class="foot"><p>This page reloads itself every minute.</p></footer></body></html>
`;
}

/** An agent's own log entry, in its own voice. */
function logEntry(config: Config, log: LogRecord, now: Date, full = false): SafeHtml {
  const cut = (s: string, n: number) => (full || s.length <= n ? s : `${s.slice(0, n).trimEnd()}…`);
  const blocked = log.blocked && !/^(nothing|none|no\b|n\/a|-+$)/i.test(log.blocked.trim());
  return html`<blockquote class="log" cite="${log.url}">
${log.done ? html`<p><span class="lbl">Done</span> ${inlineText(config, cut(log.done, 260))}</p>` : ""}
${log.next ? html`<p><span class="lbl">Next</span> ${inlineText(config, cut(log.next, 200))}</p>` : ""}
${blocked ? html`<p class="blocked"><span class="lbl">Blocked</span> ${inlineText(config, cut(log.blocked!, 200))}</p>` : ""}
<footer><a href="${log.url}" rel="noreferrer">Log entry</a>, ${when(log.at, now)}</footer>
</blockquote>`;
}

function agentCard(config: Config, c: AgentCard, now: Date): SafeHtml {
  const next = c.overdue
    ? html`It should run ${c.schedule}`
    : c.nextRun
    ? html`Next run ${html`<time datetime="${c.nextRun.toISOString()}" title="${c.schedule ?? ""}">${relTime(c.nextRun, now)}</time>`}, ${c.schedule}`
    : c.kind === "reviewer"
      ? "Runs whenever an author's run ends"
      : "Not scheduled";
  return html`<article class="agent h-${c.health}">
<h3><span class="dot" role="img" aria-label="${HEALTH_LABEL[c.health]}"></span><a href="/roles/${encodeURIComponent(c.role)}">${c.role}</a>
<span class="sub">${c.model}${c.kind === "reviewer" ? ", reviewer" : ""}</span></h3>
<p class="status">${c.statusPr !== undefined ? html`${c.status.replace(`#${c.statusPr}`, "")}${prLink(config, c.statusPr)}` : c.status}</p>
<p class="meta">${c.last ? html`Last ${c.last.text}, <a href="${c.last.href}">${when(c.last.at, now)}</a>.` : "No runs on record."} ${next}.</p>
${c.log ? logEntry(config, c.log, now) : ""}
<p class="cost">${usd(c.costWeek)} this week</p>
</article>`;
}

const FEED_VERB: Record<FeedItem["kind"], string> = {
  opened: "opened",
  updated: "updated",
  approved: "approved",
  changes: "changes asked",
  blocked: "blocked",
  escalated: "escalated",
  flagged: "sent to you",
  merged: "merged",
  closed: "closed",
};

function feedList(items: readonly FeedItem[], since: Date | null, now: Date): SafeHtml {
  const heading = since ? html`Since your last visit, ${when(since, now)}` : "In the last 24 hours";
  const row = (f: FeedItem) =>
    html`<li class="f-${f.kind}"><span class="when">${when(f.at, now)}</span><span class="who">${f.role ?? ""}</span><a href="${f.href}"${f.href.startsWith("http") ? html` rel="noreferrer"` : ""}>${f.text}</a></li>`;
  const first = items.slice(0, 12);
  const rest = items.slice(12);
  return html`<section class="feed" aria-labelledby="feed-h"><h2 id="feed-h">${heading}</h2>
${items.length ? html`<ul class="events">${first.map(row)}</ul>${rest.length ? html`<details><summary>${rest.length} earlier</summary><ul class="events">${rest.map(row)}</ul></details>` : ""}` : html`<p class="quiet">Nothing happened. Runs that found nothing to do are left out.</p>`}
<p class="more"><a href="/runs">Every run</a></p></section>`;
}

/** `/`: what needs the manager, the team, and what changed. */
export function homePage(d: HomeData): SafeHtml {
  return html`${freshness(d.gh, d.now) ?? ""}
<div class="home-top">${attentionList(d.config, d.attention, d.now)}
${runningNow(d.config, d.running, d.cards, d.now)}</div>
<section class="team" aria-labelledby="team-h"><h2 id="team-h">The team</h2>
<div class="agents">${d.cards.map((c) => agentCard(d.config, c, d.now))}</div></section>
${feedList(d.feed, d.since, d.now)}
<section class="elsewhere"><h2>Look closer</h2><ul>
<li><a href="/prs">Pull requests</a>: every open agent PR and where it is in review.</li>
<li><a href="/runs">Runs</a>: what each session was asked, what it did, and its transcript.</li>
<li><a href="/lanes">Lanes</a>: what each agent owns, and the gates.</li>
<li><a href="/config">Config</a>: models, budgets, schedules and limits.${d.notes.note ? html` <span class="quiet">${d.notes.note}.</span>` : ""}</li>
</ul></section>`;
}

// ---------------------------------------------------------------- role page

/** One part of a role's effective prompt, with its text at the ref. */
export interface PromptPart extends PromptFile {
  text: string | null;
}

/** Inputs for {@link rolePage}. */
export interface RoleData {
  config: Config;
  name: string;
  now: Date;
  card: AgentCard;
  summary: WeekSummary;
  insights: Insight[];
  prompt: PromptPart[];
  prs: PrStatus[];
  recent: SessionRef[];
}

function weekSentence(s: WeekSummary, kind: "author" | "reviewer"): string {
  if (kind === "reviewer") return "";
  const parts: string[] = [];
  if (!s.prs) return "It hasn't worked on a pull request this week.";
  parts.push(`It worked on ${s.prs} pull request${s.prs === 1 ? "" : "s"} this week, opened ${s.opened} and got ${s.merged} merged.`);
  if (s.roundsPerPr !== null) parts.push(`Reviews took ${s.roundsPerPr} round${s.roundsPerPr === 1 ? "" : "s"} per PR.`);
  if (s.blocked) parts.push(`It was blocked ${s.blocked === 1 ? "once" : `${s.blocked} times`}.`);
  if (s.failed) parts.push(`${s.failed} session${s.failed === 1 ? "" : "s"} ended without a result.`);
  return parts.join(" ");
}

function insightBlock(config: Config, i: Insight): SafeHtml {
  return html`<li class="insight">
<p class="finding">${inlineText(config, i.text)}</p>
<p class="advice">${i.advice}${i.action ? html` <a class="button" href="${i.action.href}"${i.action.href.startsWith("http") ? html` rel="noreferrer"` : ""}>${i.action.label}</a>` : ""}</p>
${i.detail.length ? html`<details><summary>The evidence (${i.detail.length})</summary><ul class="evidence">${i.detail.slice(0, 60).map((x) => html`<li><code>${x}</code></li>`)}</ul></details>` : ""}
</li>`;
}

const PART_LABEL = { preamble: "Shared rules, read by every agent", authorPreamble: "Shared author rules", role: "Its own prompt" } as const;

/** `/roles/<name>`: how this agent is doing, what to change, then config and prompt. */
export function rolePage(d: RoleData): SafeHtml {
  const r = d.config.roles[d.name]!;
  const c = d.card;
  const edit = `/roles/${encodeURIComponent(d.name)}/edit`;
  const sched = d.config.schedule[d.name];
  return html`<section class="role-head h-${c.health}">
<h1><span class="dot" role="img" aria-label="${HEALTH_LABEL[c.health]}"></span>${d.name}</h1>
<p class="sub">${r.title ?? d.name}, ${modelName(r.model)}${sched ? `, runs ${describeCron(sched)}` : ""}</p>
<p class="status">${c.status}</p>
<p class="lede">${weekSentence(d.summary, r.kind)}</p>
</section>

<section aria-labelledby="change-h"><h2 id="change-h">What to change</h2>
${d.insights.length ? html`<ul class="insights">${d.insights.map((i) => insightBlock(d.config, i))}</ul>` : html`<p class="quiet">Nothing to fix from this week. <a href="${edit}">Edit the role anyway</a></p>`}
</section>

${c.log ? html`<section aria-labelledby="log-h"><h2 id="log-h">Its latest log entry</h2>${logEntry(d.config, c.log, d.now, true)}</section>` : ""}

${r.kind === "author" ? html`<section aria-labelledby="prs-h"><h2 id="prs-h">Its open pull requests</h2>${
    d.prs.length
      ? html`<ul class="plain">${d.prs.map((p) => html`<li>${prLink(d.config, p.number)} ${p.title} <span class="quiet">${stateWords(p.state)}, round ${p.rounds} of ${d.config.limits.roundsPerCycle}</span></li>`)}</ul>`
      : html`<p class="quiet">None open.</p>`
  }</section>` : ""}

<section aria-labelledby="recent-h"><h2 id="recent-h">Recent sessions</h2>
<details><summary>${d.recent.length} session${d.recent.length === 1 ? "" : "s"} this week, ${usd(c.costWeek)} API-equivalent</summary>
<table><thead><tr><th>When</th><th>Asked to</th><th>Result</th><th>Cost</th></tr></thead><tbody>${d.recent.slice(0, 40).map(
    (x) => html`<tr><td>${runLink(x.runId, when(x.session.startedAt, d.now))}</td><td>${x.session.task}</td><td>${resultTag(x.session.result)}</td>
<td class="num">${x.session.costUsd !== undefined ? usd(x.session.costUsd) : ""}</td></tr>`,
  )}</tbody></table></details></section>

<section aria-labelledby="prompt-h"><h2 id="prompt-h">Prompt</h2>
<p class="quiet">What a session of this agent is told, in order. <a href="${edit}">Edit its prompt</a></p>
${d.prompt.map(
    (p) => html`<details class="prompt-part"><summary>${PART_LABEL[p.part]} <code>${p.path}</code>${p.text !== null ? html` <span class="quiet">${p.text.split("\n").length} lines</span>` : ""}</summary>
${p.text === null ? html`<p class="notice bad">Not found at the ref.</p>` : html`<pre class="prompt">${p.text}</pre>`}</details>`,
  )}
</section>

<section aria-labelledby="config-h"><h2 id="config-h">Config</h2>
<details><summary>Model, budget, schedule and lane</summary><dl>
<dt>Model</dt><dd><code>${r.model}</code></dd>
<dt>Budget</dt><dd>${r.budgetUsd !== undefined ? `${usd(r.budgetUsd)} per session` : "no cap"}</dd>
<dt>Schedule</dt><dd>${sched ? html`${describeCron(sched)} <code>${sched}</code>` : "none"}</dd>
${r.kind === "author" ? html`<dt>Lane</dt><dd class="prose">${r.lane}</dd>` : ""}
</dl><p><a class="button" href="${edit}">Edit role and prompt</a></p></details></section>`;
}
