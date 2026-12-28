import { describe, expect, it } from "vitest";
import { labelEdits, runReview, runSweep, runWork, type LoopPorts } from "../src/loop.js";
import { planReview, type PrRef } from "../src/plan.js";
import type { RunResult, Task } from "../src/prompt.js";
import type { PrSnapshot } from "../src/status.js";
import { baseDoc, cfg } from "./fixtures.js";

const doc = baseDoc();
doc.agentLogins = ["crew-bot[bot]"];
doc.roles.principal.title = "principal-engineer";
const c = cfg(doc);
const L = c.labels;

/** An in-memory GitHub: open PRs that sessions and the loop change. */
class FakeGitHub implements LoopPorts {
  prs = new Map<number, PrSnapshot>();
  comments: { pr: number; body: string }[] = [];
  closed: number[] = [];
  merged: string[] = [];
  refuseMerge = false;
  tasks: Task[] = [];
  logs: string[] = [];
  sleeps = 0;
  #clock = Date.parse("2026-11-29T00:00:00Z");
  #script: ((t: Task, gh: FakeGitHub) => RunResult | null)[] = [];

  constructor(prs: Partial<PrSnapshot>[]) {
    for (const p of prs) this.add(p);
  }

  add(over: Partial<PrSnapshot>) {
    const pr: PrSnapshot = {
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
      headSha: "aaa001",
      files: ["server/a.rs"],
      lastWord: null,
      mergeable: false,
      ...over,
    };
    this.prs.set(pr.number, pr);
  }

  /** Queue what the next sessions do, in order. */
  script(...steps: ((t: Task, gh: FakeGitHub) => RunResult | null)[]) {
    this.#script.push(...steps);
    return this;
  }

