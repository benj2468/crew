import { describe, expect, it } from "vitest";
import { feedbackDue, formatPlan, planReview, planWork, reviewDue } from "../src/plan.js";
import type { PrSnapshot } from "../src/status.js";
import { baseDoc, cfg } from "./fixtures.js";

const doc = baseDoc();
doc.agentLogins = ["crew-bot[bot]"];
const c = cfg(doc);
const L = c.labels;

function pr(over: Partial<PrSnapshot>): PrSnapshot {
  return {
    repo: "acme/app",
    number: 1,
    title: "feat: thing",
    headRefName: "crew/backend/thing",
    author: "crew-bot[bot]",
    fromFork: false,
    draft: false,
    labels: ["crew::backend", L.needsReview],
    reviews: [],
    handbackAt: null,
    headSha: "beef01",
    files: ["server/a.rs"],
    lastWord: null,
    mergeable: false,
    ...over,
  };
}

const marker = (at: string, rest: string) => ({ submittedAt: at, body: `<!-- crew-review ${rest} -->` });

describe("planReview", () => {
  it("adopts an agent PR with no role label and queues its first review", () => {
    const steps = planReview(c, [pr({ labels: [] })]);
    expect(steps).toEqual([
      { kind: "adopt", pr: { repo: "acme/app", number: 1 }, role: "backend", label: "crew::backend" },
      expect.objectContaining({ kind: "review", pr: { repo: "acme/app", number: 1 }, author: "backend", round: 1, restarts: 0 }),
    ]);
  });

  it("ignores PRs that are not in the loop: forks, strangers, a human's unlabelled ones", () => {
    const steps = planReview(c, [
      pr({ number: 1, fromFork: true }),
      pr({ number: 2, author: "mallory" }),
      pr({ number: 3, author: "alice", labels: [] }),
    ]);
    expect(steps).toEqual([]);
  });

  it("reviews a human's PR on any branch once labelled, and leaves the changes to the human", () => {
    const mine = pr({ author: "alice", headRefName: "docs/x", labels: [L.needsReview] });
    const steps = planReview(c, [mine]);
    expect(steps).toEqual([expect.objectContaining({ kind: "review", author: null, round: 1 })]);
    expect(formatPlan(c, steps)).toContain("no role's PR");
    const reviews = [marker("2026-11-01T00:00:00Z", "verdict=changes sha=beef01")];
    expect(planReview(c, [{ ...mine, labels: [L.changes], reviews }])).toEqual([]);
    expect(planReview(c, [{ ...mine, labels: [L.changes], reviews, headSha: "beef02" }]).map((s) => s.kind)).toEqual(["requeue", "review"]);
  });

  it("queues a PR crew opened on no role's branch", () => {
    expect(planReview(c, [pr({ headRefName: "feature/x", labels: [] })]).map((s) => s.kind)).toEqual(["requeue", "review"]);
  });

  it("leaves drafts alone in every state, until they are ready", () => {
    const reviews = [marker("2026-11-01T00:00:00Z", "verdict=changes sha=cafe00")];
    const labels = [[], ["crew::backend"], ["crew::backend", L.needsReview], ["crew::backend", L.changes], ["crew::backend", L.approved]];
    for (const l of labels) {
      expect(planReview(c, [pr({ draft: true, labels: l, reviews })]), l.join()).toEqual([]);
      expect(planReview(c, [pr({ labels: l, reviews })]), l.join()).not.toEqual([]);
    }
    expect(reviewDue(c, [pr({ draft: true })], {}, new Date("2026-12-22T10:00:00Z")).due).toBe(false);
  });

  it("counts rounds in the current cycle", () => {
    const steps = planReview(c, [pr({ reviews: [marker("2026-11-01T00:00:00Z", "verdict=changes sha=cafe00")] })]);
    expect(steps).toEqual([expect.objectContaining({ kind: "review", round: 2, restarts: 0, head: "beef01" })]);
  });

  it("starts a fresh cycle after a hand-back", () => {
    const reviews = [1, 2, 3].map((d) => marker(`2026-11-0${d}T00:00:00Z`, "verdict=changes sha=cafe00"));
    const steps = planReview(c, [pr({ reviews, handbackAt: "2026-11-04T00:00:00Z" })]);
    expect(steps).toEqual([expect.objectContaining({ kind: "review", round: 1 })]);
  });

  it("escalates instead of reviewing past the round cap", () => {
    const reviews = [1, 2, 3].map((d) => marker(`2026-11-0${d}T00:00:00Z`, "verdict=changes sha=cafe00"));
    const steps = planReview(c, [pr({ reviews })]);
    expect(steps).toEqual([{ kind: "escalate", pr: { repo: "acme/app", number: 1 }, reason: "it has had 3 review rounds" }]);
  });

  it("hands a changes-requested PR to its author", () => {
    const steps = planReview(c, [
      pr({ labels: ["crew::backend", L.changes], reviews: [marker("2026-11-01T00:00:00Z", "verdict=changes sha=beef01")] }),
    ]);
    expect(steps).toEqual([{ kind: "respond", pr: { repo: "acme/app", number: 1 }, author: "backend" }]);
  });

  it("leaves an approved PR alone while its head is the reviewed commit", () => {
    const steps = planReview(c, [
      pr({ labels: ["crew::backend", L.approved], reviews: [marker("2026-11-01T00:00:00Z", "verdict=approve sha=beef01")] }),
    ]);
    expect(steps).toEqual([]);
  });

  it("plans a merge for an approved PR only when the config allows it and GitHub is ready", () => {
    const on = cfg({ ...doc, merge: "squash" });
    const ready = pr({ labels: ["crew::backend", L.approved], reviews: [marker("2026-11-01T00:00:00Z", "verdict=approve sha=beef01")], mergeable: true });
    expect(planReview(c, [ready])).toEqual([]);
    expect(planReview(on, [{ ...ready, mergeable: false }])).toEqual([]);
    const steps = planReview(on, [ready]);
    expect(steps).toEqual([{ kind: "merge", pr: { repo: "acme/app", number: 1 } }]);
    expect(formatPlan(on, steps)).toMatch(/^#1 merge \(squash\)/);
  });

  it("re-queues an approved or changes PR whose head moved past the reviewed commit", () => {
    for (const label of [L.approved, L.changes]) {
      const steps = planReview(c, [
        pr({ labels: ["crew::backend", label], reviews: [marker("2026-11-01T00:00:00Z", "verdict=approve sha=cafe00")] }),
      ]);
      expect(steps[0]).toEqual({ kind: "requeue", pr: { repo: "acme/app", number: 1 }, why: "head-moved", reviewedSha: "cafe00" });
      expect(steps[1]).toMatchObject({ kind: "review", round: 2 });
    }
  });

  it("does not touch a PR waiting on a human, even if its head moved", () => {
    const steps = planReview(c, [
      pr({ labels: ["crew::backend", L.approved, L.needsHuman], reviews: [marker("2026-11-01T00:00:00Z", "verdict=approve sha=cafe00")] }),
    ]);
    expect(steps).toEqual([]);
  });

  it("re-queues a labelled PR with no state (a human removed needs-human)", () => {
    const steps = planReview(c, [pr({ labels: ["crew::backend"] })]);
    expect(steps[0]).toEqual({ kind: "requeue", pr: { repo: "acme/app", number: 1 }, why: "untracked" });
    expect(steps[1]).toMatchObject({ kind: "review", round: 1 });
  });

  it("drives bug fixes first, then by number", () => {
    const steps = planReview(c, [
      pr({ number: 5, title: "feat: a" }),
      pr({ number: 9, title: "fix: b" }),
      pr({ number: 2, title: "docs: c" }),
    ]);
    expect(steps.map((s) => ("pr" in s ? s.pr.number : 0))).toEqual([9, 2, 5]);
  });

  it("tells the reviewer which gates trip", () => {
    const steps = planReview(c, [pr({ files: ["server/a.rs", "server/auth/key.rs", "README.md"] })]);
    expect(steps).toEqual([expect.objectContaining({ kind: "review", gates: ["keys"] })]);
  });
});

describe("planReview: peer reviews", () => {
  const request = (at: string, roles: string) => ({ submittedAt: at, body: `<!-- crew-review-request role=${roles} -->` });

  it("runs each outstanding peer review before the reviewer's, in config order", () => {
    const steps = planReview(c, [pr({ reviews: [request("2026-11-01T00:00:00Z", "security")] })]);
    expect(steps).toEqual([
      { kind: "peer-review", pr: { repo: "acme/app", number: 1 }, role: "security", author: "backend", head: "beef01" },
      expect.objectContaining({ kind: "review", round: 1 }),
    ]);
  });

  it("takes requests from the reviewer's peers= too", () => {
    const steps = planReview(c, [pr({ reviews: [marker("2026-11-01T00:00:00Z", "verdict=approve sha=cafe00 peers=security")] })]);
    expect(steps.map((s) => s.kind)).toEqual(["peer-review", "review"]);
  });

  it("plans no peer review that has been given, or that the role cannot give", () => {
    const reviews = [
      request("2026-11-01T00:00:00Z", "security,backend,principal,ghost"),
      { submittedAt: "2026-11-02T00:00:00Z", body: "<!-- crew-peer-review role=security sha=beef01 verdict=approve -->" },
    ];
    expect(planReview(c, [pr({ reviews })]).map((s) => s.kind)).toEqual(["review"]);
  });

  it("escalates past the round cap rather than running peers", () => {
    const reviews = [request("2026-11-01T00:00:00Z", "security"), ...[2, 3, 4].map((d) => marker(`2026-11-0${d}T00:00:00Z`, "verdict=changes sha=cafe00"))];
    expect(planReview(c, [pr({ reviews })]).map((s) => s.kind)).toEqual(["escalate"]);
  });

  it("runs no peers for a PR that is not waiting on review", () => {
    const steps = planReview(c, [
      pr({ labels: ["crew::backend", L.changes], reviews: [request("2026-11-01T00:00:00Z", "security"), marker("2026-11-02T00:00:00Z", "verdict=changes sha=beef01")] }),
    ]);
    expect(steps.map((s) => s.kind)).toEqual(["respond"]);
  });
});

describe("planWork", () => {
  it("runs the role, and none of the reviews waiting, when it is under its WIP limit", () => {
    const steps = planWork(c, [pr({})], "backend");
    expect(steps).toEqual([{ kind: "work", role: "backend", open: 1, atLimit: false }]);
  });

  it("stays idle at the WIP limit with nothing of the human's to answer", () => {
    const steps = planWork(c, [pr({ number: 1 }), pr({ number: 2 })], "backend");
    expect(steps.at(-1)).toEqual({ kind: "idle", role: "backend", open: 2 });
  });

  it("still runs at the limit when the human has the last word on one of its PRs", () => {
    const steps = planWork(
      c,
      [pr({ number: 1 }), pr({ number: 2, lastWord: { at: "2026-11-02T00:00:00Z", trust: "human" } })],
      "backend",
    );
    expect(steps.at(-1)).toEqual({ kind: "work", role: "backend", open: 2, atLimit: true });
  });

  it("counts only that role's PRs", () => {
    const steps = planWork(c, [pr({ number: 1 }), pr({ number: 2, headRefName: "crew/security/x" })], "backend");
    expect(steps.at(-1)).toEqual({ kind: "work", role: "backend", open: 1, atLimit: false });
  });

  it("rejects a role that is not an author", () => {
    expect(() => planWork(c, [], "principal")).toThrow(/author/);
  });
});

describe("reviewDue", () => {
  const at = (hhmm: string) => new Date(`2026-12-22T${hhmm}:00Z`);
  const changes = pr({ labels: ["crew::backend", L.changes], reviews: [marker("2026-12-22T00:00:00Z", "verdict=changes sha=beef01")] });

  it("is due for a waiting PR, and not when none waits", () => {
    expect(reviewDue(c, [pr({})], {}, at("10:00")).due).toBe(true);
    expect(reviewDue(c, [pr({ labels: ["crew::backend", L.needsHuman] })], {}, at("10:00"))).toEqual({ due: false, started: {} });
  });

  it("retries a step nothing came of hourly, not on every poke", () => {
    const { started } = reviewDue(c, [changes], {}, at("10:00"));
    expect(reviewDue(c, [changes], started, at("10:03"))).toEqual({ due: false, started });
    expect(reviewDue(c, [changes], started, at("11:01")).due).toBe(true);
  });

  it("is due at once when the PR moves on, or another one waits", () => {
    const { started } = reviewDue(c, [changes], {}, at("10:00"));
    expect(reviewDue(c, [{ ...changes, headSha: "beef02" }], started, at("10:03")).due).toBe(true);
    const both = reviewDue(c, [changes, pr({ number: 2 })], started, at("10:03"));
    expect(both.due).toBe(true);
    // The failing one keeps its own clock.
    expect(Object.values(both.started).sort()).toEqual([at("10:00").toISOString(), at("10:03").toISOString()]);
  });
});

describe("feedbackDue", () => {
  it("lists each role with a PR where the human has the last word, at the newest such word", () => {
    const due = feedbackDue(c, [
      pr({ number: 1, lastWord: { at: "2026-11-02T00:00:00Z", trust: "human" } }),
      pr({ number: 2, lastWord: { at: "2026-11-05T00:00:00Z", trust: "human" } }),
      pr({ number: 3, headRefName: "crew/security/x", lastWord: { at: "2026-11-06T00:00:00Z", trust: "team" } }),
      pr({ number: 4, author: "mallory", lastWord: { at: "2026-11-07T00:00:00Z", trust: "human" } }),
    ]);
    expect(due).toEqual([{ role: "backend", at: "2026-11-05T00:00:00Z" }]);
  });
});

describe("formatPlan", () => {
  it("says what would happen, one line per step", () => {
    const out = formatPlan(c, [
      { kind: "adopt", pr: { repo: "acme/app", number: 1 }, role: "backend", label: "crew::backend" },
      { kind: "review", pr: { repo: "acme/app", number: 1 }, author: "backend", round: 1, restarts: 0, head: "beef01", gates: [] },
      { kind: "idle", role: "backend", open: 2 },
    ]);
    const lines = out.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^#1 adopt/);
    expect(lines[1]).toBe("#1 review by principal: backend's PR, round 1/3, restarts 0/1, head beef01");
    expect(lines[2]).toMatch(/backend.*WIP limit/);
  });

  it("names the peer, the author and the head of a peer review", () => {
    const d = baseDoc();
    d.roles.security.title = "security-engineer";
    d.roles.backend.title = "backend-engineer";
    const out = formatPlan(cfg(d), [
      { kind: "peer-review", pr: { repo: "acme/app", number: 12 }, role: "security", author: "backend", head: "abc1234def" },
    ]);
    expect(out).toBe("#12 peer review by security-engineer: backend-engineer's PR, head abc1234");
  });

  it("says so when there is nothing to do", () => {
    expect(formatPlan(c, [])).toBe("nothing to do");
  });
});

describe("the WIP limit", () => {
  it("counts only the PRs crew opened", () => {
    const labels = ["crew::backend", L.approved];
    const humans = [1, 2, 3].map((number) => pr({ number, author: "alice", labels }));
    expect(planWork(c, humans, "backend")).toEqual([{ kind: "work", role: "backend", open: 0, atLimit: false }]);
    const crews = [4, 5].map((number) => pr({ number, labels }));
    expect(planWork(c, [...humans, ...crews], "backend")).toEqual([{ kind: "idle", role: "backend", open: 2 }]);
  });
});
