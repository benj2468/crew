// The pages render text written by agents and by strangers on GitHub. These
// check that such text arrives escaped wherever it lands, for the pages that
// show the most of it.
import { describe, expect, it } from "vitest";
import type { GhData } from "../../src/dashboard/ghdata.js";
import { homePage, rolePage } from "../../src/dashboard/home.js";
import { agentCards, buildAttention, buildFeed, type OverviewInput } from "../../src/dashboard/overview.js";
import { prsPage, runPage, transcriptPage } from "../../src/dashboard/pages.js";
import type { RunDetail } from "../../src/dashboard/runs.js";
import { parseTranscript } from "../../src/dashboard/transcript.js";
import { inlineText } from "../../src/dashboard/ui.js";
import { baseDoc, cfg } from "../fixtures.js";

const EVIL = `<script>alert(1)</script><img src=x onerror=alert(2)>`;
const doc = baseDoc();
doc.schedule = { backend: "0 * * * *" };
const c = cfg(doc);
const NOW = new Date("2026-11-28T20:00:00-08:00");

function noRawMarkup(out: string) {
  expect(out).not.toContain("<script");
  expect(out).not.toContain("<img");
  expect(out).toContain("&lt;script&gt;");
}

const gh: GhData = {
  fetchedAt: "2026-11-28T19:59:00-08:00",
  statuses: [{ repo: "acme/app", number: 3, title: EVIL, role: "backend", state: "needs-human", rounds: 1, restarts: 0, lastMarker: null }],
  posts: [{ pr: 3, at: "2026-11-28T19:00:00-08:00", kind: "agent", agent: "principal", body: `Ben to confirm: ${EVIL}`, url: "https://github.com/acme/app/pull/3" }],
  logs: { backend: { done: EVIL, next: `\`${EVIL}\` and #12`, blocked: EVIL, at: "2026-11-28T19:00:00-08:00", url: "https://x" } },
  closed: [{ repo: "acme/app", number: 2, title: EVIL, role: "backend", merged: true, closedAt: "2026-11-28T19:30:00-08:00", url: "https://x" }],
};

const run: RunDetail = {
  id: "2026-11-28/100000-work-backend",
  command: "work-backend",
  startedAt: "2026-11-28T19:00:00-08:00",
  sessions: [
    {
      id: "100001-backend",
      agent: EVIL,
      model: EVIL,
      task: EVIL,
      startedAt: "2026-11-28T19:00:01-08:00",
      endedAt: "2026-11-28T19:10:01-08:00",
      result: { kind: "blocked", reason: EVIL },
    },
  ],
  events: [{ at: "2026-11-28T19:00:02-08:00", kind: "flagged", pr: 3, text: EVIL }],
  costUsd: 0,
  log: [EVIL],
  tasks: { "100001-backend": EVIL },
  stderr: { "100001-backend": EVIL },
};

const input: OverviewInput = { config: c, now: NOW, runs: [run], gh, problems: [{ level: "error", message: EVIL }] };

describe("pages escape untrusted text", () => {
  it("on the home page: questions, log entries, the feed and PR titles", () => {
    const out = homePage({
      config: c,
      now: NOW,
      attention: buildAttention(input),
      cards: agentCards(input),
      feed: buildFeed(input, new Date("2026-11-28T00:00:00-08:00")),
      since: null,
      notes: { errors: [], warnings: [] },
      gh: { data: gh, error: EVIL },
    }).value;
    noRawMarkup(out);
  });

  it("on a role page, including every prompt part", () => {
    const card = agentCards(input).find((x) => x.role === "backend")!;
    const out = rolePage({
      config: c,
      name: "backend",
      now: NOW,
      card,
      summary: { opened: 0, merged: 0, prs: 0, roundsPerPr: null, blocked: 1, failed: 0 },
      insights: [{ kind: "blocked", text: EVIL, advice: EVIL, detail: [EVIL] }],
      prompt: [
        { part: "preamble", path: EVIL, text: EVIL },
        { part: "role", path: "agents/backend.md", text: EVIL },
      ],
      prs: gh.statuses,
      recent: [{ runId: run.id, session: run.sessions[0]! }],
    }).value;
    noRawMarkup(out);
  });

  it("in PR titles and GitHub errors", () => {
    noRawMarkup(prsPage(c, { data: gh, error: EVIL }, NOW).value);
  });

  it("in a run's log, tasks, stderr and block reasons", () => {
    noRawMarkup(runPage(c, run, () => null, NOW).value);
  });

  it("in a transcript's text, tool calls and results", () => {
    const line = (o: unknown) => JSON.stringify(o);
    const t = parseTranscript(
      [
        line({ type: "system", subtype: "init", model: EVIL, cwd: EVIL, mcp_servers: [{ name: EVIL }] }),
        line({
          type: "assistant",
          message: { content: [{ type: "text", text: EVIL }, { type: "tool_use", id: "1", name: EVIL, input: { command: EVIL } }] },
        }),
        line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1", content: EVIL }] } }),
        line({ type: "result", subtype: EVIL, result: EVIL }),
      ].join("\n"),
    );
    noRawMarkup(transcriptPage("2026-11-28/100000-work-backend", "100001-backend", t).value);
  });
});

describe("inlineText", () => {
  it("formats code spans and PR references, and escapes the rest", () => {
    expect(inlineText(c, "**Done:** fixed `a<b` in #12 & more").value).toBe(
      `Done: fixed <code>a&lt;b</code> in <a href="https://github.com/acme/app/issues/12" rel="noreferrer">#12</a> &amp; more`,
    );
  });
});