  now() {
    this.#clock += 60_000;
    return new Date(this.#clock).toISOString();
  }

  review(n: number, rest: string) {
    const pr = this.prs.get(n)!;
    pr.reviews = [...pr.reviews, { submittedAt: this.now(), body: `<!-- crew-review ${rest} -->\nreview text` }];
  }

  push(n: number, sha: string) {
    this.prs.get(n)!.headSha = sha;
  }

  labelsOf(n: number) {
    return [...this.prs.get(n)!.labels].sort();
  }

  // ports
  async snapshots() {
    return [...this.prs.values()].map((p) => structuredClone(p));
  }
  async snapshot(pr: PrRef) {
    return structuredClone(this.prs.get(pr.number)!);
  }
  async editLabels(pr: PrRef, add: string[], remove: string[]) {
    const p = this.prs.get(pr.number)!;
    p.labels = [...p.labels.filter((l) => !remove.includes(l)), ...add.filter((l) => !p.labels.includes(l))];
  }
  async comment(pr: PrRef, body: string) {
    this.comments.push({ pr: pr.number, body });
  }
  async close(pr: PrRef) {
    this.closed.push(pr.number);
  }
  async merge(pr: PrRef, sha: string, method: string) {
    if (this.refuseMerge) throw new Error("Resource not accessible by integration");
    this.merged.push(`${pr.number} ${sha} ${method}`);
  }
  approved: string[] = [];
  async approve(pr: PrRef, sha: string) {
    this.approved.push(`${pr.number} ${sha}`);
    this.prs.get(pr.number)!.approverDone = true;
  }
  async session(task: Task) {
    this.tasks.push(task);
    const next = this.#script.shift();
    if (!next) throw new Error(`unscripted session: ${JSON.stringify(task)}`);
    return next(task, this);
  }
  async sleep() {
    this.sleeps++;
  }
  log(line: string) {
    this.logs.push(line);
  }
}

const approve = (n = 1, extra = "") => (_t: Task, gh: FakeGitHub) => {
  gh.review(n, `verdict=approve sha=${gh.prs.get(n)!.headSha}${extra}`);
  return { kind: "reviewed", pr: n, verdict: "approve" } as RunResult;
};
const changes = (n = 1, extra = "") => (_t: Task, gh: FakeGitHub) => {
  gh.review(n, `verdict=changes sha=${gh.prs.get(n)!.headSha}${extra}`);
  return { kind: "reviewed", pr: n, verdict: "changes" } as RunResult;
};
const reject = (n = 1, extra = "") => (_t: Task, gh: FakeGitHub) => {
  gh.review(n, `verdict=reject sha=${gh.prs.get(n)!.headSha}${extra}`);
  return { kind: "reviewed", pr: n, verdict: "reject" } as RunResult;
};
const pushes = (n: number, sha: string) => (_t: Task, gh: FakeGitHub) => {
  gh.push(n, sha);
  return { kind: "updated", pr: n } as RunResult;
};
const noop = () => ({ kind: "noop" }) as RunResult;
const modes = (gh: FakeGitHub) => gh.tasks.map((t) => t.mode);

describe("labelEdits", () => {
  it("removes every other state label and adds the wanted one", () => {
    expect(labelEdits(c, ["crew::backend", L.changes, L.needsHuman], L.needsReview)).toEqual({
      add: [L.needsReview],
      remove: [L.changes, L.needsHuman],
    });
  });

  it("is empty when the labels are already right", () => {
    expect(labelEdits(c, ["crew::backend", L.approved], L.approved)).toEqual({ add: [], remove: [] });
  });
});

describe("runReview", () => {
  it("approves a clean PR in one review", async () => {
    const gh = new FakeGitHub([{}]).script(approve());
    await runReview(c, gh);
    expect(gh.tasks).toEqual([
      expect.objectContaining({ mode: "review", pr: { repo: "acme/app", number: 1 }, author: "backend", round: 1, restarts: 0, head: "aaa001" }),
    ]);
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
    expect(gh.comments).toEqual([]);
  });

  it("adopts an unlabelled agent PR before reviewing it", async () => {
    const gh = new FakeGitHub([{ labels: [] }]).script(approve());
    await runReview(c, gh);
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
  });

  it("ignores a stranger's fork on an agent branch", async () => {
    const gh = new FakeGitHub([{ author: "mallory", fromFork: true }]);
    await runReview(c, gh);
    expect(gh.tasks).toEqual([]);
  });

  it("goes review → respond → review until approved", async () => {
    const gh = new FakeGitHub([{}]).script(changes(), pushes(1, "bbb002"), approve());
    await runReview(c, gh);
    expect(modes(gh)).toEqual(["review", "respond", "review"]);
    expect(gh.tasks[2]).toMatchObject({ round: 2, head: "bbb002" });
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
  });

  it("re-reviews after the author acts on an approval's notes and pushes", async () => {
    const gh = new FakeGitHub([{}]).script(approve(1, " notes=2"), pushes(1, "bbb002"), approve());
    await runReview(c, gh);
    expect(gh.tasks.map((t) => (t.mode === "notes" ? `notes final=${t.final}` : t.mode))).toEqual(["review", "notes final=false", "review"]);
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
  });

  it("approves without another round when the author acts on notes without pushing", async () => {
    const gh = new FakeGitHub([{}]).script(approve(1, " notes=1"), noop);
    await runReview(c, gh);
    expect(modes(gh)).toEqual(["review", "notes"]);
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
  });

  it("on the last round, the notes run is final and is not re-reviewed", async () => {
    const two = [1, 2].map((d) => ({ submittedAt: `2026-11-0${d}T00:00:00Z`, body: "<!-- crew-review verdict=changes sha=000 -->" }));
    const gh = new FakeGitHub([{ reviews: two }]).script(approve(1, " notes=1"), pushes(1, "bbb002"));
    await runReview(c, gh);
    expect(gh.tasks[1]).toMatchObject({ mode: "notes", final: true });
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
  });

  it("escalates when the author is blocked", async () => {
    const gh = new FakeGitHub([{}]).script(changes(), () => ({ kind: "blocked", reason: "cargo cannot fetch" }));
    await runReview(c, gh);
    expect(gh.labelsOf(1)).toEqual(["crew::backend", "crew::needs-human"]);
    expect(gh.comments[0]!.body).toMatch(/^🤖 \*\*orchestrator\*\*: stopping the agent loop on this PR: the author is blocked \(cargo cannot fetch\)/);
    expect(gh.comments[0]!.body).toContain("Remove `crew::needs-human`");
    // Escalations are what a human must act on, so they notify the humans by name.
    expect(gh.comments[0]!.body).toMatch(/\n\ncc @alice$/);
  });

  it("leaves a PR as it was when the author's session fails without a result", async () => {
    const gh = new FakeGitHub([{ labels: ["crew::backend", L.changes] }]).script(() => null);
    await runReview(c, gh);
    expect(modes(gh)).toEqual(["respond"]);
    expect(gh.labelsOf(1)).toEqual(["crew::backend", "crew::changes"]);
    expect(gh.comments).toEqual([]);
  });

  it("escalates when the review posts no marker, after waiting for GitHub to catch up", async () => {
    const gh = new FakeGitHub([{}]).script(() => ({ kind: "reviewed", pr: 1 }));
    await runReview(c, gh);
    expect(gh.sleeps).toBeGreaterThan(0);
    expect(gh.labelsOf(1)).toEqual(["crew::backend", "crew::needs-human"]);
    expect(gh.comments[0]!.body).toContain("posted no verdict marker");
  });

  it("escalates without a session when the cycle is already at the round cap", async () => {
    const three = [1, 2, 3].map((d) => ({ submittedAt: `2026-11-0${d}T00:00:00Z`, body: "<!-- crew-review verdict=changes sha=000 -->" }));
    const gh = new FakeGitHub([{ reviews: three }]);
    await runReview(c, gh);
    expect(gh.tasks).toEqual([]);
    expect(gh.comments[0]!.body).toContain("it has had 3 review rounds");
  });

  it("hands the PR to a human on any round when the reviewer says next=human", async () => {
    // A premise objection ("this should not be done") goes to a human at
    // once, rather than through rounds of polishing first.
    const gh = new FakeGitHub([{}]).script(changes(1, " next=human"));
    await runReview(c, gh);
    expect(modes(gh)).toEqual(["review"]);
    expect(gh.labelsOf(1)).toEqual(["crew::backend", "crew::needs-human"]);
    expect(gh.comments[0]!.body).toMatch(/handed it to a human on round 1/);
  });

  it("closes an agent's PR the reviewer rejects, on any round, and tells the human why", async () => {
    // "This should not exist" is the reviewer's call to make, not a question
    // to queue for a human: the PR closes, and a human can reopen it.
    const gh = new FakeGitHub([{}]).script(reject());
    await runReview(c, gh);
    expect(modes(gh)).toEqual(["review"]);
    expect(gh.closed).toEqual([1]);
    expect(gh.labelsOf(1)).toEqual(["crew::backend"]);
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0]!.body).toMatch(/principal-engineer rejected this PR/);
    expect(gh.comments[0]!.body).toMatch(/reopen/);
    expect(gh.comments[0]!.body).toContain("cc @alice");
  });

