import { describe, expect, it } from "vitest";
import { parseLoopLog, type Run, type Session } from "../../src/dashboard/runs.js";
import { agentToRole, outOfLanePrs, prOwners, roleStats } from "../../src/dashboard/stats.js";
import type { PrStatus } from "../../src/status.js";
import { baseDoc, cfg } from "../fixtures.js";

function titled() {
  const doc = baseDoc();
  doc.roles.backend.title = "backend-engineer";
  doc.roles.principal.title = "principal-engineer";
  return cfg(doc);
}
const c = titled();

function session(agent: string, result: Session["result"], over: Partial<Session> = {}): Session {
  return { agent, model: "m", task: "Mode: work", startedAt: "2026-11-28T10:00:00-08:00", exit: 0, costUsd: 1, result, ...over };
}

function run(id: string, startedAt: string, sessions: Session[], events: Run["events"] = []): Run {
  return { id, command: "work-x", startedAt, sessions, events, costUsd: sessions.reduce((a, s) => a + (s.costUsd ?? 0), 0), log: [] };
}

const RUNS: Run[] = [
  run("2026-11-28/100000-work-backend", "2026-11-28T10:00:00-08:00", [
    session("backend-engineer", { kind: "opened", pr: 5 }),
    session("principal-engineer", { kind: "reviewed", pr: 5, verdict: "changes" }, { costUsd: 2 }),
    session("backend-engineer", { kind: "updated", pr: 5 }, { costUsd: 0.5 }),
    session("principal-engineer", { kind: "reviewed", pr: 5, verdict: "approve" }, { costUsd: 2 }),
  ], [
    { at: "2026-11-28T10:30:00-08:00", kind: "flagged", pr: 5, text: "it touches keys" },
  ]),
  run("2026-11-27/100000-work-security", "2026-11-27T10:00:00-08:00", [
    session("security", { kind: "blocked", reason: "needs hardware" }),
    session("security", { kind: "none" }, { exit: 124, endedAt: "2026-11-27T11:30:00-08:00" }),
    { agent: "security", model: "m", task: "Mode: work", startedAt: "2026-11-27T12:00:00-08:00", result: { kind: "none" } },
  ], [
    { at: "2026-11-27T10:00:01-08:00", kind: "adopted", pr: 7, agent: "security", text: "adopting #7 (security)" },
    { at: "2026-11-27T10:00:02-08:00", kind: "escalated", pr: 7, text: "it has had 3 review rounds" },
    { at: "2026-11-27T10:00:03-08:00", kind: "escalated", pr: 99, text: "unknown PR" },
  ]),
  run("2026-11-20/100000-work-backend", "2026-11-20T10:00:00-08:00", [session("backend-engineer", { kind: "noop" })]),
];

describe("agentToRole", () => {
  it("maps a title or a key to the role", () => {
    expect(agentToRole(c, "backend-engineer")).toBe("backend");
    expect(agentToRole(c, "security")).toBe("security");
    expect(agentToRole(c, "nobody")).toBeNull();
  });
});

describe("prOwners", () => {
  it("attributes PRs from author sessions and adoption, with open PR rows winning", () => {
    const rows: PrStatus[] = [
      { repo: "acme/app", number: 7, title: "t", role: "backend", state: "changes", rounds: 1, restarts: 0, lastMarker: null },
    ];
    expect(prOwners(c, RUNS, [])).toEqual(new Map([[5, "backend"], [7, "security"]]));
    expect(prOwners(c, RUNS, rows).get(7)).toBe("backend");
  });

  it("never attributes a PR to a reviewer", () => {
    expect([...prOwners(c, RUNS, []).values()]).not.toContain("principal");
  });
});

