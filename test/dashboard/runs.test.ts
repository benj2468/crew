import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { matchSessionIds, parseLoopLog, parseResult, WayfinderRunSource, type Session } from "../../src/dashboard/runs.js";

describe("parseResult", () => {
  it("reads each result kind", () => {
    expect(parseResult("RESULT: noop")).toEqual({ kind: "noop" });
    expect(parseResult("RESULT: opened #162")).toEqual({ kind: "opened", pr: 162 });
    expect(parseResult("RESULT: updated #12")).toEqual({ kind: "updated", pr: 12 });
    expect(parseResult("RESULT: reviewed #156 approve")).toEqual({ kind: "reviewed", pr: 156, verdict: "approve" });
    expect(parseResult("RESULT: reviewed #156 reject")).toEqual({ kind: "reviewed", pr: 156, verdict: "reject" });
    expect(parseResult("RESULT: reviewed #9 changes")).toEqual({ kind: "reviewed", pr: 9, verdict: "changes" });
    expect(parseResult("RESULT: reviewed #9")).toEqual({ kind: "reviewed", pr: 9 }); // a peer review
    expect(parseResult("RESULT: blocked needs a board to test on")).toEqual({ kind: "blocked", reason: "needs a board to test on" });
  });

  it("is none for a missing or unknown result", () => {
    expect(parseResult("<no RESULT line>")).toEqual({ kind: "none" });
    expect(parseResult(undefined)).toEqual({ kind: "none" });
    expect(parseResult("RESULT: exploded")).toEqual({ kind: "none" });
  });
});

const LOG = `2026-11-28T18:08:42-08:00 [work ml] agents from origin/main (3ff3a47333bc95a5f83ef1131b60f961302ee3fd), logs in /x
2026-11-28T18:08:47-08:00 [work ml] #156 → agent::needs-review
2026-11-28T18:08:59-08:00 [work ml] → principal-engineer (opus): Mode: review 156 round=1/3 restarts=0/1
2026-11-28T18:12:12-08:00 [work ml] ← principal-engineer exit=0 api-equiv=$0.9688422000000001 RESULT: reviewed #156 approve
2026-11-28T18:12:15-08:00 [work ml] #156 flagged for Ben: it changes files outside the security-engineer lane (a,b)
2026-11-28T18:12:16-08:00 [work ml] #156 → agent::approved
2026-11-28T18:12:24-08:00 [work ml] → ml-engineer (sonnet): Mode: work
2026-11-28T18:18:19-08:00 [work ml] ← ml-engineer exit=0 api-equiv=$0.91 RESULT: opened #162
2026-11-28T18:18:23-08:00 [work ml] adopting #162 (ml-engineer)
2026-11-28T18:19:00-08:00 [work ml] #133 escalated: it has had 3 review rounds
2026-11-28T18:19:01-08:00 [work ml] → ml-engineer (sonnet): Mode: respond 133
2026-11-28T18:20:00-08:00 [work ml] ← ml-engineer exit=124 api-equiv=$? <no RESULT line>
2026-11-28T18:23:21-08:00 [work ml] done
`;

