import { describe, expect, it } from "vitest";
import type { Run, Session } from "../src/dashboard/runs.js";
import { retroDigest } from "../src/retro.js";

const session = (o: Partial<Session> & { min: number }): Session => ({
  agent: "backend",
  model: "opus",
  task: "Mode: work",
  startedAt: "2026-12-31T10:00:00.000Z",
  endedAt: new Date(Date.parse("2026-12-31T10:00:00.000Z") + o.min * 60_000).toISOString(),
  exit: 0,
  costUsd: 1,
  result: { kind: "opened", pr: 1 },
  ...o,
});
const run = (id: string, sessions: Session[], events: Run["events"] = []): Run => ({
  id,
  command: "work-backend",
  startedAt: "2026-12-31T10:00:00.000Z",
  sessions,
  events,
  costUsd: 0,
  log: [],
});

describe("retroDigest", () => {
  it("sums each agent's sessions and lists the failed, blocked and longest with their run ids", () => {
    const d = retroDigest(
      [
        run("2026-12-31/100000-work-backend", [session({ min: 10 })]),
        run("2026-12-31/110000-work-backend", [session({ min: 90, exit: 1, costUsd: 4, result: { kind: "none" } })]),
        run("2026-12-31/120000-work-backend", [session({ min: 5, result: { kind: "blocked", reason: "401 Bad credentials" } })]),
        run("2026-12-31/130000-review", [session({ agent: "principal", min: 3, result: { kind: "reviewed", pr: 1, verdict: "changes" } })], [
          { at: "2026-12-31T13:05:00.000Z", kind: "escalated", pr: 1, text: "handed #1 to a human after 3 rounds" },
        ]),
      ],
      "/state/runs",
    );
    expect(d).toContain("4 runs. Each run id is a directory under /state/runs");
    expect(d).toContain("backend: 3 sessions, $6.00, 1.8 h; opened 1, none 1, blocked 1");
    expect(d).toMatch(/failed or no RESULT \(1\):\n {4}2026-12-31\/110000-work-backend 90 min \$4\.00 Mode: work/);
    expect(d).toContain(":: 401 Bad credentials");
    expect(d).toContain("principal: 1 sessions, $1.00, 0.1 h; reviewed 1; 1 changes verdicts");
    expect(d).toContain("2026-12-31/130000-review escalated: handed #1 to a human after 3 rounds");
  });
});
