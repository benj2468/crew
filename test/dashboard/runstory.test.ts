import { describe, expect, it } from "vitest";
import { liveRunId } from "../../src/dashboard/overview.js";
import { runsPage } from "../../src/dashboard/pages.js";
import { parseLoopLog, type Run } from "../../src/dashboard/runs.js";
import { runStory, stepWords, type Thread } from "../../src/dashboard/runstory.js";
import { agentToRole, prOwners } from "../../src/dashboard/stats.js";
import { baseDoc, cfg } from "../fixtures.js";

/** A run from log messages, one a minute. */
function run(command: string, msgs: string[]): Run {
  const text = msgs.map((m, i) => `2026-12-22T17:${String(i).padStart(2, "0")}:00.000Z [${command}] ${m}`).join("\n");
  const { sessions, events } = parseLoopLog(text);
  return { id: `2026-12-22/093503-${command}`, command, startedAt: "2026-12-22T17:00:00.000Z", sessions, events, costUsd: 0, log: [] };
}
const session = (agent: string, task: string, result: string) => [`→ ${agent} (opus): ${task}`, `← ${agent} exit=0 api-equiv=$1.00 RESULT: ${result}`];
const words = (t: Thread) => t.steps.map((s, i) => `${s.agent} ${stepWords(t.steps, i)}`);

// Breadth first, as the loop runs it: #7 and #8 interleave.
const TURN = run("work-backend", [
  "adopting #7 (security)",
  "#7 → crew::needs-review",
  ...session("principal", "Mode: review 7 round=1/3 restarts=0/1", "reviewed #7 changes"),
  "#7 → crew::changes",
  ...session("principal", "Mode: review 8 round=1/3 restarts=0/1", "reviewed #8 approve"),
  "#8 flagged for a human: the principal judged it outside the security lane",
  "#8 → crew::approved",
  ...session("security", "Mode: respond 7", "updated #7"),
  "#7 → crew::needs-review",
  ...session("principal", "Mode: review 7 round=2/3 restarts=0/1", "reviewed #7 approve"),
  "#7 → crew::approved",
  "#6 escalated: it has had 3 review rounds",
  ...session("backend", "Mode: work", "opened #9"),
  "adopting #9 (backend)",
  "#9 → crew::needs-review",
  ...session("principal", "Mode: review 9 round=1/3 restarts=0/1", "reviewed #9 approve"),
  ...session("security", "Mode: peer-review 9", "reviewed #9"),
  ...session("principal", "Mode: review 9 round=2/3 restarts=0/1", "reviewed #9 changes"),
  "#9 → crew::changes",
  ...session("principal", "Mode: review 10 round=1/3 restarts=0/1", "reviewed #10 reject"),
  "done",
]);