  it("closes a rejected PR without running the peers it names", async () => {
    const gh = new FakeGitHub([{}]).script(reject(1, " peers=security"));
    await runReview(c, gh);
    expect(modes(gh)).toEqual(["review"]);
    expect(gh.closed).toEqual([1]);
  });

  it("never closes a human's own PR: a reject hands it to that human instead", async () => {
    const gh = new FakeGitHub([{ author: "alice" }]).script(reject());
    await runReview(c, gh);
    expect(gh.closed).toEqual([]);
    expect(gh.labelsOf(1)).toEqual(["crew::backend", "crew::needs-human"]);
    expect(gh.comments[0]!.body).toMatch(/rejected it, but a human opened it/);
  });

  it("hands the PR to a human when the last round still wants changes", async () => {
    const two = [1, 2].map((d) => ({ submittedAt: `2026-11-0${d}T00:00:00Z`, body: "<!-- crew-review verdict=changes sha=000 -->" }));
    const gh = new FakeGitHub([{ reviews: two }]).script(changes());
    await runReview(c, gh);
    expect(gh.labelsOf(1)).toEqual(["crew::backend", "crew::needs-human"]);
    expect(gh.comments[0]!.body).toMatch(/handed it to a human after 3 rounds/);
  });

  it("restarts the cycle once when the reviewer asks, then carries on from round 1", async () => {
    const two = [1, 2].map((d) => ({ submittedAt: `2026-11-0${d}T00:00:00Z`, body: "<!-- crew-review verdict=changes sha=000 -->" }));
    const gh = new FakeGitHub([{ reviews: two }]).script(changes(1, " next=restart"), pushes(1, "bbb002"), approve());
    await runReview(c, gh);
    expect(modes(gh)).toEqual(["review", "respond", "review"]);
    expect(gh.tasks[2]).toMatchObject({ round: 1, restarts: 1 });
    expect(gh.comments.map((x) => x.body)).toEqual([expect.stringMatching(/restarted the review cycle \(restart 1 of 1\)/)]);
    // A restart needs nobody, so it notifies nobody.
    expect(gh.comments[0]!.body).not.toContain("@alice");
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
  });