describe("parseLoopLog", () => {
  const parsed = parseLoopLog(LOG);

  it("takes the start time from the first line", () => {
    expect(parsed.startedAt).toBe("2026-11-28T18:08:42-08:00");
  });

  it("pairs session starts and ends", () => {
    expect(parsed.sessions).toEqual([
      {
        agent: "principal-engineer",
        model: "opus",
        task: "Mode: review 156 round=1/3 restarts=0/1",
        startedAt: "2026-11-28T18:08:59-08:00",
        endedAt: "2026-11-28T18:12:12-08:00",
        exit: 0,
        costUsd: 0.9688422000000001,
        result: { kind: "reviewed", pr: 156, verdict: "approve" },
      },
      {
        agent: "ml-engineer",
        model: "sonnet",
        task: "Mode: work",
        startedAt: "2026-11-28T18:12:24-08:00",
        endedAt: "2026-11-28T18:18:19-08:00",
        exit: 0,
        costUsd: 0.91,
        result: { kind: "opened", pr: 162 },
      },
      {
        agent: "ml-engineer",
        model: "sonnet",
        task: "Mode: respond 133",
        startedAt: "2026-11-28T18:19:01-08:00",
        endedAt: "2026-11-28T18:20:00-08:00",
        exit: 124,
        result: { kind: "none" },
      },
    ]);
  });

  it("classifies orchestrator events", () => {
    const kinds = parsed.events.map((e) => [e.kind, e.pr ?? null]);
    expect(kinds).toEqual([
      ["other", null],
      ["label", 156],
      ["flagged", 156],
      ["label", 156],
      ["adopted", 162],
      ["escalated", 133],
      ["other", null],
    ]);
    expect(parsed.events[1]).toMatchObject({ label: "agent::needs-review" });
    expect(parsed.events[2]!.text).toMatch(/outside the security-engineer lane/);
    expect(parsed.events[4]).toMatchObject({ agent: "ml-engineer" });
    expect(parsed.events[5]!.text).toBe("it has had 3 review rounds");
  });

  it("reads the older cost= spelling, WIP limits, lock skips and fatals", () => {
    const p = parseLoopLog(
      [
        "2026-11-26T16:03:00-08:00 [ml] → ml-engineer (sonnet): Mode: work",
        "2026-11-26T16:10:00-08:00 [ml] ← ml-engineer exit=0 cost=$1.30 RESULT: opened #116",
        "2026-11-26T16:11:00-08:00 [work routing] routing-engineer is at the WIP limit (2/2) with no unanswered feedback; nothing to do",
        "2026-11-26T16:12:00-08:00 [work ml] another run still holds the lock after 0s; skipping",
        "2026-11-26T16:13:00-08:00 [ml] FATAL: only 5G free (< 6G); run 'just clean' in a worktree",
        "2026-11-26T16:14:00-08:00 [ml] WARN: ml-engineer session loaded MCP servers despite --strict-mcp-config: gmail",
        "2026-11-26T16:15:00-08:00 [review] #12: principal restarted the review cycle (1/1)",
        "not a log line",
      ].join("\n"),
    );
    expect(p.sessions[0]).toMatchObject({ costUsd: 1.3, result: { kind: "opened", pr: 116 } });
    expect(p.events.map((e) => e.kind)).toEqual(["wip-limit", "lock-skip", "fatal", "warn", "restart"]);
    expect(p.events[0]).toMatchObject({ agent: "routing-engineer" });
    expect(p.events[4]).toMatchObject({ pr: 12 });
  });

  it("reads crew's own wording of flags and restarts", () => {
    const p = parseLoopLog(
      [
        "2026-12-22T17:37:35.522Z [work marketing] #482 flagged for a human: the principal-engineer judged it outside the routing-engineer lane",
        "2026-12-22T17:38:35.522Z [work marketing] #12: the principal-engineer restarted the review cycle (1/1)",
      ].join("\n"),
    );
    expect(p.events).toMatchObject([
      { kind: "flagged", pr: 482, text: "the principal-engineer judged it outside the routing-engineer lane" },
      { kind: "restart", pr: 12 },
    ]);
  });

  it("leaves a session that never ended open, with result none", () => {
    const p = parseLoopLog("2026-11-26T16:03:00-08:00 [ml] → ml-engineer (sonnet): Mode: work\n");
    expect(p.sessions).toEqual([
      { agent: "ml-engineer", model: "sonnet", task: "Mode: work", startedAt: "2026-11-26T16:03:00-08:00", result: { kind: "none" } },
    ]);
  });

  it("parses an empty log", () => {
    expect(parseLoopLog("")).toEqual({ sessions: [], events: [] });
  });
});

