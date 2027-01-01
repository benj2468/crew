/**
 * The drill-down pages: config, lanes, the PR pipeline, runs and
 * transcripts, the editor and proposals. Home and the role page, which lead,
 * are in `home.ts`.
 *
 * Every function builds markup only through `html`, so text from prompts,
 * transcripts, logs and GitHub is escaped wherever it lands. No page carries
 * a script.
 */
import { showPath } from "../check.js";
import type { Config, RepoPath } from "../config.js";
import type { Marker } from "../markers.js";
import type { LoopState, PrStatus } from "../status.js";
import { unifiedDiff } from "./diff.js";
import type { RoleEdit } from "./edit.js";
import { describeCron, modelName, reasonPhrases, stateWords, taskPhrase } from "./humanize.js";
import { html, type HtmlValue, type SafeHtml } from "./html.js";
import type { LanesView } from "./lanesview.js";
import type { ConfigNotes } from "./overview.js";
import type { EditPreview } from "./preview.js";
import type { Proposal, RecordedCall, Submitted } from "./proposal.js";
import { RESULT_KINDS, type Run, type RunDetail, type Session } from "./runs.js";
import { runStory, stepWords, type OwnTurn, type Thread } from "./runstory.js";
import { prOwners } from "./stats.js";
import type { Transcript } from "./transcript.js";
import { fmtTime, freshness, prLink, problemList, resultTag, roleLink, runLink, usd, when, type GhState } from "./ui.js";

// ---------------------------------------------------------------- config

/** Inputs for {@link configPage}. */
export interface ConfigData {
  config: Config;
  notes: ConfigNotes;
}

/** `/config`: every role's settings, the limits, gates and the check's findings. */
export function configPage(d: ConfigData): SafeHtml {
  const c = d.config;
  const commands = Object.entries(c.schedule).filter(([k]) => !(k in c.roles));
  return html`<h1>Config</h1>
<p class="lede">The team's settings, read from the control repo's default branch. Changes go through a pull request: edit a role from its page.</p>
${d.notes.errors.length ? html`<section><h2>Problems to fix</h2>${problemList(d.notes.errors)}</section>` : ""}
<section><h2>Roles</h2><table><thead><tr><th>Role</th><th>Model</th><th>Budget per session</th><th>Schedule</th><th></th></tr></thead><tbody>${Object.entries(
    c.roles,
  ).map(
    ([name, r]) => html`<tr><td>${roleLink(name)}<div class="quiet">${r.title ?? ""}${r.kind === "reviewer" ? " (reviewer)" : ""}</div></td>
<td>${modelName(r.model)} <span class="quiet"><code>${r.model}</code></span></td><td class="num">${r.budgetUsd !== undefined ? usd(r.budgetUsd) : "no cap"}</td>
<td>${c.schedule[name] ? html`${describeCron(c.schedule[name]!)} <span class="quiet"><code>${c.schedule[name]}</code></span>` : html`<span class="quiet">not scheduled</span>`}</td>
<td><a href="/roles/${encodeURIComponent(name)}/edit">Edit</a></td></tr>`,
  )}</tbody></table><p><a class="button" href="/roles/new">Add a role</a></p></section>
<section class="cols"><div><h2>Limits</h2><dl>
<dt>Open PRs per agent</dt><dd>${c.limits.wipPerRole}</dd><dt>Review rounds per cycle</dt><dd>${c.limits.roundsPerCycle}</dd>
<dt>Restarts per cycle</dt><dd>${c.limits.restartsPerCycle}</dd><dt>Session time limit</dt><dd>${c.limits.runTimeout}</dd></dl></div>
<div><h2>Orchestrator</h2><dl>${commands.map(([k, v]) => html`<dt>${k}</dt><dd>${describeCron(v)}</dd>`)}</dl></div>
<div><h2>People</h2><dl><dt>Humans</dt><dd>${c.humans.join(", ")}</dd><dt>Agents post as</dt><dd>${c.agentLogins.join(", ") || "the humans' accounts"}</dd>
<dt>GitHub</dt><dd>${c.github.app ? `the ${c.github.app} App` : "the operator's gh login"}</dd><dt>Claude usage</dt><dd>${c.backend.kind}</dd></dl></div></section>
<section><h2>Gates</h2><p class="quiet">An approved PR that touches these goes to a human, whoever wrote it.</p><ul>${c.gates.map(
    (g) => html`<li><b>${g.name}</b>: ${g.paths.map((p) => html`<code>${p}</code> `)}</li>`,
  )}<li><b>Out of lane</b>: any PR the reviewer judges outside its author's <a href="/lanes">lane</a>.</li></ul></section>
${d.notes.warnings.length ? html`<section><h2>Notes from crew check</h2>${d.notes.note ? html`<p>${d.notes.note}.</p>` : ""}<details><summary>All ${d.notes.warnings.length}</summary>${problemList(d.notes.warnings)}</details></section>` : ""}`;
}