  it("escalates a second restart past restartsPerCycle", async () => {
    const reviews = [
      ...[1, 2].map((d) => ({ submittedAt: `2026-11-0${d}T00:00:00Z`, body: "<!-- crew-review verdict=changes sha=000 -->" })),
      { submittedAt: "2026-11-03T00:00:00Z", body: "<!-- crew-review verdict=changes sha=000 next=restart -->" },
      ...[4, 5].map((d) => ({ submittedAt: `2026-11-0${d}T00:00:00Z`, body: "<!-- crew-review verdict=changes sha=000 -->" })),
    ];
    const gh = new FakeGitHub([{ reviews }]).script(changes(1, " next=restart"));
    await runReview(c, gh);
    expect(gh.labelsOf(1)).toEqual(["crew::backend", "crew::needs-human"]);
    expect(gh.comments[0]!.body).toMatch(/restart again, but all 1 restart\(s\) are used/);
  });

  it("sends an approved PR to a human when the reviewer judges it out of lane, and when it trips a gate", async () => {
    const gh = new FakeGitHub([{ files: ["server/a.rs", "server/auth/k.rs"] }]).script(approve(1, " lane=out"));
    await runReview(c, gh);
    expect(gh.tasks[0]).toMatchObject({ gates: ["keys"] });
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend", "crew::needs-human"]);
    expect(gh.comments[0]!.body).toMatch(
      /approved this, but it needs a human's review before merging: the principal-engineer judged it outside the backend lane; it touches keys \(server\/auth\/k\.rs\)/,
    );
    expect(gh.comments[0]!.body).toMatch(/\n\ncc @alice$/);
  });

  it("takes the reviewer's word on the lane: no lane=out and no gate is a plain approval, whatever the files", async () => {
    const gh = new FakeGitHub([{ files: ["server/a.rs", "README.md"] }]).script(approve(1, " lane=in"));
    await runReview(c, gh);
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
    expect(gh.comments).toEqual([]);
  });

  it("reads lane=out from the approval only: an earlier round's judgement does not stick", async () => {
    const gh = new FakeGitHub([{}]).script(changes(1, " lane=out"), pushes(1, "bbb002"), approve());
    await runReview(c, gh);
    expect(modes(gh)).toEqual(["review", "respond", "review"]);
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
  });

  it("re-queues an approved PR whose head moved, and reviews it", async () => {
    const gh = new FakeGitHub([
      { labels: ["crew::backend", L.approved], reviews: [{ submittedAt: "2026-11-01T00:00:00Z", body: "<!-- crew-review verdict=approve sha=000 -->" }] },
    ]).script(approve());
    await runReview(c, gh);
    expect(gh.tasks[0]).toMatchObject({ mode: "review", round: 2 });
  });