describe("matchSessionIds", () => {
  const s = (agent: string): Session => ({ agent, model: "m", task: "t", startedAt: "x", result: { kind: "none" } });

  it("gives the k-th session of an agent its k-th stem in time order", () => {
    const sessions = [s("principal-engineer"), s("ml-engineer"), s("principal-engineer")];
    const stems = ["181842-principal-engineer", "180859-principal-engineer", "181224-ml-engineer"];
    expect(matchSessionIds(sessions, stems).map((x) => x.id)).toEqual([
      "180859-principal-engineer",
      "181224-ml-engineer",
      "181842-principal-engineer",
    ]);
  });

  it("leaves a session with no file id-less", () => {
    expect(matchSessionIds([s("ml-engineer")], [])[0]!.id).toBeUndefined();
  });
});

describe("WayfinderRunSource", () => {
  let dir: string;
  let src: WayfinderRunSource;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "crew-runs-"));
    const run = join(dir, "2026-11-28", "180839-work-ml");
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, "loop.log"), LOG);
    writeFileSync(join(run, "180859-principal-engineer.task"), "Mode: review 156\nmore");
    writeFileSync(join(run, "180859-principal-engineer.jsonl"), '{"type":"result"}\n');
    writeFileSync(join(run, "180859-principal-engineer.stderr"), "warning\n");
    writeFileSync(join(run, "181224-ml-engineer.task"), "Mode: work");
    const older = join(dir, "2026-11-27", "082001-work-security");
    mkdirSync(older, { recursive: true });
    writeFileSync(join(older, "loop.log"), "2026-11-27T08:20:01-08:00 [work security] another run still holds the lock after 0s; skipping\n");
    const noLog = join(dir, "2026-11-27", "090000-sweep");
    mkdirSync(noLog, { recursive: true });
    mkdirSync(join(dir, "not-a-date"), { recursive: true });
    src = new WayfinderRunSource(dir);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("lists runs newest first, with sessions, ids and cost", async () => {
    const runs = await src.listRuns();
    expect(runs.map((r) => r.id)).toEqual(["2026-11-28/180839-work-ml", "2026-11-27/090000-sweep", "2026-11-27/082001-work-security"]);
    const [ml] = runs;
    expect(ml!.command).toBe("work-ml");
    expect(ml!.startedAt).toBe("2026-11-28T18:08:42-08:00");
    expect(ml!.sessions.map((s) => s.id)).toEqual(["180859-principal-engineer", "181224-ml-engineer", undefined]);
    expect(ml!.costUsd).toBeCloseTo(0.9688422 + 0.91);
    expect(ml!.log).toHaveLength(13);
  });

  it("dates a run with no loop.log from its directory name", async () => {
    const runs = await src.listRuns();
    expect(runs[1]).toMatchObject({ command: "sweep", startedAt: "2026-11-27T09:00:00", sessions: [], events: [] });
  });

  it("returns a run with its tasks and stderr", async () => {
    const r = await src.getRun("2026-11-28/180839-work-ml");
    expect(r!.tasks["180859-principal-engineer"]).toBe("Mode: review 156\nmore");
    expect(r!.stderr["180859-principal-engineer"]).toBe("warning\n");
    expect(r!.tasks["181224-ml-engineer"]).toBe("Mode: work");
  });

  it("reads a transcript", async () => {
    expect(await src.readTranscript("2026-11-28/180839-work-ml", "180859-principal-engineer")).toBe('{"type":"result"}\n');
    expect(await src.readTranscript("2026-11-28/180839-work-ml", "181224-ml-engineer")).toBeNull();
  });

  it("refuses malformed and traversing ids without touching the filesystem", async () => {
    expect(await src.getRun("../../etc/passwd")).toBeNull();
    expect(await src.getRun("2026-11-28/../2026-11-27/082001-work-security")).toBeNull();
    expect(await src.getRun("2026-11-28/999999-nope")).toBeNull();
    expect(await src.readTranscript("2026-11-28/180839-work-ml", "../loop")).toBeNull();
    expect(await src.readTranscript("2026-11-28/180839-work-ml", "180859-principal-engineer/../../x")).toBeNull();
  });

  it("lists nothing for a missing directory", async () => {
    expect(await new WayfinderRunSource(join(dir, "absent")).listRuns()).toEqual([]);
  });
});
