import { describe, expect, it } from "vitest";
import {
  prBody,
  proposalBranch,
  proposalProblems,
  prTitle,
  RecordingPrClient,
  submitProposal,
  type PrClient,
  type Proposal,
} from "../../src/dashboard/proposal.js";
import { baseDoc, cfg } from "../fixtures.js";

const NOW = new Date("2026-11-28T19:05:09Z");

function proposal(over: Partial<Proposal> = {}): Proposal {
  return {
    repo: "acme/app",
    base: "main",
    branch: proposalBranch("backend", NOW),
    title: prTitle("backend", false),
    body: "body",
    commitMessage: "chore(crew): update the backend role",
    files: [
      { path: "crew.yaml", kind: "update", before: "a\n", after: "b\n" },
      { path: "agents/backend.md", kind: "update", before: "x\n", after: "y\n" },
    ],
    warnings: [],
    createdAt: NOW.toISOString(),
    ...over,
  };
}

describe("proposalBranch and prTitle", () => {
  it("names the branch outside every role prefix, stamped in UTC", () => {
    expect(proposalBranch("backend", NOW)).toBe("crew-config/backend-20261128-190509");
  });

  it("titles new and updated roles", () => {
    expect(prTitle("docs", true)).toBe("feat(crew): add the docs role");
    expect(prTitle("backend", false)).toBe("chore(crew): update the backend role");
  });
});

describe("prBody", () => {
  const body = prBody({
    role: "backend",
    isNew: false,
    changes: ["model: sonnet → opus"],
    lane: { gained: ["docs/a.md"], lost: Array.from({ length: 25 }, (_, i) => `server/f${i}.rs`), after: 12 },
    introduced: ["warning: role backend: lane include \"x/**\" matches no file"],
    resolved: [],
    files: ["crew.yaml", "agents/backend.md"],
    warnings: ["the config was read from outside the control repo"],
  });

  it("carries the field changes, lane impact, check delta, files and warnings", () => {
    expect(body).toContain("model: sonnet → opus");
    expect(body).toContain("docs/a.md");
    expect(body).toContain("server/f19.rs");
    expect(body).not.toContain("server/f20.rs");
    expect(body).toMatch(/and 5 more/);
    expect(body).toContain("matches no file");
    expect(body).toContain("agents/backend.md");
    expect(body).toContain("outside the control repo");
  });

  it("says a human made it and that it applies only once merged", () => {
    expect(body).toMatch(/dashboard/i);
    expect(body).toMatch(/default branch/);
  });
});

describe("proposalProblems", () => {
  const c = cfg();

  it("accepts a well-formed proposal", () => {
    expect(proposalProblems(c, proposal())).toEqual([]);
  });

  it("refuses the base branch, a role's prefix, and no files", () => {
    expect(proposalProblems(c, proposal({ branch: "main" }))).toHaveLength(1);
    expect(proposalProblems(c, proposal({ branch: "crew/backend/x" }))).toHaveLength(1);
    const doc = baseDoc();
    doc.branchPrefix = "agent/{role}/";
    expect(proposalProblems(cfg(doc), proposal({ branch: "agent/security/x" }))).toHaveLength(1);
    expect(proposalProblems(c, proposal({ files: [] }))).toHaveLength(1);
  });

  it("refuses paths that escape the repo", () => {
    for (const path of ["/etc/x", "../x", "a/../../x", "a//b", ""]) {
      expect(proposalProblems(c, proposal({ files: [{ path, kind: "create", before: "", after: "x" }] })), path).toHaveLength(1);
    }
  });
});

describe("submitProposal", () => {
  it("branches from the base, commits on the branch, then opens the PR", async () => {
    const client = new RecordingPrClient();
    const r = await submitProposal(client, cfg(), proposal());
    expect(client.calls).toEqual([
      { op: "headSha", repo: "acme/app", branch: "main" },
      { op: "createBranch", repo: "acme/app", branch: "crew-config/backend-20261128-190509", sha: expect.any(String) },
      {
        op: "commitFiles",
        repo: "acme/app",
        branch: "crew-config/backend-20261128-190509",
        message: "chore(crew): update the backend role",
        paths: ["crew.yaml", "agents/backend.md"],
      },
      { op: "openPullRequest", repo: "acme/app", title: "chore(crew): update the backend role", head: "crew-config/backend-20261128-190509", base: "main" },
    ]);
    expect(r).toMatchObject({ number: expect.any(Number), url: expect.any(String), commit: expect.any(String) });
  });

  it("never commits to the base branch", async () => {
    const client = new RecordingPrClient();
    await submitProposal(client, cfg(), proposal());
    for (const call of client.calls) {
      if (call.op === "commitFiles" || call.op === "createBranch") expect(call.branch).not.toBe("main");
    }
  });

  it("makes no call for a refused proposal", async () => {
    const client = new RecordingPrClient();
    await expect(submitProposal(client, cfg(), proposal({ branch: "main" }))).rejects.toThrow(/base/);
    expect(client.calls).toEqual([]);
  });

  it("names the step that failed", async () => {
    const failing: PrClient = {
      headSha: async () => "abc",
      createBranch: async () => {
        throw new Error("reference already exists");
      },
      commitFiles: async () => "x",
      openPullRequest: async () => ({ number: 1, url: "u" }),
    };
    await expect(submitProposal(failing, cfg(), proposal())).rejects.toThrow(/creating branch.*reference already exists/);
  });

  it("passes file contents, not diffs, to the client", async () => {
    let got: readonly { path: string; content: string }[] = [];
    const spy: PrClient = {
      headSha: async () => "abc",
      createBranch: async () => {},
      commitFiles: async (_r, _b, _m, files) => {
        got = files;
        return "c";
      },
      openPullRequest: async () => ({ number: 1, url: "u" }),
    };
    await submitProposal(spy, cfg(), proposal());
    expect(got).toEqual([
      { path: "crew.yaml", content: "b\n" },
      { path: "agents/backend.md", content: "y\n" },
    ]);
  });
});
