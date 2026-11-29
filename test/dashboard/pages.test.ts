// The pages render text written by agents and by strangers on GitHub. These
// check that such text arrives escaped wherever it lands, for the pages that
// show the most of it.
import { describe, expect, it } from "vitest";
import { prsPage, rolePage, runPage, transcriptPage, type StatusState } from "../../src/dashboard/pages.js";
import type { RunDetail } from "../../src/dashboard/runs.js";
import { parseTranscript } from "../../src/dashboard/transcript.js";
import { cfg } from "../fixtures.js";

const EVIL = `<script>alert(1)</script><img src=x onerror=alert(2)>`;
const c = cfg();

function noRawMarkup(out: string) {
  expect(out).not.toContain("<script");
  expect(out).not.toContain("<img");
  expect(out).toContain("&lt;script&gt;");
}

describe("pages escape untrusted text", () => {
  it("in a role's prompt", () => {
    const status: StatusState = { loading: false, rows: [] };
    noRawMarkup(rolePage({ config: c, name: "backend", prompt: EVIL, stats: undefined, prs: [], status, days: 7 }).value);
  });

  it("in PR titles and GitHub errors", () => {
    const rows = [{ repo: "acme/app", number: 3, title: EVIL, role: "backend", state: "changes" as const, rounds: 1, restarts: 0, lastMarker: null }];
    noRawMarkup(prsPage(c, { loading: false, rows, error: EVIL }).value);
  });

  it("in a run's log, tasks, stderr and block reasons", () => {
    const run: RunDetail = {
      id: "2026-11-28/100000-work-backend",
      command: "work-backend",
      startedAt: "2026-11-28T10:00:00-08:00",
      sessions: [
        { id: "100001-backend", agent: EVIL, model: EVIL, task: EVIL, startedAt: "2026-11-28T10:00:01-08:00", result: { kind: "blocked", reason: EVIL } },
      ],
      events: [{ at: "2026-11-28T10:00:02-08:00", kind: "flagged", pr: 1, text: EVIL }],
      costUsd: 0,
      log: [EVIL],
      tasks: { "100001-backend": EVIL },
      stderr: { "100001-backend": EVIL },
    };
    noRawMarkup(runPage(run, () => null).value);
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