// ---------------------------------------------------------------- lanes

function pathList(config: Config, paths: readonly RepoPath[], max = 400): SafeHtml {
  return html`<ul class="paths">${paths.slice(0, max).map((p) => html`<li><code>${showPath(config, p)}</code></li>`)}${
    paths.length > max ? html`<li class="quiet">and ${paths.length - max} more</li>` : ""
  }</ul>`;
}

/** `/lanes`: what each author owns, as the reviewer reads it, and the files each gate covers. */
export function lanesPage(config: Config, v: LanesView): SafeHtml {
  return html`<h1>Lanes</h1>
<p class="lede">What each agent owns, in its own words. The reviewer reads these, judges whether a PR leaves its author's lane, and asks the agents whose lanes it touches for a peer review. A PR it approves as out of lane comes to you, as does one that trips a gate.</p>
<section><h2>Who owns what</h2>${v.lanes.map(
    (l) => html`<div class="lane"><h3>${config.roles[l.role]?.title ?? l.role}</h3><p class="prose">${l.lane}</p>
<p><a href="/roles/${encodeURIComponent(l.role)}/edit">Edit this lane</a></p></div>`,
  )}</section>
<section><h2>Gates</h2><p class="quiet">Of the ${v.total} files at the ref, these send an approved PR to you, whoever wrote it.</p>${v.gates.map(
    (g) => html`<details><summary><b>${g.name}</b>, ${g.files.length} files</summary>${pathList(config, g.files)}</details>`,
  )}</section>`;
}

// ---------------------------------------------------------------- PRs

function verdict(m: Marker | null): string {
  if (!m) return "not reviewed yet";
  const said = { approve: "approved", changes: "changes asked", reject: "rejected" }[m.verdict];
  return `${said} at ${m.sha.slice(0, 7)}${m.notes ? `, ${m.notes} note${m.notes === 1 ? "" : "s"}` : ""}`;
}

const STATE_HELP: Record<LoopState, string> = {
  "needs-human": "The loop has stopped on these until you act.",
  approved: "The reviewer approved these; merging is yours.",
  changes: "The author is answering review. A PR that is no role's waits for whoever opened it to push.",
  "needs-review": "The reviewer picks these up on its next pass.",
  draft: "The reviewer leaves these alone until they are marked ready for review.",
  untracked: "Agent branches the loop has not labelled yet.",
};

/** `/prs`: the review pipeline, grouped by what it waits on. */
export function prsPage(config: Config, gh: GhState, now: Date): SafeHtml {
  const rows = gh.data?.statuses ?? [];
  const order: LoopState[] = ["needs-human", "approved", "changes", "needs-review", "untracked", "draft"];
  return html`<h1>Pull requests</h1>${freshness(gh, now) ?? ""}
${gh.data && !rows.length ? html`<p class="lede">No open agent pull requests.</p>` : ""}
${order.map((state) => {
    const group = rows.filter((r) => r.state === state);
    if (!group.length) return "";
    return html`<section><h2>${stateWords(state)} (${group.length})</h2><p class="quiet">${STATE_HELP[state]}</p>
<table><thead><tr><th>Pull request</th><th>Author</th><th>Review</th><th>Last verdict</th></tr></thead><tbody>${group.map(
      (r: PrStatus) => html`<tr><td>${prLink(config, r.number)} ${r.title}</td><td>${r.role === null ? "no role" : roleLink(r.role)}</td>
<td class="nw">round ${r.rounds} of ${config.limits.roundsPerCycle}${r.restarts ? `, restarted ${r.restarts}×` : ""}</td><td>${verdict(r.lastMarker)}</td></tr>`,
    )}</tbody></table></section>`;
  })}`;
}

// ---------------------------------------------------------------- runs

