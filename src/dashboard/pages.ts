/**
 * The dashboard's pages: view data in, {@link SafeHtml} out.
 *
 * Every function here builds markup only through `html`, so text from
 * prompts, transcripts, logs and GitHub is escaped wherever it lands. None of
 * it is rendered as Markdown. No page carries a script.
 */
import type { Problem } from "../check.js";
import type { Config, RepoPath } from "../config.js";
import { showPath } from "../check.js";
import type { Marker } from "../markers.js";
import type { PrStatus } from "../status.js";
import { unifiedDiff } from "./diff.js";
import type { RoleEdit } from "./edit.js";
import { html, type HtmlValue, type SafeHtml } from "./html.js";
import type { OwnershipView } from "./lanesview.js";
import type { EditPreview } from "./preview.js";
import type { RefInfo } from "./project.js";
import type { Proposal, RecordedCall, Submitted } from "./proposal.js";
import { RESULT_KINDS, type Run, type RunDetail, type Session, type SessionResult } from "./runs.js";
import { outOfLaneFiles, type RoleStats, type SessionRef } from "./stats.js";
import type { Transcript } from "./transcript.js";

/** What every page's header shows. */
export interface Chrome {
  project: string;
  ref: RefInfo;
  /** Set in dev mode: the config file read from outside the control repo. */
  externalConfig?: string;
  /** The CSRF token for forms on this page. */
  csrf: string;
}

/** GitHub's state for the PR pipeline, as the server's cache holds it. */
export interface StatusState {
  rows?: PrStatus[];
  error?: string;
  /** ISO-8601. */
  fetchedAt?: string;
  loading: boolean;
}

const NAV: [string, string][] = [
  ["/", "Team"],
  ["/lanes", "Lanes"],
  ["/prs", "PRs"],
  ["/runs", "Runs"],
  ["/proposals", "Proposals"],
];