  it("leaves PRs waiting on a human alone", async () => {
    const gh = new FakeGitHub([{ labels: ["crew::backend", L.needsHuman] }]);
    await runReview(c, gh);
    expect(gh.tasks).toEqual([]);
  });

  it("gives every waiting PR a step before any PR gets a second one", async () => {
    // #9 needs a round of changes; #5 is approvable as is. Depth-first, #5
    // would wait for #9's whole review ⇄ response cycle.
    const gh = new FakeGitHub([
      { number: 9, title: "fix: b", headRefName: "crew/backend/b" },
      { number: 5, title: "feat: a" },
    ]).script(changes(9), approve(5), pushes(9, "bbb002"), approve(9));
    await runReview(c, gh);
    expect(gh.tasks.map((t) => `${t.mode} #${"pr" in t ? t.pr.number : "?"}`)).toEqual([
      "review #9",
      "review #5",
      "respond #9",
      "review #9",
    ]);
    expect(gh.labelsOf(5)).toEqual(["crew::approved", "crew::backend"]);
    expect(gh.labelsOf(9)).toEqual(["crew::approved", "crew::backend"]);
  });

  it("drives bug fixes first", async () => {
    const gh = new FakeGitHub([
      { number: 5, title: "feat: a" },
      { number: 9, title: "fix: b", headRefName: "crew/backend/b" },
    ]).script(approve(9), approve(5));
    await runReview(c, gh);
    expect(gh.tasks.map((t) => (t.mode === "review" ? t.pr.number : 0))).toEqual([9, 5]);
  });
});

