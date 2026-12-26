/**
 * Pieces every page shares: the page chrome, times, links and the small
 * inline formatting agent-written text gets.
 *
 * Everything is built with `html`, so text from prompts, transcripts, logs
 * and GitHub is escaped wherever it lands. None of it is rendered as
 * Markdown; {@link inlineText} only recognises backticks and `#123`, and
 * escapes every piece it emits.
 */
import type { Problem } from "../check.js";
import type { Config } from "../config.js";
import { githubUrl } from "../host.js";
import type { GhData } from "./ghdata.js";
import { relTime } from "./humanize.js";
import { html, type HtmlValue, type SafeHtml } from "./html.js";
import type { RefInfo } from "./project.js";
import type { SessionResult } from "./runs.js";

/** GitHub data as the server's cache holds it. */
export interface GhState {
  data?: GhData;
  /** The last refresh's failure, if it failed. */
  error?: string;
}

/** What every page's chrome shows. */
export interface Chrome {
  project: string;
  ref: RefInfo;
  /** Set in dev mode: the config file read from outside the control repo. */
  externalConfig?: string;
  /** The CSRF token for forms on this page. */
  csrf: string;
  now: Date;
  gh: GhState;
  /** Seconds between automatic reloads; absent for pages that must not reload (forms). */
  refreshSeconds?: number;
  /** The page uses the window's full width (the backlog board). */
  wide?: boolean;
  /** One of several projects on this server: link back to the list. */
  allProjects?: boolean;
}

const NAV: [string, string][] = [
  ["/", "Home"],
  ["/prs", "Pull requests"],
  ["/beans", "Backlog"],
  ["/runs", "Runs"],
  ["/lanes", "Lanes"],
  ["/config", "Config"],
];

/** `2026-11-28T18:08:42-08:00` → `2026-11-28 18:08`. */
export function fmtTime(iso: string | undefined): string {
  return iso ? iso.slice(0, 16).replace("T", " ") : "";
}

/** A relative time, with the absolute one on hover. */
export function when(at: string | Date, now: Date): SafeHtml {
  const iso = typeof at === "string" ? at : localIso(at);
  return html`<time datetime="${iso}" title="${fmtTime(iso)}">${relTime(at, now)}</time>`;
}

/** `d` as ISO-8601 in the host's time zone, matching the run logs' timestamps. */
export function localIso(d: Date): string {
  const off = -d.getTimezoneOffset();
  const pad = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, "0");
  const local = new Date(d.getTime() + off * 60_000).toISOString().slice(0, 19);
  return `${local}${off >= 0 ? "+" : "-"}${pad(off / 60)}:${pad(off % 60)}`;
}

/** Dollars with cents. */
export const usd = (n: number) => `$${n.toFixed(2)}`;
/** A link to a role's page. */
export const roleLink = (role: string) => html`<a href="/roles/${encodeURIComponent(role)}">${role}</a>`;
/** A pull request's GitHub URL. */
export const prUrl = (config: Config, n: number) => `${githubUrl()}/${config.repos[0]}/pull/${n}`;
/** A link to a pull request on GitHub. */
export const prLink = (config: Config, n: number, label?: string) => html`<a href="${prUrl(config, n)}" rel="noreferrer">${label ?? `#${n}`}</a>`;
/** A link to a run's page. */
export const runLink = (id: string, label: HtmlValue) => html`<a href="/runs/${id}">${label}</a>`;

/** A session's result in words, as a small tag. */
export function resultTag(r: SessionResult): SafeHtml {
  const text =
    r.kind === "reviewed"
      ? r.verdict === "approve"
        ? `approved #${r.pr}`
        : r.verdict === "reject"
          ? `rejected #${r.pr}`
          : r.verdict === "changes"
            ? `asked for changes on #${r.pr}`
            : `peer-reviewed #${r.pr}`
      : r.kind === "opened"
        ? `opened #${r.pr}`
        : r.kind === "updated"
          ? `pushed to #${r.pr}`
          : r.kind === "noop"
            ? "nothing to do"
            : r.kind === "blocked"
              ? "blocked"
              : "no result";
  const tone = r.kind === "blocked" || r.kind === "none" ? "bad" : r.kind === "noop" ? "quiet" : "";
  return html`<span class="tag ${tone}" title="${r.reason ?? ""}">${text}</span>`;
}