/** A whole page around `body`. */
export function layout(chrome: Chrome, title: string, active: string, body: HtmlValue): SafeHtml {
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · crew · ${chrome.project}</title><link rel="stylesheet" href="/static/style.css"></head>
<body><header><div class="brand">crew <span>${chrome.project}</span></div>
<nav>${NAV.map(([href, label]) => html`<a href="${href}"${active === href ? html` class="active"` : ""}>${label}</a>`)}</nav>
<div class="ref" title="${chrome.ref.subject}">reading <code>${chrome.ref.ref}</code> @ <code>${chrome.ref.sha.slice(0, 8)}</code> (${fmtTime(chrome.ref.date)})</div>
</header>
${chrome.externalConfig && html`<p class="banner warn">Dev mode: config read from <code>${chrome.externalConfig}</code>, outside the control repo. Prompts and files are still read from <code>${chrome.ref.ref}</code>.</p>`}
<main><h1>${title}</h1>${body}</main></body></html>
`;
}

/** `2026-11-28T18:08:42-08:00` → `2026-11-28 18:08`. */
export function fmtTime(iso: string | undefined): string {
  return iso ? iso.slice(0, 16).replace("T", " ") : "";
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const roleLink = (role: string) => html`<a href="/roles/${encodeURIComponent(role)}">${role}</a>`;
const prLink = (repo: string, n: number) => html`<a href="https://github.com/${repo}/pull/${n}" rel="noreferrer">#${n}</a>`;
const runLink = (id: string, label?: string) => html`<a href="/runs/${id}">${label ?? id}</a>`;

/** A session's result as a short coloured chip. */
export function resultChip(r: SessionResult): SafeHtml {
  const text =
    r.kind === "reviewed" ? `reviewed #${r.pr} ${r.verdict}` : r.pr !== undefined ? `${r.kind} #${r.pr}` : r.kind === "none" ? "no result" : r.kind;
  const cls = r.kind === "reviewed" ? `r-${r.verdict}` : `r-${r.kind}`;
  return html`<span class="chip ${cls}" title="${r.reason ?? ""}">${text}</span>`;
}

function problems(ps: readonly Problem[]): SafeHtml {
  if (!ps.length) return html`<p class="ok">crew check: no problems.</p>`;
  return html`<ul class="problems">${ps.map((p) => html`<li class="${p.level}"><b>${p.level}</b> ${p.message}</li>`)}</ul>`;
}

function marker(m: Marker | null): string {
  if (!m) return "none";
  return `${m.verdict}@${m.sha.slice(0, 7)}${m.notes ? ` notes=${m.notes}` : ""}${m.next ? ` next=${m.next}` : ""}`;
}

function statusNote(s: StatusState): SafeHtml {
  if (s.error) return html`<p class="banner error">GitHub: ${s.error}</p>`;
  if (!s.rows) return html`<p class="muted">PR state is loading from GitHub; <a href="?">reload</a> in a moment.</p>`;
  return html`<p class="muted">PR state as of ${fmtTime(s.fetchedAt)}${s.loading ? " (refreshing)" : ""}. <a href="?refresh=1">Refresh</a></p>`;
}

// ---------------------------------------------------------------- team

/**
 * How many things on a role's record want the manager's eye: blocked and
 * failed sessions, `changes` verdicts and escalations. Gate and out-of-lane
 * flags are left out: every security PR trips the keys gate by design.
 */
export function struggleCount(st: RoleStats): number {
  return st.blocked.length + st.failed.length + st.prSignals.filter((s) => s.kind !== "flagged").length;
}

/** Inputs for {@link teamPage}. */
export interface TeamData {
  config: Config;
  problems: Problem[];
  owned: Map<string, number>;
  stats: Map<string, RoleStats>;
  status: StatusState;
  /** How many days `stats` covers. */
  days: number;
}

/** `/`: every role, the check, limits and gates. */
export function teamPage(d: TeamData): SafeHtml {
  const c = d.config;
  const open = new Map<string, number>();
  for (const r of d.status.rows ?? []) open.set(r.role, (open.get(r.role) ?? 0) + 1);
  const rows = Object.entries(c.roles).map(([name, r]) => {
    const st = d.stats.get(name);
    const signals = st ? struggleCount(st) : 0;
    return html`<tr>
<td>${roleLink(name)}<div class="muted">${r.title ?? ""}</div></td><td>${r.kind}</td><td><code>${r.model}</code></td>
<td class="num">${r.budgetUsd !== undefined ? usd(r.budgetUsd) : "–"}</td>
<td><code>${c.schedule[name] ?? "–"}</code></td>
<td class="num">${r.kind === "author" ? html`${r.lane.include.length} in / ${r.lane.exclude.length} ex<div class="muted">${d.owned.get(name) ?? 0} files</div>` : "–"}</td>
<td class="num">${r.kind === "author" ? (d.status.rows ? open.get(name) ?? 0 : "?") : "–"}</td>
<td>${st ? RESULT_KINDS.filter((k) => st.results[k] > 0).map((k) => html`<span class="chip r-${k}">${k} ${st.results[k]}</span> `) : ""}</td>
<td class="num">${st ? usd(st.costUsd) : "–"}</td>
<td class="num">${signals ? html`<a class="flag" href="/roles/${encodeURIComponent(name)}#struggle">${signals}</a>` : "0"}</td>
<td>${st?.recent[0] ? html`${fmtTime(st.recent[0].session.startedAt)}<div>${resultChip(st.recent[0].session.result)}</div>` : "–"}</td>
</tr>`;
  });
  const commands = Object.entries(c.schedule).filter(([k]) => !(k in c.roles));
  return html`
<section><h2>crew check</h2>${problems(d.problems)}</section>
<section><h2>Roles</h2>${statusNote(d.status)}
<table><thead><tr><th>Role</th><th>Kind</th><th>Model</th><th>Budget</th><th>Schedule</th><th>Lane</th><th>Open PRs</th>
<th>Results (${d.days}d)</th><th>Cost (${d.days}d)</th><th>Signals</th><th>Last run</th></tr></thead>
<tbody>${rows}</tbody></table>
<p><a class="button" href="/roles/new">New role</a></p></section>
<section class="cols"><div><h2>Limits</h2><dl>
<dt>WIP per role</dt><dd>${c.limits.wipPerRole}</dd><dt>Rounds per cycle</dt><dd>${c.limits.roundsPerCycle}</dd>
<dt>Restarts per cycle</dt><dd>${c.limits.restartsPerCycle}</dd><dt>Run timeout</dt><dd>${c.limits.runTimeout}</dd></dl></div>
<div><h2>Orchestrator schedule</h2><dl>${commands.map(([k, v]) => html`<dt>${k}</dt><dd><code>${v}</code></dd>`)}</dl></div>
<div><h2>People and identity</h2><dl><dt>Humans</dt><dd>${c.humans.join(", ")}</dd><dt>Agent logins</dt><dd>${c.agentLogins.join(", ") || "–"}</dd>
<dt>GitHub</dt><dd>${c.github.app ? `App ${c.github.app}` : "operator's gh login"}</dd><dt>Backend</dt><dd>${c.backend.kind}</dd>
<dt>Branch prefix</dt><dd><code>${c.branchPrefix}</code></dd></dl></div></section>
<section><h2>Gates</h2><ul>${c.gates.map((g) => html`<li><b>${g.name}</b>: ${g.paths.map((p) => html`<code>${p}</code> `)}</li>`)}
<li><b>out-of-lane</b> (built in): any file outside the author's lane</li></ul></section>`;
}

// ---------------------------------------------------------------- lanes

function pathList(config: Config, paths: readonly RepoPath[], max = 400): SafeHtml {
  const shown = paths.slice(0, max);
  return html`<ul class="paths">${shown.map((p) => html`<li><code>${showPath(config, p)}</code></li>`)}${
    paths.length > max ? html`<li class="muted">… and ${paths.length - max} more</li>` : ""
  }</ul>`;
}

/** `/lanes`: ownership over the ref's tree. */
export function lanesPage(config: Config, v: OwnershipView): SafeHtml {
  const owned = v.total - v.unownedCount;
  return html`
<p>${v.total} files at the ref; ${owned} owned or shared, ${v.unownedCount} in no lane.
${v.overlaps.length ? html`<b class="error">${v.overlaps.length} overlap(s).</b>` : ""}</p>
${v.overlaps.length ? html`<section><h2>Overlaps</h2><ul class="problems">${v.overlaps.map((o) => html`<li class="error"><code>${showPath(config, o.path)}</code>: ${o.roles.join(", ")}</li>`)}</ul></section>` : ""}
<section><h2>Lanes</h2>${v.lanes.map((l) => {
    const role = config.roles[l.role];
    const lane = role?.kind === "author" ? role.lane : { include: [], exclude: [] };
    return html`<details><summary><b>${l.role}</b> · ${l.files.length} files · <a href="/roles/${encodeURIComponent(l.role)}/edit">edit</a></summary>
<div class="cols"><div><h3>Include</h3><ul>${lane.include.map((s) => html`<li><code>${s}</code></li>`)}</ul>
${lane.exclude.length ? html`<h3>Exclude</h3><ul>${lane.exclude.map((s) => html`<li><code>${s}</code></li>`)}</ul>` : ""}</div>
<div><h3>By directory</h3>${dirTable(l.dirs, l.files.length)}</div></div>
<details><summary>All ${l.files.length} files</summary>${pathList(config, l.files)}</details></details>`;
  })}</section>
<section><h2>Shared</h2><p>${config.shared.map((s) => html`<code>${s}</code> `)}</p>
<details><summary>${v.shared.length} shared files</summary>${pathList(config, v.shared)}</details></section>
<section><h2>Gates</h2>${v.gates.map((g) => html`<details><summary><b>${g.name}</b> · ${g.files.length} files</summary>${pathList(config, g.files)}</details>`)}</section>
<section><h2>In no lane</h2><p class="muted">Changes here are out of lane for every author, so they go to a human.</p>${dirTable(v.unowned, v.unownedCount)}</section>`;
}

function dirTable(dirs: readonly { dir: string; files: number }[], total: number, max = 60): SafeHtml {
  return html`<table class="dirs"><tbody>${dirs.slice(0, max).map(
    (d) => html`<tr><td><code>${d.dir}</code></td><td class="num">${d.files}</td><td><meter min="0" max="${total || 1}" value="${d.files}"></meter></td></tr>`,
  )}${dirs.length > max ? html`<tr><td class="muted" colspan="3">… ${dirs.length - max} more</td></tr>` : ""}</tbody></table>`;
}

// ---------------------------------------------------------------- role

function sessionRow(ref: SessionRef, extra?: HtmlValue): SafeHtml {
  const s = ref.session;
  return html`<tr><td>${runLink(ref.runId, fmtTime(s.startedAt))}</td><td><code>${s.task}</code></td><td>${resultChip(s.result)}${
    s.result.reason ? html`<div class="muted">${s.result.reason}</div>` : ""
  }</td><td class="num">${s.exit ?? "?"}</td><td class="num">${s.costUsd !== undefined ? usd(s.costUsd) : "?"}</td><td>${
    s.id ? html`<a href="/runs/${ref.runId}/${s.id}">transcript</a>` : ""
  }</td>${extra ?? ""}</tr>`;
}

const SESSION_HEAD = html`<thead><tr><th>When</th><th>Task</th><th>Result</th><th>Exit</th><th>Cost</th><th></th></tr></thead>`;

/** Inputs for {@link rolePage}. */
export interface RoleData {
  config: Config;
  name: string;
  prompt: string | null;
  stats: RoleStats | undefined;
  prs: PrStatus[];
  status: StatusState;
  days: number;
}

/** `/roles/<name>`: config, struggle signals, recent sessions, the prompt. */
export function rolePage(d: RoleData): SafeHtml {
  const r = d.config.roles[d.name]!;
  const st = d.stats;
  const repo = d.config.repos[0]!;
  const days = st ? Object.entries(st.costByDay).sort(([a], [b]) => (a < b ? 1 : -1)) : [];
  const maxDay = Math.max(0.01, ...days.map(([, v]) => v));
  const outOfLane = st ? outOfLaneFiles(st.prSignals) : [];
  return html`
<p><a class="button" href="/roles/${encodeURIComponent(d.name)}/edit">Edit role and prompt</a></p>
<section class="cols"><div><h2>Config</h2><dl>
<dt>Kind</dt><dd>${r.kind}</dd><dt>Title</dt><dd>${r.title ?? "–"}</dd><dt>Model</dt><dd><code>${r.model}</code></dd>
<dt>Budget</dt><dd>${r.budgetUsd !== undefined ? usd(r.budgetUsd) : "–"}</dd><dt>Schedule</dt><dd><code>${d.config.schedule[d.name] ?? "–"}</code></dd>
<dt>Prompt</dt><dd><code>${r.prompt}</code></dd>
${r.kind === "author" ? html`<dt>Lane</dt><dd>${r.lane.include.map((s) => html`<code>${s}</code> `)}${r.lane.exclude.length ? html`<br>except ${r.lane.exclude.map((s) => html`<code>${s}</code> `)}` : ""}</dd>` : ""}
</dl></div>
<div><h2>Cost by day</h2>${days.length ? html`<table class="dirs"><tbody>${days.slice(0, 14).map(([day, v]) => html`<tr><td>${day}</td><td class="num">${usd(v)}</td><td><meter min="0" max="${maxDay}" value="${v}"></meter></td></tr>`)}</tbody></table>` : html`<p class="muted">No runs on record.</p>`}
<p class="muted">API-equivalent estimates (<code>total_cost_usd</code>), not charges.</p></div></section>

<section id="struggle"><h2>Where it is struggling (${d.days}d)</h2>
${!st || !struggleCount(st) ? html`<p class="ok">No blocked or failed sessions, and no changes verdicts or escalations on its PRs.</p>` : ""}
${outOfLane.length ? html`<h3>Files it keeps touching outside its lane</h3><p class="muted">From the loop's flags on its PRs. A file that recurs here is a lane drawn too tight, or a prompt that lets the role wander.</p>
<table><thead><tr><th>File</th><th>PRs</th></tr></thead><tbody>${outOfLane.slice(0, 25).map((f) => html`<tr><td><code>${f.path}</code></td><td>${f.prs.map((n) => html`${prLink(repo, n)} `)}</td></tr>`)}</tbody></table>` : ""}
${st?.blocked.length ? html`<h3>Blocked sessions</h3><table>${SESSION_HEAD}<tbody>${st.blocked.map((x) => sessionRow(x))}</tbody></table>` : ""}
${st?.failed.length ? html`<h3>Sessions with no result or a non-zero exit</h3><p class="muted">A timeout, a crash or an exhausted budget; the transcript's last message says which.</p><table>${SESSION_HEAD}<tbody>${st.failed.map((x) => sessionRow(x))}</tbody></table>` : ""}
${st?.unfinished.length ? html`<details><summary>${st.unfinished.length} session(s) with no end line</summary><p class="muted">Still running, or the orchestrator was killed; not counted as the role's failures.</p><table>${SESSION_HEAD}<tbody>${st.unfinished.map((x) => sessionRow(x))}</tbody></table></details>` : ""}
${st?.prSignals.length ? html`<h3>Review verdicts, escalations and flags on its PRs</h3><table><thead><tr><th>When</th><th>PR</th><th>What</th><th>Reason</th></tr></thead><tbody>${st.prSignals.map(
    (s) => html`<tr><td>${runLink(s.runId, fmtTime(s.at))}</td><td>${prLink(repo, s.pr)}</td><td><span class="chip s-${s.kind}">${s.kind}</span></td><td>${s.reason}</td></tr>`,
  )}</tbody></table>` : ""}
</section>

${r.kind === "author" ? html`<section><h2>Open PRs</h2>${statusNote(d.status)}${d.prs.length ? prTable(d.config, d.prs) : html`<p class="muted">None.</p>`}</section>` : ""}

<section><h2>Recent sessions</h2>${st?.recent.length ? html`<table>${SESSION_HEAD}<tbody>${st.recent.slice(0, 30).map((x) => sessionRow(x))}</tbody></table>` : html`<p class="muted">None on record.</p>`}</section>

<section><h2>Prompt <code>${r.prompt}</code></h2>${d.prompt === null ? html`<p class="error">Not found at the ref.</p>` : html`<pre class="prompt">${d.prompt}</pre>`}</section>`;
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
  return html`
<p class="muted">Nothing here writes to the repo. <b>Preview</b> validates the edit; <b>Propose</b> builds the pull request it would take, and records it without sending it (this version has no GitHub client wired).</p>
${opts.formErrors?.length ? html`<ul class="problems">${opts.formErrors.map((x) => html`<li class="error">${x}</li>`)}</ul>` : ""}
<form method="post" action="${action}" class="editor">
<input type="hidden" name="_csrf" value="${opts.csrf}">
<div class="grid">
<label>Name <input name="name" value="${e.name}" ${opts.isNew ? "" : html`readonly`} required></label>
<label>Kind <select name="kind">${kinds.map((k) => html`<option${k === e.kind ? html` selected` : ""}${!opts.isNew && k !== e.kind ? html` disabled` : ""}>${k}</option>`)}</select></label>
<label>Title <input name="title" value="${e.title ?? ""}" placeholder="e.g. docs-engineer"></label>
<label>Model <input name="model" value="${e.model}" required></label>
<label>Budget (USD per session) <input name="budgetUsd" value="${e.budgetUsd ?? ""}" inputmode="decimal"></label>
<label>Schedule (cron, authors) <input name="schedule" value="${e.schedule ?? ""}" placeholder="20 * * * *"></label>
<label class="wide">Prompt file <input name="prompt" value="${e.prompt}" required></label>
</div>
<div class="grid">
<label>Lane include (one pathspec per line)<textarea name="include" rows="8">${"\n"}${(e.lane?.include ?? []).join("\n")}</textarea></label>
<label>Lane exclude<textarea name="exclude" rows="8">${"\n"}${(e.lane?.exclude ?? []).join("\n")}</textarea></label>
</div>
<label class="wide">Prompt (Markdown, saved as text)<textarea name="promptText" rows="30" class="mono">${"\n"}${e.promptText}</textarea></label>
<p><button name="action" value="preview">Preview</button> <button name="action" value="propose" class="primary">Propose as PR</button>
${opts.isNew ? "" : html` <a href="/roles/${encodeURIComponent(e.name)}">Cancel</a>`}</p>
</form>
${opts.preview ? previewSection(opts.config, opts.preview) : ""}`;
}

function previewSection(config: Config, p: EditPreview): SafeHtml {
  if (!p.ok) return html`<section class="preview"><h2>Preview</h2><ul class="problems">${p.errors.map((x) => html`<li class="error">${x}</li>`)}</ul></section>`;
  return html`<section class="preview"><h2>Preview</h2>
${p.blocking ? html`<p class="banner error">This edit introduces <code>crew check</code> errors, so it cannot be proposed.</p>` : ""}
<h3>Changes</h3><ul>${p.changes.map((c) => html`<li>${c}</li>`)}</ul>
<h3>crew check</h3>${!p.introduced.length && !p.resolved.length ? html`<p class="muted">No change in findings.</p>` : ""}
${p.introduced.length ? html`<p>Introduces:</p>${problems(p.introduced)}` : ""}
${p.resolved.length ? html`<p>Resolves:</p><ul>${p.resolved.map((x) => html`<li><s>${x.level}: ${x.message}</s></li>`)}</ul>` : ""}
${p.lane ? html`<h3>Lane</h3><p>${p.lane.before} → ${p.lane.after} files: +${p.lane.gained.length}, -${p.lane.lost.length}${p.lane.newOverlaps.length ? html`, <b class="error">${p.lane.newOverlaps.length} new overlap(s)</b>` : ""}.</p>
<div class="cols"><div><details${p.lane.gained.length ? html` open` : ""}><summary>Gains ${p.lane.gained.length}</summary>${pathList(config, p.lane.gained, 200)}</details></div>
<div><details${p.lane.lost.length ? html` open` : ""}><summary>Loses ${p.lane.lost.length}</summary>${pathList(config, p.lane.lost, 200)}</details></div></div>
${p.lane.newOverlaps.length ? html`<ul class="problems">${p.lane.newOverlaps.map((o) => html`<li class="error"><code>${showPath(config, o.path)}</code>: ${o.roles.join(", ")}</li>`)}</ul>` : ""}` : ""}
<h3>The pull request it would open</h3>${proposalBlock(p.proposal)}</section>`;
}

/** A proposal: target, branch, title, body and per-file diffs. */
export function proposalBlock(p: Proposal): SafeHtml {
  return html`${p.warnings.length ? html`<ul class="problems">${p.warnings.map((w) => html`<li class="warning">${w}</li>`)}</ul>` : ""}
<dl><dt>Repository</dt><dd><code>${p.repo}</code></dd><dt>Base</dt><dd><code>${p.base}</code></dd><dt>Branch</dt><dd><code>${p.branch}</code></dd>
<dt>Title</dt><dd>${p.title}</dd><dt>Commit</dt><dd>${p.commitMessage}</dd></dl>
<details><summary>Body</summary><pre class="body">${p.body}</pre></details>
${p.files.map((f) => html`<h4><code>${f.path}</code> (${f.kind})</h4>${diffBlock(unifiedDiff(f.path, f.kind === "create" && f.before === "" ? null : f.before, f.after))}`)}`;
}

function diffBlock(d: string): SafeHtml {
  return html`<pre class="diff">${d.split("\n").map((l) => {
    const cls = l.startsWith("@@") ? "h" : l.startsWith("+++") || l.startsWith("---") ? "f" : l.startsWith("+") ? "a" : l.startsWith("-") ? "d" : "c";
    return html`<span class="${cls}">${l}</span>\n`;
  })}</pre>`;
}

// ---------------------------------------------------------------- proposals

/** A proposal as recorded by the server. */
export interface RecordedProposal {
  n: number;
  proposal: Proposal;
  calls: RecordedCall[];
  submitted: Submitted;
}

/** `/proposals`: what has been proposed since the server started. */
export function proposalsPage(list: readonly RecordedProposal[]): SafeHtml {
  return html`<p class="muted">Proposals recorded since this server started. None was sent to GitHub: this version's PR client only records.</p>
${list.length ? html`<table><thead><tr><th>#</th><th>When</th><th>Title</th><th>Branch</th><th>Files</th></tr></thead><tbody>${[...list].reverse().map(
    (r) => html`<tr><td><a href="/proposals/${r.n}">${r.n}</a></td><td>${fmtTime(r.proposal.createdAt)}</td><td>${r.proposal.title}</td><td><code>${r.proposal.branch}</code></td><td>${r.proposal.files.map((f) => html`<code>${f.path}</code> `)}</td></tr>`,
  )}</tbody></table>` : html`<p>None yet. Edit a role and choose <b>Propose as PR</b>.</p>`}`;
}

/** `/proposals/<n>`: one recorded proposal and the calls it would make. */
export function proposalPage(r: RecordedProposal): SafeHtml {
  return html`<p class="banner warn">Recorded, not sent. These are the GitHub calls a real client would make, in order:</p>
<ol>${r.calls.map((c) => html`<li><code>${c.op}</code> ${callText(c)}</li>`)}</ol>
${proposalBlock(r.proposal)}`;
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
      return `${c.repo} ${c.head} → ${c.base}: "${c.title}"`;
  }
}

// ---------------------------------------------------------------- PRs

function prTable(config: Config, rows: readonly PrStatus[]): SafeHtml {
  return html`<table><thead><tr><th>PR</th><th>Role</th><th>State</th><th>Rounds</th><th>Restarts</th><th>Last verdict</th><th>Title</th></tr></thead><tbody>${rows.map(
    (r) => html`<tr><td>${prLink(r.repo, r.number)}</td><td>${roleLink(r.role)}</td><td><span class="chip st-${r.state}">${r.state}</span></td>
<td class="num">${r.rounds}/${config.limits.roundsPerCycle}</td><td class="num">${r.restarts}/${config.limits.restartsPerCycle}</td><td><code>${marker(r.lastMarker)}</code></td><td>${r.title}</td></tr>`,
  )}</tbody></table>`;
}

/** `/prs`: the review pipeline, grouped by loop state. */
export function prsPage(config: Config, s: StatusState): SafeHtml {
  const order = ["needs-human", "approved", "changes", "needs-review", "untracked"] as const;
  const rows = s.rows ?? [];
  return html`${statusNote(s)}
${s.rows && !rows.length ? html`<p>No open agent PRs.</p>` : ""}
${order.map((state) => {
    const group = rows.filter((r) => r.state === state);
    return group.length ? html`<section><h2>${state} (${group.length})</h2>${prTable(config, group)}</section>` : "";
  })}`;
}

// ---------------------------------------------------------------- runs

/** Inputs for {@link runsPage}. */
export interface RunsData {
  config: Config;
  runs: Run[];
  /** Role key per agent name, for links. */
  roleOf: (agent: string) => string | null;
  filter: { role?: string; result?: string };
  /** Per role, cost by day, for the cost table. */
  costByDay: Map<string, Record<string, number>>;
  total: number;
}

/** `/runs`: cost per role per day, and the runs list. */
export function runsPage(d: RunsData): SafeHtml {
  const roles = [...d.costByDay.keys()];
  const days = [...new Set([...d.costByDay.values()].flatMap((m) => Object.keys(m)))].sort().reverse().slice(0, 14);
  const opt = (v: string, cur: string | undefined) => html`<option${v === (cur ?? "") ? html` selected` : ""} value="${v}">${v || "any"}</option>`;
  return html`
<section><h2>Cost per role per day</h2><table><thead><tr><th>Day</th>${roles.map((r) => html`<th>${r}</th>`)}<th>Total</th></tr></thead><tbody>${days.map((day) => {
    const vals = roles.map((r) => d.costByDay.get(r)?.[day] ?? 0);
    return html`<tr><td>${day}</td>${vals.map((v) => html`<td class="num">${v ? usd(v) : "–"}</td>`)}<td class="num"><b>${usd(vals.reduce((a, b) => a + b, 0))}</b></td></tr>`;
  })}</tbody></table></section>
<section><h2>Runs</h2>
<form method="get" class="filters"><label>Role <select name="role">${["", ...Object.keys(d.config.roles)].map((r) => opt(r, d.filter.role))}</select></label>
<label>Result <select name="result">${["", ...RESULT_KINDS].map((r) => opt(r, d.filter.result))}</select></label> <button>Filter</button></form>
<p class="muted">${d.runs.length} of ${d.total} runs${d.runs.length > 200 ? ", showing the newest 200" : ""}.</p>
<table><thead><tr><th>When</th><th>Command</th><th>Sessions</th><th>Decisions</th><th>Cost</th></tr></thead><tbody>${d.runs.slice(0, 200).map(
    (r) => html`<tr><td>${runLink(r.id, fmtTime(r.startedAt))}</td><td><code>${r.command}</code></td>
<td>${r.sessions.length ? r.sessions.map((s) => sessionChip(r.id, s, d.roleOf)) : html`<span class="muted">${r.events.find((e) => e.kind === "lock-skip" || e.kind === "wip-limit" || e.kind === "fatal")?.text ?? "none"}</span>`}</td>
<td>${r.events.filter((e) => e.kind === "escalated" || e.kind === "flagged" || e.kind === "fatal" || e.kind === "warn").map((e) => html`<span class="chip s-${e.kind}" title="${e.text}">${e.kind}${e.pr !== undefined ? ` #${e.pr}` : ""}</span> `)}</td>
<td class="num">${r.costUsd ? usd(r.costUsd) : "–"}</td></tr>`,
  )}</tbody></table></section>`;
}

function sessionChip(runId: string, s: Session, roleOf: (agent: string) => string | null): SafeHtml {
  const role = roleOf(s.agent) ?? s.agent;
  const chip = html`<span class="who">${role}</span> ${resultChip(s.result)}`;
  return html`<div>${s.id ? html`<a href="/runs/${runId}/${s.id}">${chip}</a>` : chip}</div>`;
}

/** `/runs/<id>`: one run's sessions and decisions. */
export function runPage(r: RunDetail, roleOf: (agent: string) => string | null): SafeHtml {
  return html`<p><code>${r.command}</code> started ${fmtTime(r.startedAt)}; ${r.sessions.length} session(s), ${usd(r.costUsd)} API-equivalent.</p>
<section><h2>Sessions</h2>${r.sessions.length ? html`<table><thead><tr><th>Started</th><th>Agent</th><th>Model</th><th>Task</th><th>Result</th><th>Exit</th><th>Cost</th><th></th></tr></thead><tbody>${r.sessions.map((s) => {
    const role = roleOf(s.agent);
    return html`<tr><td>${fmtTime(s.startedAt)}</td><td>${role ? roleLink(role) : s.agent}</td><td><code>${s.model}</code></td><td><code>${s.task}</code></td>
<td>${resultChip(s.result)}${s.result.reason ? html`<div class="muted">${s.result.reason}</div>` : ""}</td><td class="num">${s.exit ?? "?"}</td>
<td class="num">${s.costUsd !== undefined ? usd(s.costUsd) : "?"}</td><td>${s.id ? html`<a href="/runs/${r.id}/${s.id}">transcript</a>` : ""}</td></tr>
${s.id && r.tasks[s.id] !== undefined ? html`<tr class="sub"><td></td><td colspan="7"><details><summary>Task sent</summary><pre>${r.tasks[s.id]}</pre></details>${r.stderr[s.id] ? html`<details><summary>stderr</summary><pre>${r.stderr[s.id]}</pre></details>` : ""}</td></tr>` : ""}`;
  })}</tbody></table>` : html`<p class="muted">No agent sessions.</p>`}</section>
<section><h2>Decisions</h2><ul class="events">${r.events.map((e) => html`<li class="ev-${e.kind}"><span class="muted">${fmtTime(e.at).slice(11)}</span> <span class="chip s-${e.kind}">${e.kind}</span> ${e.pr !== undefined ? html`#${e.pr} ` : ""}${e.text}</li>`)}</ul></section>
<details><summary>loop.log</summary><pre>${r.log.join("\n")}</pre></details>`;
}

/** `/runs/<id>/<session>`: a rendered transcript. */
export function transcriptPage(runId: string, sessionId: string, t: Transcript): SafeHtml {
  return html`<p>${runLink(runId)} / <code>${sessionId}</code>${t.skippedLines ? html` · <span class="muted">${t.skippedLines} non-JSON line(s) skipped</span>` : ""}</p>
<p class="muted">Agent- and GitHub-written text, shown as plain text.</p>
<div class="transcript">${t.items.map((i) => {
    switch (i.kind) {
      case "init":
        return html`<div class="t-init">session started · model <code>${i.model ?? "?"}</code> · cwd <code>${i.cwd ?? "?"}</code>${
          i.mcpServers.length ? html` · <b class="error">MCP servers loaded: ${i.mcpServers.join(", ")}</b>` : " · no MCP servers"
        }</div>`;
      case "text":
        return html`<pre class="t-text">${i.text}</pre>`;
      case "thinking":
        return html`<details class="t-thinking"><summary>thinking</summary><pre>${i.text}</pre></details>`;
      case "tool_use":
        return html`<div class="t-tool"><b>${i.name}</b><pre>${i.input}</pre></div>`;
      case "tool_result":
        return html`<details class="t-result${i.isError ? " error" : ""}"${i.isError ? html` open` : ""}><summary>${i.isError ? "error" : "result"}</summary><pre>${i.text}</pre></details>`;
      case "result":
        return html`<div class="t-final${i.isError ? " error" : ""}"><b>${i.subtype}</b> · ${i.turns ?? "?"} turns · ${
          i.durationMs !== undefined ? `${Math.round(i.durationMs / 60000)} min` : "?"
        } · ${i.costUsd !== undefined ? usd(i.costUsd) : "?"}${i.denials ? html` · <b class="warning">${i.denials} permission denial(s)</b>` : ""}<pre>${i.text}</pre></div>`;
    }
  })}</div>`;
}

/** A plain error page body. */
export function errorBody(message: string, detail?: readonly string[]): SafeHtml {
  return html`<p class="banner error">${message}</p>${detail?.length ? html`<ul>${detail.map((x) => html`<li><code>${x}</code></li>`)}</ul>` : ""}`;
}