describe("runReview: peer reviews", () => {
  const request = (roles: string) => ({ submittedAt: "2026-11-01T00:00:00Z", body: `<!-- crew-review-request role=${roles} -->\nplease look` });
  const peerReviews = (n = 1, verdict = "approve") => (t: Task, gh: FakeGitHub) => {
    const role = t.mode === "peer-review" ? t.role : "?";
    const pr = gh.prs.get(n)!;
    pr.reviews = [...pr.reviews, { submittedAt: gh.now(), body: `<!-- crew-peer-review role=${role} sha=${pr.headSha} verdict=${verdict} -->\n1. x` }];
    return { kind: "reviewed", pr: n } as RunResult;
  };

  it("runs an outstanding peer review before the reviewer's, as the peer, on the head", async () => {
    const gh = new FakeGitHub([{ reviews: [request("security")] }]).script(peerReviews(), approve());
    await runReview(c, gh);
    expect(gh.tasks[0]).toEqual({ mode: "peer-review", pr: { repo: "acme/app", number: 1 }, role: "security", author: "backend", head: "aaa001" });
    expect(modes(gh)).toEqual(["peer-review", "review"]);
    expect(gh.tasks[1]).toMatchObject({ round: 1 });
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
    expect(gh.comments).toEqual([]);
  });

  it("closes the request itself when the peer posts no review, and carries on to the review", async () => {
    const gh = new FakeGitHub([{ reviews: [request("security")] }]).script(() => ({ kind: "reviewed", pr: 1 }), approve());
    await runReview(c, gh);
    expect(gh.sleeps).toBeGreaterThan(0);
    expect(modes(gh)).toEqual(["peer-review", "review"]);
    const lines = gh.comments[0]!.body.split("\n");
    expect(lines[0]).toBe("<!-- crew-peer-review role=security sha=aaa001 verdict=none -->");
    expect(lines[1]).toMatch(/posted no (peer )?review/);
    // Nothing for a human to do: no mention.
    expect(gh.comments[0]!.body).not.toContain("@alice");
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
  });

  it("never escalates a blocked peer: it is logged and treated as no review", async () => {
    const gh = new FakeGitHub([{ reviews: [request("security")] }]).script(() => ({ kind: "blocked", reason: "no hardware" }), approve());
    await runReview(c, gh);
    expect(gh.logs.join("\n")).toMatch(/no hardware/);
    expect(gh.comments.map((x) => x.body.split("\n")[0])).toEqual(["<!-- crew-peer-review role=security sha=aaa001 verdict=none -->"]);
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
  });

  it("ignores a request for the PR's own author or an unknown role, saying so", async () => {
    const gh = new FakeGitHub([{ reviews: [request("backend,ghost")] }]).script(approve());
    await runReview(c, gh);
    expect(modes(gh)).toEqual(["review"]);
    expect(gh.logs.join("\n")).toMatch(/backend/);
    expect(gh.logs.join("\n")).toMatch(/ghost/);
  });

  it("on an approval naming peers, runs them and has the reviewer review again instead of approving", async () => {
    const gh = new FakeGitHub([{}]).script(approve(1, " notes=1 peers=security"), peerReviews(), approve());
    await runReview(c, gh);
    // No notes run: the approval is withheld until the reviewer has the peers' input.
    expect(modes(gh)).toEqual(["review", "peer-review", "review"]);
    expect(gh.tasks[2]).toMatchObject({ round: 2, head: "aaa001" });
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
  });

  it("on changes naming peers, runs them, then the author responds as usual", async () => {
    const gh = new FakeGitHub([{}]).script(changes(1, " peers=security"), peerReviews(1, "concerns"), pushes(1, "bbb002"), approve());
    await runReview(c, gh);
    expect(modes(gh)).toEqual(["review", "peer-review", "respond", "review"]);
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
  });

  it("does not run a peer twice in one pass when its closing comment is not read back yet", async () => {
    const gh = new FakeGitHub([{}]).script(approve(1, " peers=security"), noop, approve());
    await runReview(c, gh);
    expect(modes(gh)).toEqual(["review", "peer-review", "review"]);
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
  });

  it("escalates when an approval naming peers comes on the last round", async () => {
    const two = [1, 2].map((d) => ({ submittedAt: `2026-11-0${d}T00:00:00Z`, body: "<!-- crew-review verdict=changes sha=000 -->" }));
    const gh = new FakeGitHub([{ reviews: two }]).script(approve(1, " peers=security"), peerReviews());
    await runReview(c, gh);
    expect(modes(gh)).toEqual(["review", "peer-review"]);
    expect(gh.labelsOf(1)).toEqual(["crew::backend", "crew::needs-human"]);
    expect(gh.comments.at(-1)!.body).toContain("it has had 3 review rounds");
  });

  it("keeps an approval that names only peers who cannot review", async () => {
    const gh = new FakeGitHub([{}]).script(approve(1, " peers=backend"));
    await runReview(c, gh);
    expect(modes(gh)).toEqual(["review"]);
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
  });
});

describe("runWork", () => {
  it("runs only the author: other PRs waiting for review are the review pass's", async () => {
    const gh = new FakeGitHub([{ number: 3, headRefName: "crew/security/x", labels: ["crew::security", L.needsReview] }]).script((_t, g) => {
      g.add({ number: 7, labels: [], headRefName: "crew/backend/new" });
      return { kind: "opened", pr: 7 };
    });
    await runWork(c, gh, "backend");
    expect(gh.tasks).toEqual([{ mode: "work", role: "backend", open: 0 }]);
    expect(gh.labelsOf(3)).toEqual(["crew::needs-review", "crew::security"]);
  });

  it("starts no session at the WIP limit with nothing of the human's to answer", async () => {
    const approved = { labels: ["crew::backend", L.approved], reviews: [{ submittedAt: "2026-11-01T00:00:00Z", body: "<!-- crew-review verdict=approve sha=aaa001 -->" }] };
    const gh = new FakeGitHub([{ number: 1, ...approved }, { number: 2, ...approved }]);
    await runWork(c, gh, "backend");
    expect(gh.tasks).toEqual([]);
    expect(gh.logs.join("\n")).toMatch(/WIP limit/);
  });

  it("still runs at the limit when the human has the last word", async () => {
    const approved = { labels: ["crew::backend", L.approved], reviews: [{ submittedAt: "2026-11-01T00:00:00Z", body: "<!-- crew-review verdict=approve sha=aaa001 -->" }] };
    const gh = new FakeGitHub([
      { number: 1, ...approved },
      { number: 2, ...approved, lastWord: { at: "2026-11-02T00:00:00Z", trust: "human" } },
    ]).script(noop);
    await runWork(c, gh, "backend");
    expect(gh.tasks).toEqual([{ mode: "work", role: "backend", open: 2 }]);
  });
});