describe("runStory", () => {
  const st = runStory(TURN);

  it("puts each PR's interleaved steps back together, before the owner's turn", () => {
    expect(st.owner).toBe("backend");
    expect(st.before.map((t) => t.pr)).toEqual([7, 8, 6]);
    expect(words(st.before[0]!)).toEqual(["principal asked for changes", "security pushed changes", "principal approved"]);
    expect(st.before[0]!.end).toEqual({ kind: "label", label: "crew::approved" });
    expect(st.before[1]!.end).toEqual({ kind: "human", reason: "the principal judged it outside the security lane" });
  });

  it("keeps a PR that was sent to a human without a session", () => {
    expect(st.before[2]).toEqual({ pr: 6, steps: [], end: { kind: "human", reason: "it has had 3 review rounds" } });
  });

  it("follows the PR the owner opened from its own session on", () => {
    if (st.own?.kind !== "ran") throw new Error("the owner's session ran");
    expect(words(st.own.thread!)).toEqual([
      "backend opened it",
      "principal approved, and asked for a peer review",
      "security gave a peer review",
      "principal asked for changes",
    ]);
    expect(st.own.thread!.end).toEqual({ kind: "label", label: "crew::changes" });
    expect(st.after.map((t) => [t.pr, t.end])).toEqual([[10, { kind: "closed" }]]);
  });

  it("hands what a turn opened to the review pass, which is a run of its own", () => {
    const turn = runStory(run("work-backend", [...session("backend", "Mode: work", "opened #9"), "done"]));
    expect(turn).toMatchObject({ before: [], after: [], own: { kind: "ran", thread: { pr: 9, end: { kind: "to-review" } } } });
    const pass = runStory(run("review", [...session("principal", "Mode: review 9 round=1/3 restarts=0/1", "reviewed #9 approve"), "#9 → crew::approved"]));
    expect(pass).toMatchObject({ owner: null, own: null, before: [{ pr: 9, end: { kind: "label" } }] });
  });

  it("says why the owner's session did not run", () => {
    const review = session("principal", "Mode: review 7 round=1/3 restarts=0/1", "reviewed #7 approve");
    const limit = runStory(run("work-backend", [...review, "backend is at the WIP limit (2/2) with no unanswered feedback; nothing to do"]));
    expect(limit.own).toEqual({ kind: "wip-limit" });
    expect(limit.before).toHaveLength(1);
    const died = runStory(run("work-backend", ["FATAL: HttpError: rate limit"]));
    expect(died).toMatchObject({ own: { kind: "not-reached" }, fatal: true });
  });

  it("claims no outcome while a session has not finished", () => {
    const live = runStory(run("work-backend", ["#7 → crew::needs-review", "→ principal (opus): Mode: review 7 round=1/3 restarts=0/1"]));
    expect(live.before[0]!.end).toBeUndefined();
    expect(words(live.before[0]!)).toEqual(["principal has not finished"]);
  });

  it("has no owner for a sweep, and keeps its session", () => {
    const sweep = runStory(run("sweep", session("principal", "Mode: sweep", "noop")));
    expect(sweep).toMatchObject({ owner: null, own: null, before: [], after: [] });
    expect(sweep.other).toHaveLength(1);
  });
});

describe("runsPage", () => {
  it("says whose turn it was, who wrote each PR and who had it last", () => {
    const c = cfg(baseDoc());
    const out = runsPage({
      config: c,
      now: new Date("2026-12-22T20:00:00Z"),
      runs: [TURN],
      roleOf: (a) => agentToRole(c, a),
      owners: prOwners(c, [TURN], []),
      liveRun: null,
      filter: {},
      costByDay: new Map(),
      total: 1,
    }).value;
    const text = out.replace(/<[^>]*>/g, "").replace(/\s+/g, " ");
    expect(text).toContain("backend's turn".replace("'", "&#39;"));
    expect(text).toMatch(/#7 by security principal asked for changes\s?security pushed changes\s?principal approved/);
    expect(text).toContain("you (the reviewer judged it outside its lane)");
    expect(text).toContain("back to backend");
  });

  it("says a live run has yet to get to the owner's work, and an abandoned one never did", () => {
    const c = cfg(baseDoc());
    const live = run("work-backend", ["→ principal (opus): Mode: review 7 round=1/3 restarts=0/1"]);
    const page = (liveRun: string | null) =>
      runsPage({ config: c, now: new Date(), runs: [live], roleOf: (a) => a, owners: new Map(), liveRun, filter: {}, costByDay: new Map(), total: 1 }).value;
    expect(page(live.id)).toMatch(/is on it now[\s\S]*up next, once the pull requests above are done/);
    expect(page(null)).toMatch(/has not finished[\s\S]*not reached/);
  });
});

describe("liveRunId", () => {
  const c = cfg(baseDoc());
  const soon = new Date("2026-12-22T17:20:00Z");
  const review = session("principal", "Mode: review 7 round=1/3 restarts=0/1", "reviewed #7 approve");

  it("is the newest run until it logs its end, even between sessions", () => {
    const r = run("work-backend", review);
    expect(liveRunId(c, [r], soon)).toBe(r.id);
    expect(liveRunId(c, [run("work-backend", [...review, "done"])], soon)).toBeNull();
    expect(liveRunId(c, [run("work-backend", ["FATAL: x"])], soon)).toBeNull();
    expect(liveRunId(c, [], soon)).toBeNull();
  });

  it("gives up on a run silent past the session limit, or one a later run followed", () => {
    const r = run("work-backend", review);
    expect(liveRunId(c, [r], new Date("2026-12-23T17:20:00Z"))).toBeNull();
    const later = { ...run("work-security", [...review, "done"]), startedAt: "2026-12-22T17:10:00.000Z" };
    expect(liveRunId(c, [later, r], soon)).toBeNull();
  });
});