/**
 * Agent-written prose as safe markup: backtick spans become `<code>`, `#123`
 * links to the PR or issue, `**` emphasis markers are dropped. Every piece is
 * escaped.
 */
export function inlineText(config: Config, text: string): SafeHtml {
  const parts: HtmlValue[] = [];
  const re = /`([^`\n]+)`|#(\d{1,6})\b/g;
  const plain = text.replaceAll("**", "");
  let last = 0;
  for (const m of plain.matchAll(re)) {
    parts.push(plain.slice(last, m.index));
    if (m[1] !== undefined) parts.push(html`<code>${m[1]}</code>`);
    else parts.push(html`<a href="${githubUrl()}/${config.repos[0]}/issues/${m[2]!}" rel="noreferrer">#${m[2]!}</a>`);
    last = m.index! + m[0].length;
  }
  parts.push(plain.slice(last));
  return html`${parts}`;
}

/** A bulleted list of check problems. */
export function problemList(ps: readonly Problem[]): SafeHtml {
  return html`<ul class="problems">${ps.map((p) => html`<li class="${p.level}">${p.message}</li>`)}</ul>`;
}

/** One sentence on how fresh the GitHub data is, or null when it is fresh and fine. */
export function freshness(gh: GhState, now: Date): SafeHtml | null {
  if (!gh.data) {
    return gh.error
      ? html`<p class="notice bad">Couldn't reach GitHub (${gh.error}), so pull requests and agents' log entries are missing. It will try again on the next load.</p>`
      : html`<p class="notice">Still reading GitHub; pull requests and log entries will appear on the next load.</p>`;
  }
  const age = now.getTime() - Date.parse(gh.data.fetchedAt);
  if (gh.error) return html`<p class="notice">GitHub data is from ${when(gh.data.fetchedAt, now)}; the last refresh failed (${gh.error}).</p>`;
  if (age > 5 * 60_000) return html`<p class="notice">GitHub data is from ${when(gh.data.fetchedAt, now)}.</p>`;
  return null;
}

/** A whole page around `body`. */
export function layout(chrome: Chrome, title: string, active: string, body: HtmlValue): SafeHtml {
  const gh = chrome.gh.data;
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${chrome.refreshSeconds ? html`<meta http-equiv="refresh" content="${chrome.refreshSeconds}">` : ""}
<title>${title} – crew – ${chrome.project}</title><link rel="stylesheet" href="/static/style.css"><link rel="icon" type="image/svg+xml" href="/static/crew.svg"></head>
<body><header class="top">${chrome.allProjects ? html`<a class="up" href="/p/">All projects</a>` : ""}<a class="brand" href="/"><img class="mark" src="/static/crew.svg" alt="" width="24" height="24">${chrome.project}<span> crew</span></a>
<nav aria-label="Sections">${NAV.map(([href, label]) => html`<a href="${href}"${active === href ? html` aria-current="page"` : ""}>${label}</a>`)}</nav></header>
${chrome.externalConfig ? html`<p class="notice dev">Dev mode: the config is read from <code>${chrome.externalConfig}</code>, outside the control repo.</p>` : ""}
<main${chrome.wide ? html` class="wide"` : ""}>${body}</main>
<footer class="foot"><p>Reading <code>${chrome.ref.ref}</code> at <code>${chrome.ref.sha.slice(0, 8)}</code>, committed ${when(chrome.ref.date, chrome.now)}.
${gh ? html`GitHub read ${when(gh.fetchedAt, chrome.now)}.` : ""}
${chrome.refreshSeconds ? html`This page reloads itself every minute.` : ""}
<a href="/proposals">Proposals</a></p></footer></body></html>
`;
}

/** A plain error page body. */
export function errorBody(message: string, detail?: readonly string[]): SafeHtml {
  return html`<p class="notice bad">${message}</p>${detail?.length ? html`<ul>${detail.map((x) => html`<li><code>${x}</code></li>`)}</ul>` : ""}`;
}