describe("drafts", () => {
  it("are not labelled, reviewed or answered", async () => {
    const gh = new FakeGitHub([
      { number: 1, draft: true, labels: [] },
      { number: 2, draft: true, labels: ["crew::backend", L.changes] },
    ]);
    await runReview(c, gh);
    expect(gh.tasks).toEqual([]);
    expect(gh.labelsOf(1)).toEqual([]);
    expect(gh.labelsOf(2)).toEqual(["crew::backend", L.changes].sort());
  });

  it("pause a PR turned back into one while the pass runs", async () => {
    const gh = new FakeGitHub([{ number: 1 }, { number: 2 }, { number: 3, labels: ["crew::backend", L.changes] }]).script((t, g) => {
      g.prs.get(2)!.draft = true;
      g.prs.get(3)!.draft = true;
      return approve(1)(t, g);
    });
    await runReview(c, gh);
    expect(gh.tasks.map((t) => "pr" in t && t.pr.number)).toEqual([1]);
    expect(gh.labelsOf(2)).toContain(L.needsReview);
  });
});

describe("runSweep", () => {
  it("runs the reviewer in sweep mode", async () => {
    const gh = new FakeGitHub([]).script(noop);
    await runSweep(c, gh);
    expect(gh.tasks).toEqual([{ mode: "sweep" }]);
  });
});

describe("merging", () => {
  const on = cfg({ ...doc, merge: "squash" });
  const approved = {
    labels: ["crew::backend", L.approved],
    reviews: [{ submittedAt: "2026-11-01T00:00:00Z", body: "<!-- crew-review verdict=approve sha=aaa001 -->" }],
    mergeable: true,
  };

  it("merges what the reviewer approved, at the approved commit, in the same pass", async () => {
    const gh = new FakeGitHub([{ mergeable: true }]).script(approve());
    await runReview(on, gh);
    expect(gh.merged).toEqual(["1 aaa001 squash"]);
  });

  it("merges nothing unless the config says so", async () => {
    const gh = new FakeGitHub([approved]);
    await runReview(c, gh);
    expect(gh.merged).toEqual([]);
  });

  it("waits while GitHub is not ready, a human is unanswered, or a human has it", async () => {
    const gh = new FakeGitHub([
      { ...approved, number: 1, mergeable: false },
      { ...approved, number: 2, lastWord: { at: "2026-11-02T00:00:00Z", trust: "human" } },
      { ...approved, number: 3, labels: [...approved.labels, L.needsHuman] },
      { ...approved, number: 4, draft: true },
    ]);
    await runReview(on, gh);
    expect(gh.merged).toEqual([]);
  });

  it("reviews a commit pushed after the approval rather than merging it", async () => {
    const gh = new FakeGitHub([{ ...approved, headSha: "bbb002" }]).script(changes(), () => null);
    await runReview(on, gh);
    expect(gh.merged).toEqual([]);
  });

  it("hands a gated PR, or one that changes the team's rules, to a human, and merges it once handed back", async () => {
    for (const file of ["server/auth/k.rs", ".crew/crew.yaml", "agents/backend.md", ".claude/settings.json"]) {
      const gh = new FakeGitHub([{ ...approved, files: [file] }]);
      await runReview(on, gh);
      expect(gh.merged).toEqual([]);
      expect(gh.labelsOf(1)).toContain(L.needsHuman);

      const pr = gh.prs.get(1)!;
      pr.labels = approved.labels;
      pr.handbackAt = "2026-11-03T00:00:00Z";
      await runReview(on, gh);
      expect(gh.merged).toEqual(["1 aaa001 squash"]);
    }
  });

  it("leaves the PR approved when GitHub refuses, trying once a pass", async () => {
    const gh = new FakeGitHub([approved]);
    gh.refuseMerge = true;
    await runReview(on, gh);
    expect(gh.labelsOf(1)).toEqual(["crew::approved", "crew::backend"]);
    expect(gh.logs).toEqual(["#1 approved but not merged: Resource not accessible by integration"]);
  });
});

