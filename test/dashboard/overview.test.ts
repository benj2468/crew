import { describe, expect, it } from "vitest";
import type { Problem } from "../../src/check.js";
import type { GhData } from "../../src/dashboard/ghdata.js";
import { agentCards, buildAttention, buildFeed, configNotes, currentRuns, roleReport, type OverviewInput } from "../../src/dashboard/overview.js";
import type { Run, Session } from "../../src/dashboard/runs.js";
import type { PrStatus } from "../../src/status.js";
import { baseDoc, cfg } from "../fixtures.js";

function teamCfg() {
  const doc = baseDoc();
  doc.agentLogins = ["crew-app[bot]"];
  doc.roles.backend.title = "backend-engineer";
  doc.roles.security.title = "security-engineer";
  doc.roles.principal.title = "principal-engineer";
  doc.roles.web = { kind: "author", title: "web-engineer", prompt: "agents/web.md", model: "sonnet", lane: "The docs site." };
  doc.schedule = { backend: "0 * * * *", security: "20 * * * *", web: "50 * * * *" };
  return cfg(doc);
}
const c = teamCfg();
const NOW = new Date("2026-11-28T20:00:00-08:00");
const T = (hhmm: string, day = "2026-11-28") => `${day}T${hhmm}:00-08:00`;

function s(agent: string, task: string, start: string, end: string | undefined, result: Session["result"], cost = 1): Session {
  const x: Session = { agent, model: "m", task, startedAt: start, result, costUsd: cost, exit: 0 };
  if (end) x.endedAt = end;
  return x;
}
function run(id: string, startedAt: string, sessions: Session[], events: Run["events"] = []): Run {
  return { id, command: id.split("-").slice(1).join("-"), startedAt, sessions, events, costUsd: 0, log: [] };
}

const RUNS: Run[] = [
  run(
    "2026-11-28/192000-work-security",
    T("19:20"),
    [s("security-engineer", "Mode: work", T("19:20"), T("19:28"), { kind: "blocked", reason: "needs a board" })],
  ),
  run(
    "2026-11-28/190000-work-backend",
    T("19:00"),
    [
      s("backend-engineer", "Mode: work", T("19:00"), T("19:10"), { kind: "opened", pr: 5 }),
      s("principal-engineer", "Mode: review 5 round=1/3", T("19:10"), T("19:12"), { kind: "reviewed", pr: 5, verdict: "changes" }, 2),
      s("backend-engineer", "Mode: respond 5", T("19:12"), T("19:15"), { kind: "updated", pr: 5 }),
      s("principal-engineer", "Mode: review 5 round=2/3", T("19:15"), T("19:16"), { kind: "reviewed", pr: 5, verdict: "approve" }, 2),
    ],
    [{ at: T("19:17"), kind: "flagged", pr: 5, text: "the principal-engineer judged it outside the backend-engineer lane" }],
  ),
  run("2026-11-28/120000-work-security", T("12:00"), [
    { ...s("security-engineer", "Mode: work", T("12:00"), T("13:30"), { kind: "none" }), exit: 124 },
  ]),
  run("2026-11-28/080000-work-web", T("08:00"), [s("web-engineer", "Mode: work", T("08:00"), T("08:05"), { kind: "noop" })]),
];

const pr = (number: number, role: string, state: PrStatus["state"], title = `pr ${number}`): PrStatus => ({
  repo: "acme/app",
  number,
  title,
  role,
  state,
  rounds: 1,
  restarts: 0,
  lastMarker: null,
});

const GH: GhData = {
  fetchedAt: T("19:59"),
  statuses: [pr(5, "backend", "needs-human", "feat: thing"), pr(7, "security", "approved"), pr(9, "web", "needs-review")],
  posts: [
    {
      pr: 5,
      at: T("19:17"),
      kind: "agent",
      agent: "principal-engineer",
      body: "Ben to confirm: the auth change is intended.",
      url: "https://github.com/acme/app/pull/5#r",
    },
  ],
  logs: {
    security: { agent: "security-engineer", done: "tried", next: "wait", blocked: "waits on a board to test on", at: T("19:30"), url: "https://x/log#1" },
    backend: { agent: "backend-engineer", done: "opened #5", next: "answer review", blocked: "nothing new", at: T("19:16"), url: "https://x/log#2" },
  },
  work: [],
  closed: [
    { repo: "acme/app", number: 4, title: "fix: old", role: "backend", merged: true, closedAt: T("15:00"), url: "https://github.com/acme/app/pull/4" },
    { repo: "acme/app", number: 3, title: "chore: gone", role: "backend", merged: false, closedAt: T("10:00", "2026-11-20"), url: "u" },
  ],
};