/** Inputs for {@link runsPage}. */
export interface RunsData {
  config: Config;
  now: Date;
  runs: Run[];
  roleOf: (agent: string) => string | null;
  /** Each PR's author role, from `prOwners`. */
  owners: ReadonlyMap<number, string>;
  /** The run going on now, if any. */
  liveRun: string | null;
  filter: { role?: string; result?: string };
  costByDay: Map<string, Record<string, number>>;
  total: number;
}

/** What telling a run's story needs besides the run. */
interface StoryContext {
  config: Config;
  roleOf: (agent: string) => string | null;
  /** Each PR's author role, where known. */
  owners: ReadonlyMap<number, string>;
  /** The run going on now, if any. */
  liveRun: string | null;
}

/** Where the run left a PR: who has it now. */
function endWords(c: StoryContext, t: Thread): SafeHtml | null {
  const e = t.end;
  if (!e) return null;
  if (e.kind === "human") return html`<b>you</b> <span class="quiet">(${reasonPhrases(e.reason).join("; ")})</span>`;
  if (e.kind === "closed") return html`closed`;
  if (e.kind === "to-review") return html`review pass`;
  const L = c.config.labels;
  if (e.label === L.approved) return html`ready to merge`;
  if (e.label === L.changes) return html`back to <span class="who">${c.owners.get(t.pr) ?? "its author"}</span>`;
  if (e.label === L.needsReview) return html`waiting for review`;
  return null;
}

/** `who did-what`, linked to the session's transcript when it has one. */
function sessionStep(c: StoryContext, runId: string, s: Session, what: HtmlValue): SafeHtml {
  const did = s.endedAt === undefined && runId === c.liveRun ? "is on it now" : what;
  const text = html`<span class="who">${c.roleOf(s.agent) ?? s.agent}</span> ${did}`;
  return s.id ? html`<a href="/runs/${runId}/${s.id}">${text}</a>` : text;
}

/** One PR's hand-offs on one line: `#480 by ml: principal asked for changes → ml pushed changes → …`. */
function threadLine(c: StoryContext, runId: string, t: Thread): SafeHtml {
  const author = c.owners.get(t.pr);
  const end = endWords(c, t);
  return html`<div class="thread"><p class="pr">${prLink(c.config, t.pr)}${author ? html` <span class="quiet">by ${author}</span>` : ""}</p>
<ol class="baton">${t.steps.map((s, i) => {
    const bad = s.endedAt !== undefined && (s.result.kind === "none" || s.result.kind === "blocked");
    return html`<li${bad ? html` class="bad"` : ""}>${sessionStep(c, runId, s, stepWords(t.steps, i))}</li>`;
  })}${end ? html`<li>${end}</li>` : ""}</ol></div>`;
}

/** How the owner's own turn went. */
function ownTurn(c: StoryContext, runId: string, own: OwnTurn, fatal: boolean): SafeHtml {
  switch (own.kind) {
    case "ran":
      if (own.thread) return threadLine(c, runId, own.thread);
      return html`<p class="turn">${sessionStep(c, runId, own.session, stepWords([own.session], 0))}</p>`;
    case "wip-limit":
      return html`<p class="turn quiet">skipped: at its open-PR limit</p>`;
    case "lock-skip":
      return html`<p class="turn quiet">skipped: another run held the lock</p>`;
    case "not-reached":
      if (runId === c.liveRun) return html`<p class="turn quiet">up next, once the pull requests above are done</p>`;
      return html`<p class="turn quiet">${fatal ? "not reached: the run stopped on an error" : "not reached"}</p>`;
  }
}