describe("a human's PR on no role's branch", () => {
  const mine = { author: "alice", headRefName: "docs/x", labels: [L.needsReview] };

  it("is reviewed once, then waits for the human's push", async () => {
    const gh = new FakeGitHub([mine]).script(changes());
    await runReview(c, gh);
    expect(gh.tasks).toEqual([expect.objectContaining({ mode: "review", author: null })]);
    expect(gh.labelsOf(1)).toEqual([L.changes]);
  });

  it("is approved without a notes session", async () => {
    const gh = new FakeGitHub([mine]).script(approve(1, " notes=2"));
    await runReview(c, gh);
    expect(modes(gh)).toEqual(["review"]);
    expect(gh.labelsOf(1)).toEqual([L.approved]);
  });

  it("is escalated, not closed, on a reject, and says how to hand it back", async () => {
    const gh = new FakeGitHub([mine]).script(reject());
    await runReview(c, gh);
    expect(gh.closed).toEqual([]);
    expect(gh.labelsOf(1)).toEqual([L.needsHuman]);
    expect(gh.comments[0]!.body).toContain(`Replace \`${L.needsHuman}\` with \`${L.needsReview}\``);
  });
});

describe("runWork's WIP limit", () => {
  it("counts only the PRs crew opened", async () => {
    const gh = new FakeGitHub([1, 2, 3].map((number) => ({ number, author: "alice" }))).script(noop);
    await runWork(c, gh, "backend");
    expect(gh.tasks).toEqual([{ mode: "work", role: "backend", open: 0 }]);
  });
});

describe("github.approver", () => {
  const on = cfg({ ...doc, github: { app: "crew-bot", approver: "crew-ok" } });

  it("approves the head once the reviewer has, once", async () => {
    const gh = new FakeGitHub([{}]).script(approve());
    await runReview(on, gh);
    await runReview(on, gh);
    expect(gh.approved).toEqual(["1 aaa001"]);
  });

  it("leaves a PR that changes the team's rules to a human, until they hand it back", async () => {
    const gh = new FakeGitHub([{ files: [".crew/crew.yaml"] }]).script(approve());
    await runReview(on, gh);
    expect(gh.approved).toEqual([]);
    expect(gh.labelsOf(1)).toContain(L.needsHuman);
    const pr = gh.prs.get(1)!;
    pr.labels = pr.labels.filter((l) => l !== L.needsHuman);
    pr.handbackAt = gh.now();
    await runReview(on, gh);
    expect(gh.approved).toEqual(["1 aaa001"]);
  });

  it("never approves a PR of a role with humanApproval, even once handed back", async () => {
    const roles = { ...doc.roles, backend: { ...doc.roles.backend, humanApproval: true } };
    const held = cfg({ ...doc, roles, github: { app: "crew-bot", approver: "crew-ok" } });
    const gh = new FakeGitHub([{}]).script(approve());
    await runReview(held, gh);
    expect(gh.labelsOf(1)).toContain(L.needsHuman);
    const pr = gh.prs.get(1)!;
    pr.labels = pr.labels.filter((l) => l !== L.needsHuman);
    pr.handbackAt = gh.now();
    await runReview(held, gh);
    expect(gh.approved).toEqual([]);
    // Nothing left for a pass to do, or poke would start one every few minutes.
    expect(planReview(held, await gh.snapshots())).toEqual([]);
  });

  it("is off unless named", async () => {
    const gh = new FakeGitHub([{}]).script(approve());
    await runReview(c, gh);
    expect(gh.approved).toEqual([]);
  });
});