const input = (over: Partial<OverviewInput> = {}): OverviewInput => ({ config: c, now: NOW, runs: RUNS, gh: GH, problems: [], ...over });

describe("buildAttention", () => {
  const items = buildAttention(input());

  it("ranks what needs the manager, most urgent first", () => {
    expect(items.map((i) => [i.kind, i.pr ?? i.role])).toEqual([
      ["question", 5],
      ["blocked", "security"],
      ["merge", 7],
      ["stale", "web"],
      ["failed", "security"],
    ]);
  });

  it("gives every item a one-line why and a place to act", () => {
    for (const i of items) {
      expect(i.why.length, i.kind).toBeGreaterThan(0);
      expect(i.why).not.toContain("\n");
      expect(i.href.length).toBeGreaterThan(0);
    }
    expect(items[0]).toMatchObject({ href: "https://github.com/acme/app/pull/5#r", why: expect.stringContaining("the auth change is intended") });
    expect(items[0]!.title).toMatch(/#5/);
    // The question replaces the plain sign-off item for the same PR, and still says why it was sent.
    expect(items.filter((i) => i.pr === 5)).toHaveLength(1);
    expect(items[0]!.detail).toMatch(/outside its lane/);
    expect(items[1]!.why).toMatch(/waits on a board/);
    expect(items[3]!.why).toMatch(/every hour at :50/);
  });

  it("lists a sign-off with the reason in plain words when there is no question", () => {
    const gh = { ...GH, posts: [] };
    const signoff = buildAttention(input({ gh })).find((i) => i.pr === 5)!;
    expect(signoff.kind).toBe("sign-off");
    expect(signoff.why).toBe("the reviewer judged it outside its lane");
  });

  it("flags spend well above a role's usual level", () => {
    const history: Run[] = [21, 22, 23, 24, 25, 26, 27].map((d) =>
      run(`2026-11-${d}/100000-work-backend`, T("10:00", `2026-11-${d}`), [s("backend-engineer", "Mode: work", T("10:00", `2026-11-${d}`), T("10:10", `2026-11-${d}`), { kind: "noop" }, 1)]),
    );
    const today = run("2026-11-28/100000-work-backend", T("10:00"), [s("backend-engineer", "Mode: work", T("10:00"), T("10:10"), { kind: "noop" }, 12)]);
    const spend = buildAttention(input({ runs: [today, ...history], gh: { ...GH, statuses: [], posts: [], logs: {} } })).filter((i) => i.kind === "spend");
    expect(spend).toHaveLength(1);
    expect(spend[0]!.why).toMatch(/\$12.*\$1/);
  });

  it("surfaces config errors, and says nothing when nothing needs the manager", () => {
    const problems: Problem[] = [{ level: "error", message: "role web: prompt agents/web.md does not exist" }];
    expect(buildAttention(input({ problems })).some((i) => i.kind === "config")).toBe(true);
    const quiet: OverviewInput = { config: c, now: NOW, runs: [], gh: { ...GH, statuses: [], posts: [], logs: {}, closed: [] }, problems: [] };
    // With no runs at all nothing is "stale": an agent that has never run is not overdue.
    expect(buildAttention(quiet)).toEqual([]);
  });

  describe("disk", () => {
    const GB = 1024 ** 3;
    const quiet: OverviewInput = { config: c, now: NOW, runs: [], gh: { ...GH, statuses: [], posts: [], logs: {}, closed: [] }, problems: [] };
    const disk = (freeGb: number) => ({ path: "/home/ben", freeBytes: freeGb * GB, totalBytes: 97 * GB });

    it("is the most urgent item when agents cannot run for lack of space", () => {
      const items = buildAttention({ ...input(), disk: disk(4.3) });
      expect(items[0]).toMatchObject({ kind: "disk", title: expect.stringMatching(/agents can.t run/i) });
      expect(items[0]!.why).toMatch(/4\.3 GB free/);
      expect(items[0]!.why).toMatch(/6 GB/);
    });

    it("warns, less urgently, when space is getting low", () => {
      const items = buildAttention({ ...quiet, disk: disk(9) });
      expect(items).toEqual([expect.objectContaining({ kind: "disk", title: expect.stringMatching(/getting full/i) })]);
      expect(items[0]!.urgency).toBeGreaterThan(buildAttention({ ...quiet, disk: disk(4) })[0]!.urgency);
    });

    it("says nothing with room to spare, or when the free space is unknown", () => {
      expect(buildAttention({ ...quiet, disk: disk(27) })).toEqual([]);
      expect(buildAttention(quiet)).toEqual([]);
    });

    it("follows the config's minimum", () => {
      const doc = baseDoc();
      doc.env = { minFreeGb: 20 };
      const items = buildAttention({ ...quiet, config: cfg(doc), disk: disk(15) });
      expect(items[0]).toMatchObject({ kind: "disk", title: expect.stringMatching(/agents can.t run/i) });
    });
  });
});

describe("agentCards", () => {
  const cards = agentCards(input());
  const card = (r: string) => cards.find((x) => x.role === r)!;

  it("has one card per role, in config order", () => {
    expect(cards.map((x) => x.role)).toEqual(["backend", "security", "principal", "web"]);
  });

  it("says in words what each agent is doing, with a health", () => {
    expect(card("backend")).toMatchObject({ status: "Waiting for you on #5", health: "attention", statusPr: 5 });
    expect(card("security")).toMatchObject({ status: "Blocked: waits on a board to test on", health: "problem" });
    expect(card("web").status).toBe("Hasn't run for 12 h");
    // An overdue agent's schedule is a promise its timer is not keeping: say so rather than "next run in …".
    expect(card("web").overdue).toBe(true);
    expect(card("backend").overdue).toBe(false);
    expect(card("web").health).toBe("problem");
    expect(card("principal")).toMatchObject({ status: "1 PR waiting for review", health: "ok" });
  });

  it("says what it last did, when it runs next, and its own log entry", () => {
    expect(card("backend").last).toMatchObject({ text: "pushed changes to #5", at: T("19:15") });
    expect(card("principal").last).toMatchObject({ text: "approved #5" });
    expect(card("backend").nextRun).toEqual(new Date("2026-11-28T21:00:00-08:00"));
    expect(card("backend").schedule).toBe("every hour on the hour");
    expect(card("principal").nextRun).toBeNull();
    expect(card("security").log).toMatchObject({ blocked: "waits on a board to test on" });
    expect(card("backend").model).toBe("Sonnet 5.5");
  });

  it("says when an agent is working right now", () => {
    const live = run("2026-11-28/195500-work-backend", T("19:55"), [s("backend-engineer", "Mode: respond 5", T("19:55"), undefined, { kind: "none" })]);
    expect(agentCards(input({ runs: [live, ...RUNS] })).find((x) => x.role === "backend")).toMatchObject({
      status: "Working now: answering review on #5",
      health: "ok",
    });
  });

  it("says when its only session never finished, rather than 'no runs'", () => {
    const stuck = run("2026-11-28/093000-work-web", T("09:30"), [s("web-engineer", "Mode: work", T("09:30"), undefined, { kind: "none" })]);
    const web = agentCards(input({ runs: [stuck] })).find((x) => x.role === "web")!;
    expect(web.last).toMatchObject({ text: "started a session that never finished", at: T("09:30") });
  });

  it("works before GitHub has answered", () => {
    const { gh: _unused, ...noGh } = input();
    const cards2 = agentCards(noGh);
    expect(cards2.find((x) => x.role === "security")!.status).toBe("Blocked: needs a board");
  });
});

describe("currentRuns", () => {
  const liveRun: Run = { ...run("2026-11-28/194500-work-backend", T("19:45"), [
    s("backend-engineer", "Mode: work", T("19:45"), T("19:50"), { kind: "opened", pr: 11 }, 1.5),
    s("principal-engineer", "Mode: review 11 round=1/3", T("19:50"), undefined, { kind: "none" }),
  ]), command: "work-backend" };

  it("is empty when nothing is running", () => {
    expect(currentRuns(input())).toEqual([]);
  });

  it("says who is doing what, for how long, and what the run has done so far", () => {
    const [r, ...rest] = currentRuns(input({ runs: [liveRun, ...RUNS] }));
    expect(rest).toEqual([]);
    expect(r).toMatchObject({ runId: liveRun.id, what: "backend's work run", href: `/runs/${liveRun.id}`, costUsd: 1.5 });
    expect(r!.live).toEqual([
      expect.objectContaining({ role: "principal", doing: "reviewing #11 (round 1 of 3)", startedAt: T("19:50"), limitMs: 90 * 60_000 }),
    ]);
    expect(r!.done).toEqual([expect.objectContaining({ role: "backend", text: "opened #11", at: T("19:50"), failed: false })]);
  });

  it("drops a session past the time limit, or one a later run superseded", () => {
    const old = run("2026-11-28/150000-work-web", T("15:00"), [s("web-engineer", "Mode: work", T("15:00"), undefined, { kind: "none" })]);
    expect(currentRuns(input({ runs: [old, ...RUNS] }))).toEqual([]);
    const killed = run("2026-11-28/194000-work-web", T("19:40"), [s("web-engineer", "Mode: work", T("19:40"), undefined, { kind: "none" })]);
    expect(currentRuns(input({ runs: [killed, liveRun] })).map((x) => x.runId)).toEqual([liveRun.id]);
    expect(agentCards(input({ runs: [killed, liveRun] })).find((x) => x.role === "web")!.status).not.toMatch(/^Working now/);
  });

  it("is not superseded by a later run that never got the lock", () => {
    const skipped = run("2026-11-28/195800-work-web", T("19:58"), [], [{ at: T("19:58"), kind: "lock-skip", text: "another run still holds the lock" }]);
    expect(currentRuns(input({ runs: [skipped, liveRun] })).map((x) => x.runId)).toEqual([liveRun.id]);
  });
});

describe("buildFeed", () => {
  it("lists what happened since a time, newest first, skipping noops", () => {
    const feed = buildFeed(input(), new Date(T("12:30")));
    expect(feed.map((f) => f.kind)).toEqual(["blocked", "flagged", "approved", "updated", "changes", "opened", "merged"]);
    expect(feed.find((f) => f.kind === "opened")).toMatchObject({ role: "backend", text: "opened #5: feat: thing" });
    expect(feed.find((f) => f.kind === "merged")).toMatchObject({ text: "#4 merged: fix: old" });
    expect(feed.find((f) => f.kind === "flagged")!.text).toBe("sent #5 to you: the reviewer judged it outside its lane");
  });
});

describe("roleReport", () => {
  const r = roleReport(input(), "backend");

  it("summarises its week", () => {
    expect(r.summary).toEqual({ opened: 1, merged: 1, prs: 1, roundsPerPr: 2, blocked: 0, failed: 0 });
  });

  it("turns struggle signals into insights with an action", () => {
    expect(r.insights.map((i) => i.kind)).toEqual(["out-of-lane", "changes"]);
    const lane = r.insights[0]!;
    expect(lane.text).toBe("The reviewer judged 1 of its 1 PR this week outside its lane.");
    expect(lane.advice).toMatch(/what it owns and where the edges are/);
    expect(lane.action).toEqual({ label: "Edit lane", href: "/roles/backend/edit" });
    expect(lane.detail).toEqual(["#5"]);
  });

  it("has nothing to say about a quiet role", () => {
    expect(roleReport(input(), "web").insights).toEqual([]);
  });
});

describe("configNotes", () => {
  it("keeps errors and folds missing-path warnings into one quiet note", () => {
    const problems: Problem[] = [
      { level: "warning", message: 'gate keys: path "libs/linksec/**" matches no file' },
      { level: "warning", message: 'gate keys: path "libs/tls/**" matches no file' },
      { level: "warning", message: 'gate wire: path "libs/protos/**" matches no file' },
      { level: "error", message: "role x: prompt x.md does not exist" },
    ];
    expect(configNotes(problems)).toEqual({
      errors: [problems[3]],
      note: "2 gates name paths that don't exist yet",
      warnings: problems.slice(0, 3),
    });
    expect(configNotes(problems.slice(0, 1)).note).toBe("1 gate names paths that don't exist yet");
    expect(configNotes([])).toEqual({ errors: [], warnings: [] });
  });
});
