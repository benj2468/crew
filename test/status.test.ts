import { describe, expect, it } from "vitest";
import { computeStatus, formatStatus, inLoop, loopState, roleOfBranch, type PrSnapshot } from "../src/status.js";
import { baseDoc, cfg } from "./fixtures.js";

const c = cfg();
const L = c.labels;

function pr(over: Partial<PrSnapshot>): PrSnapshot {
  return {
    repo: "acme/app",
    number: 1,
    title: "feat: thing",
    headRefName: "crew/backend/thing",
    author: "alice",
    fromFork: false,
    draft: false,
    labels: [],
    reviews: [],
    handbackAt: null,
    headSha: "abc123",
    files: [],
    lastWord: null,
    mergeable: false,
    ...over,
  };
}

describe("roleOfBranch", () => {
  it("attributes a branch to its author role", () => {
    expect(roleOfBranch(c, "crew/security/fix-nonce")).toBe("security");
  });

  it("ignores non-agent branches, unknown roles and the reviewer", () => {
    expect(roleOfBranch(c, "feature/x")).toBeNull();
    expect(roleOfBranch(c, "crew/nobody/x")).toBeNull();
    expect(roleOfBranch(c, "crew/principal/x")).toBeNull();
  });

  it("follows a custom prefix", () => {
    const doc = baseDoc();
    doc.branchPrefix = "agent/{role}/";
    expect(roleOfBranch(cfg(doc), "agent/backend/x")).toBe("backend");
    expect(roleOfBranch(cfg(doc), "crew/backend/x")).toBeNull();
  });
});

describe("inLoop", () => {
  const withBot = (() => {
    const doc = baseDoc();
    doc.agentLogins = ["crew-bot[bot]"];
    return cfg(doc);
  })();

  it("takes every PR crew opened, whatever its branch", () => {
    expect(inLoop(withBot, pr({ author: "crew-bot[bot]" }))).toBe(true);
    expect(inLoop(withBot, pr({ author: "crew-bot[bot]", headRefName: "feature/x" }))).toBe(true);
  });

  it("takes a human's PR only once it is labelled, whatever its branch", () => {
    for (const headRefName of ["crew/backend/thing", "feature/x"]) {
      expect(inLoop(withBot, pr({ headRefName }))).toBe(false);
      expect(inLoop(withBot, pr({ headRefName, labels: ["type::bug"] }))).toBe(false);
      expect(inLoop(withBot, pr({ headRefName, labels: [L.needsReview] }))).toBe(true);
      expect(inLoop(withBot, pr({ headRefName, labels: ["crew::backend"] }))).toBe(true);
    }
  });

  it("refuses a fork or a stranger, whatever the labels", () => {
    const labels = [L.needsReview, "crew::backend"];
    expect(inLoop(withBot, pr({ labels, fromFork: true }))).toBe(false);
    expect(inLoop(withBot, pr({ labels, fromFork: true, author: "crew-bot[bot]" }))).toBe(false);
    for (const author of ["mallory", "crew-bot", null]) expect(inLoop(withBot, pr({ labels, author }))).toBe(false);
  });

  it("goes by the role's branch when agents post as a human's account", () => {
    expect(inLoop(c, pr({}))).toBe(true);
    expect(inLoop(c, pr({ headRefName: "feature/x" }))).toBe(false);
  });
});

describe("loopState", () => {
  it("is untracked with no state label", () => {
    expect(loopState(c, ["type::bug"])).toBe("untracked");
  });

  it("maps each label", () => {
    expect(loopState(c, [L.needsReview])).toBe("needs-review");
    expect(loopState(c, [L.changes])).toBe("changes");
    expect(loopState(c, [L.approved])).toBe("approved");
    expect(loopState(c, [L.needsHuman])).toBe("needs-human");
  });

  it("lets needs-human win over approved", () => {
    expect(loopState(c, [L.approved, L.needsHuman])).toBe("needs-human");
  });
});

describe("computeStatus", () => {
  it("drops non-agent PRs, forks and strangers' PRs, and sorts the rest", () => {
    const rows = computeStatus(c, [
      pr({ number: 9, headRefName: "crew/security/a" }),
      pr({ number: 3, headRefName: "human/branch" }),
      pr({ number: 5, fromFork: true, author: "mallory" }),
      pr({ number: 6, author: "mallory" }),
      pr({ number: 4 }),
    ]);
    expect(rows.map((r) => [r.number, r.role])).toEqual([
      [4, "backend"],
      [9, "security"],
    ]);
  });

  it("calls a draft a draft whatever its labels", () => {
    expect(computeStatus(c, [pr({ draft: true, labels: [L.needsReview] })])[0]!.state).toBe("draft");
  });

  it("reports state, cycle counts and the latest marker", () => {
    const [row] = computeStatus(c, [
      pr({
        labels: [L.changes],
        handbackAt: "2026-11-02T00:00:00Z",
        reviews: [
          { submittedAt: "2026-11-01T00:00:00Z", body: "<!-- crew-review verdict=changes sha=a -->" },
          { submittedAt: "2026-11-03T00:00:00Z", body: "<!-- crew-review verdict=changes sha=b notes=1 -->" },
        ],
      }),
    ]);
    expect(row).toMatchObject({
      state: "changes",
      rounds: 1,
      restarts: 0,
      lastMarker: { verdict: "changes", sha: "b", notes: 1, peers: [] },
    });
  });
});

describe("formatStatus", () => {
  it("says so when there are no PRs", () => {
    expect(formatStatus(c, [])).toBe("no open agent PRs");
  });

  it("prints one line per PR with its number, role and state", () => {
    const out = formatStatus(c, computeStatus(c, [pr({ number: 12, labels: [L.needsReview] })]));
    expect(out.split("\n")).toHaveLength(1);
    expect(out).toMatch(/^#12\s+backend\s+needs-review\s+rounds=0 restarts=0 last=none/);
  });

  it("shows a PR of no role with a dash", () => {
    expect(formatStatus(c, computeStatus(c, [pr({ headRefName: "feature/x", labels: [L.needsReview] })]))).toMatch(/^#1\s+-\s+needs-review/);
  });

  it("qualifies PR numbers with the repo in a multi-repo project", () => {
    const doc = baseDoc();
    doc.repos.push("acme/infra");
    const mc = cfg(doc);
    expect(formatStatus(mc, computeStatus(mc, [pr({ number: 5 })]))).toMatch(/^app#5\s/);
  });
});