describe("roleStats", () => {
  const stats = roleStats(c, RUNS);

  it("has an entry for every role, reviewers included", () => {
    expect([...stats.keys()]).toEqual(["backend", "security", "principal"]);
  });

  it("counts results and cost, by day", () => {
    const b = stats.get("backend")!;
    expect(b.sessions).toBe(3);
    expect(b.results).toEqual({ opened: 1, updated: 1, reviewed: 0, noop: 1, blocked: 0, none: 0 });
    expect(b.costUsd).toBeCloseTo(2.5);
    expect(b.costByDay).toEqual({ "2026-11-28": 1.5, "2026-11-20": 1 });
    expect(stats.get("principal")!.costUsd).toBe(4);
  });

  it("lists recent sessions newest first", () => {
    expect(stats.get("backend")!.recent.map((r) => r.session.result.kind)).toEqual(["updated", "opened", "noop"]);
  });

  it("collects blocked and failed sessions, keeping unfinished ones apart", () => {
    const s = stats.get("security")!;
    expect(s.blocked.map((r) => r.session.result.reason)).toEqual(["needs hardware"]);
    expect(s.failed.map((r) => r.session.exit)).toEqual([124]);
    // No end line: still running, or the orchestrator was killed. Not a failure of the role.
    expect(s.unfinished).toHaveLength(1);
    expect(s.unfinished[0]!.session.endedAt).toBeUndefined();
  });

  it("attributes changes verdicts, flags and escalations to the PR's author", () => {
    expect(stats.get("backend")!.prSignals).toEqual([
      { runId: "2026-11-28/100000-work-backend", at: "2026-11-28T10:00:00-08:00", pr: 5, kind: "changes", reason: "" },
      { runId: "2026-11-28/100000-work-backend", at: "2026-11-28T10:30:00-08:00", pr: 5, kind: "flagged", reason: "it touches keys" },
    ]);
    expect(stats.get("security")!.prSignals.map((s) => [s.kind, s.pr])).toEqual([["escalated", 7]]);
    expect(stats.get("principal")!.prSignals).toEqual([]);
  });

  it("lists the PRs it was flagged for leaving its lane, the reviewer's judgement or an older run's file list", () => {
    const sig = (pr: number, reason: string) => ({ runId: "r", at: "2026-11-28T10:00:00-08:00", pr, kind: "flagged" as const, reason });
    expect(
      outOfLanePrs([
        sig(4, "the principal-engineer judged it outside the security-engineer lane; it touches keys, credentials or the wire (libs/k.rs)"),
        sig(1, "it changes files outside the security-engineer lane (libs/a.rs,libs/b.rs)"),
        sig(4, "the principal-engineer judged it outside the security-engineer lane"),
        sig(3, "it touches keys, credentials or the wire (libs/k.rs)"),
        { ...sig(2, "the principal-engineer judged it outside the security-engineer lane"), kind: "changes" as const },
      ]),
    ).toEqual([1, 4]);
  });

  it("ignores runs before since", () => {
    const s = roleStats(c, RUNS, { since: "2026-11-27T00:00:00-08:00" });
    expect(s.get("backend")!.sessions).toBe(2);
    expect(s.get("backend")!.costByDay).toEqual({ "2026-11-28": 1.5 });
  });
});

describe("an agent's health, read from the loop's own log lines", () => {
  it("counts a flag as out of lane, and a peer review as neither a failure nor a verdict", () => {
    const at = "2026-12-22T17:35:12.004Z [work backend]";
    const { sessions, events } = parseLoopLog(
      [
        `${at} adopting #5 (backend-engineer)`,
        `${at} → security (opus): Mode: peer-review 5`,
        `${at} ← security exit=0 api-equiv=$0.81 RESULT: reviewed #5`,
        `${at} #5 flagged for a human: the principal-engineer judged it outside the backend-engineer lane`,
      ].join("\n"),
    );
    const stats = roleStats(c, [run("2026-12-22/093503-work-backend", "2026-12-22T17:35:12.004Z", sessions, events)]);
    expect(stats.get("security")!.failed).toEqual([]);
    expect(stats.get("security")!.results.reviewed).toBe(1);
    expect(outOfLanePrs(stats.get("backend")!.prSignals)).toEqual([5]);
    expect(stats.get("backend")!.prSignals.map((x) => x.kind)).toEqual(["flagged"]);
  });
});