/** A run as its phases: reviews that were waiting, the owner's own turn, reviews after it. */
function storyBlock(c: StoryContext, run: Run): SafeHtml {
  const st = runStory(run);
  const phase = (title: string, body: HtmlValue) => html`<div class="phase"><p class="phase-name">${title}</p>${body}</div>`;
  const prs = (title: string, ts: Thread[]) => (ts.length ? phase(title, ts.map((t) => threadLine(c, run.id, t))) : "");
  const quiet = !st.own && !st.before.length && !st.other.length;
  return html`<div class="story">${prs(st.own ? "First, the team's open pull requests" : "The team's open pull requests", st.before)}
${st.own ? phase(`${st.owner}'s own work`, ownTurn(c, run.id, st.own, st.fatal)) : ""}
${prs("Then, the team's pull requests again", st.after)}
${st.other.map((s) => html`<p class="turn">${sessionStep(c, run.id, s, stepWords([s], 0))}</p>`)}
${quiet ? html`<p class="turn quiet">${st.fatal ? "stopped on an error" : "no sessions"}</p>` : ""}</div>`;
}

/** Whose turn a run was: `ml's turn`, or what the command was. */
function runTitle(command: string): string {
  const role = /^work-(.+)$/.exec(command)?.[1];
  return role ? `${role}'s turn` : command === "review" ? "Review pass" : command === "sweep" ? "Reviewer's sweep" : command === "retro" ? "Team retro" : command;
}

const RUN_HELP =
  "An agent's turn is its own work, on its schedule. A review pass is the whole team's: it starts by itself when a pull request " +
  "is waiting, and takes each one through review and fixes. Each line follows one pull request; the arrows show who had it next. " +
  "(Older turns also held the team's reviews, before and after the agent's own work.)";

/** `/runs`: cost per day, and every run. */
export function runsPage(d: RunsData): SafeHtml {
  const roles = [...d.costByDay.keys()];
  const days = [...new Set([...d.costByDay.values()].flatMap((m) => Object.keys(m)))].sort().reverse().slice(0, 14);
  const opt = (v: string, cur: string | undefined, label?: string) =>
    html`<option${v === (cur ?? "") ? html` selected` : ""} value="${v}">${label ?? (v || "any")}</option>`;
  return html`<h1>Runs</h1>
<p class="lede">${RUN_HELP}</p>
<form method="get" class="filters"><label>Agent <select name="role">${["", ...Object.keys(d.config.roles)].map((r) => opt(r, d.filter.role))}</select></label>
<label>Result <select name="result">${["", ...RESULT_KINDS].map((r) => opt(r, d.filter.result))}</select></label> <button>Show</button></form>
<p class="quiet">${d.runs.length} of ${d.total} runs${d.runs.length > 200 ? ", the newest 200 shown" : ""}.</p>
<table><thead><tr><th>When</th><th>Run</th><th>What happened</th><th>Cost</th></tr></thead><tbody>${d.runs.slice(0, 200).map((r) => {
    return html`<tr><td class="nw">${runLink(r.id, when(r.startedAt, d.now))}</td><td class="nw">${runTitle(r.command)}${r.id === d.liveRun ? html`<br><span class="quiet">running now</span>` : ""}</td>
<td>${storyBlock(d, r)}</td>
<td class="num">${r.costUsd ? usd(r.costUsd) : ""}</td></tr>`;
  })}</tbody></table>
<details><summary>Cost per agent per day</summary><p class="quiet">API-equivalent estimates, not charges.</p>
<table><thead><tr><th>Day</th>${roles.map((r) => html`<th>${r}</th>`)}<th>Total</th></tr></thead><tbody>${days.map((day) => {
    const vals = roles.map((r) => d.costByDay.get(r)?.[day] ?? 0);
    return html`<tr><td>${day}</td>${vals.map((v) => html`<td class="num">${v ? usd(v) : ""}</td>`)}<td class="num">${usd(vals.reduce((a, b) => a + b, 0))}</td></tr>`;
  })}</tbody></table></details>`;
}

/** `/runs/<id>`: one run's story, then its sessions and decisions in time order. */
export function runPage(
  config: Config,
  r: RunDetail,
  roleOf: (agent: string) => string | null,
  now: Date,
  owners: ReadonlyMap<number, string> = prOwners(config, [r], []),
  liveRun: string | null = null,
): SafeHtml {
  return html`<h1>${runTitle(r.command)}, ${when(r.startedAt, now)}</h1>
<p class="lede">${r.sessions.length ? `${r.sessions.length} session${r.sessions.length === 1 ? "" : "s"}, ${usd(r.costUsd)} API-equivalent.` : "No agent sessions."}</p>
<section><h2>What happened</h2><p class="quiet">${RUN_HELP}</p>${storyBlock({ config, roleOf, owners, liveRun }, r)}</section>
${r.sessions.length ? html`<h2>Every session, in the order they ran</h2>` : ""}
${r.sessions.map((s) => {
    const role = roleOf(s.agent);
    return html`<section class="session"><h3>${role ? roleLink(role) : s.agent} was ${taskPhrase(s.task)}</h3>
<p>${resultTag(s.result)}${s.result.reason ? html` ${s.result.reason}` : ""} <span class="quiet">${modelName(s.model)}, ${s.costUsd !== undefined ? usd(s.costUsd) : "cost unknown"}, exit ${s.exit ?? "?"}, started ${fmtTime(s.startedAt)}</span></p>
${s.id ? html`<p><a href="/runs/${r.id}/${s.id}">Read the transcript</a></p>` : ""}
${s.id && r.tasks[s.id] !== undefined ? html`<details><summary>The task it was given</summary><pre>${r.tasks[s.id]}</pre></details>` : ""}
${s.id && r.stderr[s.id] ? html`<details><summary>stderr</summary><pre>${r.stderr[s.id]}</pre></details>` : ""}</section>`;
  })}
<section><h2>The orchestrator's decisions</h2><ul class="events">${r.events
    .filter((e) => e.kind !== "other")
    .map((e) => html`<li><span class="when">${fmtTime(e.at).slice(11)}</span> ${e.pr !== undefined ? html`${prLink(config, e.pr)} ` : ""}${e.kind === "label" ? `now ${labelWords(config, e.label ?? "").toLowerCase()}` : e.kind === "flagged" || e.kind === "escalated" ? `sent to you: ${reasonPhrases(e.text).join("; ")}` : e.text}</li>`)}</ul>
<details><summary>The full log</summary><pre>${r.log.join("\n")}</pre></details></section>`;
}

/** A loop label in words (`agent::approved` → `Approved, ready to merge`); role and unknown labels as they are. */
function labelWords(config: Config, label: string): string {
  const L = config.labels;
  const state: [string, LoopState][] = [
    [L.needsHuman, "needs-human"],
    [L.approved, "approved"],
    [L.changes, "changes"],
    [L.needsReview, "needs-review"],
  ];
  const hit = state.find(([l]) => l === label);
  return hit ? stateWords(hit[1]) : `labelled ${label}`;
}

/** `/runs/<id>/<session>`: a rendered transcript. */
export function transcriptPage(runId: string, sessionId: string, t: Transcript): SafeHtml {
  return html`<h1>Transcript</h1><p>${runLink(runId, "Back to the run")}. <span class="quiet">Text written by the agent and by anyone on GitHub, shown as plain text.${t.skippedLines ? ` ${t.skippedLines} non-JSON lines skipped.` : ""}</span></p>
<div class="transcript">${t.items.map((i) => {
    switch (i.kind) {
      case "init":
        return html`<p class="t-init">Session started with <code>${i.model ?? "?"}</code> in <code>${i.cwd ?? "?"}</code>${
          i.mcpServers.length ? html`. <b class="bad">MCP servers loaded: ${i.mcpServers.join(", ")}</b>` : ", no MCP servers"
        }.</p>`;
      case "text":
        return html`<pre class="t-text">${i.text}</pre>`;
      case "thinking":
        return html`<details class="t-thinking"><summary>Thinking</summary><pre>${i.text}</pre></details>`;
      case "tool_use":
        return html`<div class="t-tool"><p class="tool">${i.name}</p><pre>${i.input}</pre></div>`;
      case "tool_result":
        return html`<details class="t-result${i.isError ? " bad" : ""}"${i.isError ? html` open` : ""}><summary>${i.isError ? "Error" : "Output"}</summary><pre>${i.text}</pre></details>`;
      case "result":
        return html`<div class="t-final${i.isError ? " bad" : ""}"><p><b>${i.subtype}</b>, ${i.turns ?? "?"} turns, ${
          i.durationMs !== undefined ? `${Math.round(i.durationMs / 60000)} min` : "?"
        }, ${i.costUsd !== undefined ? usd(i.costUsd) : "?"}${i.denials ? html`, <b>${i.denials} tool calls refused</b>` : ""}</p><pre>${i.text}</pre></div>`;
    }
  })}</div>`;
}

// ---------------------------------------------------------------- editor

/** `/roles/<name>/edit` and `/roles/new`: the form, and the preview when there is one. */
export function editorPage(opts: {
  config: Config;
  edit: RoleEdit;
  isNew: boolean;
  csrf: string;
  formErrors?: string[];
  preview?: EditPreview;
}): SafeHtml {
  const e = opts.edit;
  const action = opts.isNew ? "/roles/new" : `/roles/${encodeURIComponent(e.name)}/edit`;
  const kinds = ["author", "reviewer"] as const;
  return html`<h1>${opts.isNew ? "Add a role" : `Edit ${e.name}`}</h1>
<p class="lede">Nothing here changes the repo. <b>Preview</b> checks the edit and shows what it would do. <b>Propose</b> builds the pull request it would take and records it; this version sends nothing to GitHub.</p>
${opts.formErrors?.length ? html`<ul class="problems">${opts.formErrors.map((x) => html`<li class="error">${x}</li>`)}</ul>` : ""}
<form method="post" action="${action}" class="editor">
<input type="hidden" name="_csrf" value="${opts.csrf}">
<div class="grid">
<label>Name <input name="name" value="${e.name}" ${opts.isNew ? "" : html`readonly`} required></label>
<label>Kind <select name="kind">${kinds.map((k) => html`<option${k === e.kind ? html` selected` : ""}${!opts.isNew && k !== e.kind ? html` disabled` : ""}>${k}</option>`)}</select></label>
<label>Title <input name="title" value="${e.title ?? ""}" placeholder="docs-engineer"></label>
<label>Model <input name="model" value="${e.model}" required></label>
<label>Budget per session, in dollars <input name="budgetUsd" value="${e.budgetUsd ?? ""}" inputmode="decimal"></label>
<label>Schedule, as cron <input name="schedule" value="${e.schedule ?? ""}" placeholder="20 * * * *"></label>
<label class="wide">Prompt file <input name="prompt" value="${e.prompt}" required></label>
</div>
<label class="wide">Lane: what it owns, in prose. The reviewer judges its PRs against this, so name the code, the invariants it answers for, and where its edges are.<textarea name="lane" rows="6">${"\n"}${e.lane ?? ""}</textarea></label>
<label class="wide">Its own prompt, Markdown<textarea name="promptText" rows="30">${"\n"}${e.promptText}</textarea></label>
<p class="buttons"><button name="action" value="preview">Preview</button> <button name="action" value="propose" class="primary">Propose as a pull request</button>
${opts.isNew ? "" : html` <a href="/roles/${encodeURIComponent(e.name)}">Cancel</a>`}</p>
</form>
${opts.preview ? previewSection(opts.config, opts.preview) : ""}`;
}

function previewSection(config: Config, p: EditPreview): SafeHtml {
  if (!p.ok) return html`<section class="preview"><h2>This edit can't be applied</h2><ul class="problems">${p.errors.map((x) => html`<li class="error">${x}</li>`)}</ul></section>`;
  return html`<section class="preview"><h2>What this edit does</h2>
${p.blocking ? html`<p class="notice bad">It breaks the config check, so it can't be proposed yet.</p>` : ""}
<ul>${p.changes.map((c) => html`<li>${c}</li>`)}</ul>
${p.introduced.length ? html`<h3>New check findings</h3>${problemList(p.introduced)}` : ""}
${p.resolved.length ? html`<h3>Fixed check findings</h3><ul>${p.resolved.map((x) => html`<li><s>${x.message}</s></li>`)}</ul>` : ""}
<h3>The pull request it would open</h3>${proposalBlock(p.proposal)}</section>`;
}

/** A proposal: target, branch, title, body and per-file diffs. */
export function proposalBlock(p: Proposal): SafeHtml {
  return html`${p.warnings.length ? html`<ul class="problems">${p.warnings.map((w) => html`<li class="warning">${w}</li>`)}</ul>` : ""}
<dl><dt>Into</dt><dd><code>${p.repo}</code>, branch <code>${p.base}</code></dd><dt>From branch</dt><dd><code>${p.branch}</code></dd>
<dt>Title</dt><dd>${p.title}</dd></dl>
<details><summary>Description</summary><pre class="body">${p.body}</pre></details>
${p.files.map((f) => html`<h4><code>${f.path}</code>${f.kind === "create" ? ", a new file" : ""}</h4>${diffBlock(unifiedDiff(f.path, f.kind === "create" && f.before === "" ? null : f.before, f.after))}`)}`;
}

function diffBlock(d: string): SafeHtml {
  return html`<pre class="diff">${d.split("\n").map((l) => {
    const cls = l.startsWith("@@") ? "h" : l.startsWith("+++") || l.startsWith("---") ? "f" : l.startsWith("+") ? "a" : l.startsWith("-") ? "d" : "c";
    return html`<span class="${cls}">${l}</span>\n`;
  })}</pre>`;
}

/** A proposal as recorded by the server. */
export interface RecordedProposal {
  n: number;
  proposal: Proposal;
  /** The calls a recording client saw; empty when the proposal was sent. */
  calls: RecordedCall[];
  submitted: Submitted;
  /** Whether it went to GitHub (`crew serve --open-prs`), or was only recorded. */
  sent: boolean;
}

/** `/proposals`: what has been proposed since the server started. */
export function proposalsPage(list: readonly RecordedProposal[], now: Date): SafeHtml {
  return html`<h1>Proposals</h1><p class="lede">Changes proposed since this server started: config edits and backlog moves. Each is a pull request a human merges; one marked "recorded" was not sent to GitHub.</p>
${list.length ? html`<ul class="plain">${[...list].reverse().map(
    (r) => html`<li><a href="/proposals/${r.n}">${r.proposal.title}</a> <span class="quiet">${when(r.proposal.createdAt, now)}, ${r.proposal.files.map((f) => f.path).join(", ")}</span>
${r.sent ? html`<a class="tag" href="${r.submitted.url}" rel="noreferrer">#${r.submitted.number}</a>` : html`<span class="tag quiet">recorded</span>`}</li>`,
  )}</ul>` : html`<p>None yet. Move a bean on the <a href="/beans">backlog</a>, or open an agent, choose <b>Edit</b>, and propose a change.</p>`}`;
}

/** `/proposals/<n>`: one proposal, and either the PR it opened or the calls it would make. */
export function proposalPage(r: RecordedProposal): SafeHtml {
  const head = r.sent
    ? html`<p class="notice">Opened <a href="${r.submitted.url}" rel="noreferrer">#${r.submitted.number}</a> on GitHub, commit <code>${r.submitted.commit.slice(0, 8)}</code>. It takes effect once a human merges it.</p>`
    : html`<p class="notice">Recorded, not sent: this server was started without <code>--open-prs</code>. A real client would make these GitHub calls, in order:</p>
<ol>${r.calls.map((c) => html`<li><code>${c.op}</code> ${callText(c)}</li>`)}</ol>`;
  return html`<h1>${r.proposal.title}</h1>${head}
${proposalBlock(r.proposal)}`;
}

// ---------------------------------------------------------------- backlog

/** Inputs for {@link beansPage}. */
export interface BeansData {
  /** Where the beans were read, e.g. `.beans`. */
  dir: string;
  ref: string;
  /** Whether proposing opens a real PR (`--open-prs`) or only records it. */
  sends: boolean;
}

/**
 * `/beans`: the backlog board. The page is a shell; `/static/board.js` reads
 * `/beans.json` and builds the board, its filters and its editor in the
 * browser (the one page with a script, see design 02). Moves and edits are
 * staged there and proposed together as one pull request.
 */
export function beansPage(d: BeansData): SafeHtml {
  return html`<div class="backlog-head"><h1>Backlog</h1>
<p class="lede">The beans in <code>${d.dir}/</code> at <code>${d.ref}</code>. Drag a card to move it, or open it to edit. A bean is in progress while an open pull request, draft or not, says <code>Part of</code> or <code>Completes</code> it. Changes wait in the tray below until you propose them as one pull request${
    d.sends ? ", opened under your gh login" : ", which this server only records (start it with --open-prs to send)"
  }. The board shows a change once its PR is merged and the ref is fetched.</p></div>
<div id="board" class="kb" data-src="/beans.json" data-propose="/beans/propose" data-sends="${d.sends ? "1" : ""}"><p class="quiet">Loading the backlog…</p></div>
<noscript><p class="notice bad">The backlog board needs JavaScript.</p></noscript>
<script src="/static/board.js" defer></script>`;
}

function callText(c: RecordedCall): string {
  switch (c.op) {
    case "headSha":
      return `${c.repo} ${c.branch}`;
    case "createBranch":
      return `${c.repo} ${c.branch} at ${c.sha.slice(0, 8)}`;
    case "commitFiles":
      return `${c.repo} ${c.branch}: "${c.message}" (${c.paths.join(", ")})`;
    case "openPullRequest":
      return `${c.repo} ${c.head} into ${c.base}: "${c.title}"`;
  }
}
