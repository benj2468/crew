import { describe, expect, it } from "vitest";
import { GitHubPrClient, type GitHubRequest } from "../../src/dashboard/prclient.js";
import { proposalBranch, submitProposal, type Proposal } from "../../src/dashboard/proposal.js";
import { cfg } from "../fixtures.js";

/** A fake of Octokit's `request`: answers each route from `answers` and records every call. */
function fake(answers: Record<string, (params: Record<string, unknown>) => unknown>) {
  const calls: { route: string; params: Record<string, unknown> }[] = [];
  const request: GitHubRequest = async (route, params) => {
    calls.push({ route, params });
    const answer = answers[route];
    if (!answer) throw new Error(`unexpected ${route}`);
    return { data: answer(params) };
  };
  return { calls, request };
}

const NOW = new Date("2026-12-19T18:30:05Z");
const proposal: Proposal = {
  repo: "acme/app",
  base: "main",
  branch: proposalBranch("backend", NOW),
  title: "chore(crew): update the backend role",
  body: "body",
  commitMessage: "chore(crew): update the backend role",
  files: [{ path: "agents/backend.md", kind: "update", before: "x\n", after: "y\n" }],
  warnings: [],
  createdAt: NOW.toISOString(),
};

describe("GitHubPrClient", () => {
  it("branches from the base's head, commits every file in one commit on the branch, and opens the PR", async () => {
    const { calls, request } = fake({
      "GET /repos/{owner}/{repo}/git/ref/{ref}": (p) => ({ object: { sha: p.ref === "heads/main" ? "base0" : "branch0" } }),
      "POST /repos/{owner}/{repo}/git/refs": () => ({}),
      "GET /repos/{owner}/{repo}/git/commits/{commit_sha}": () => ({ tree: { sha: "tree0" } }),
      "POST /repos/{owner}/{repo}/git/trees": () => ({ sha: "tree1" }),
      "POST /repos/{owner}/{repo}/git/commits": () => ({ sha: "commit1" }),
      "PATCH /repos/{owner}/{repo}/git/refs/{ref}": () => ({}),
      "POST /repos/{owner}/{repo}/pulls": () => ({ number: 42, html_url: "https://github.com/acme/app/pull/42" }),
    });
    const out = await submitProposal(new GitHubPrClient(request), cfg(), proposal);
    expect(out).toEqual({ number: 42, url: "https://github.com/acme/app/pull/42", commit: "commit1" });
    const repo = { owner: "acme", repo: "app" };
    expect(calls).toEqual([
      { route: "GET /repos/{owner}/{repo}/git/ref/{ref}", params: { ...repo, ref: "heads/main" } },
      { route: "POST /repos/{owner}/{repo}/git/refs", params: { ...repo, ref: "refs/heads/crew-config/backend-20261219-183005", sha: "base0" } },
      { route: "GET /repos/{owner}/{repo}/git/ref/{ref}", params: { ...repo, ref: "heads/crew-config/backend-20261219-183005" } },
      { route: "GET /repos/{owner}/{repo}/git/commits/{commit_sha}", params: { ...repo, commit_sha: "branch0" } },
      {
        route: "POST /repos/{owner}/{repo}/git/trees",
        params: { ...repo, base_tree: "tree0", tree: [{ path: "agents/backend.md", mode: "100644", type: "blob", content: "y\n" }] },
      },
      {
        route: "POST /repos/{owner}/{repo}/git/commits",
        params: { ...repo, message: "chore(crew): update the backend role", tree: "tree1", parents: ["branch0"] },
      },
      { route: "PATCH /repos/{owner}/{repo}/git/refs/{ref}", params: { ...repo, ref: "heads/crew-config/backend-20261219-183005", sha: "commit1", force: false } },
      {
        route: "POST /repos/{owner}/{repo}/pulls",
        params: { ...repo, title: "chore(crew): update the backend role", body: "body", head: "crew-config/backend-20261219-183005", base: "main" },
      },
    ]);
  });

  it("never writes the base: no call names it except the read of its head and the PR's base", async () => {
    const { calls, request } = fake({
      "GET /repos/{owner}/{repo}/git/ref/{ref}": () => ({ object: { sha: "s" } }),
      "POST /repos/{owner}/{repo}/git/refs": () => ({}),
      "GET /repos/{owner}/{repo}/git/commits/{commit_sha}": () => ({ tree: { sha: "t" } }),
      "POST /repos/{owner}/{repo}/git/trees": () => ({ sha: "t2" }),
      "POST /repos/{owner}/{repo}/git/commits": () => ({ sha: "c" }),
      "PATCH /repos/{owner}/{repo}/git/refs/{ref}": () => ({}),
      "POST /repos/{owner}/{repo}/pulls": () => ({ number: 1, html_url: "u" }),
    });
    await submitProposal(new GitHubPrClient(request), cfg(), proposal);
    const writes = calls.filter((c) => !c.route.startsWith("GET") && !c.route.endsWith("/pulls"));
    for (const w of writes) expect(JSON.stringify(w.params)).not.toMatch(/heads\/main"/);
  });

  it("reports the step GitHub refused", async () => {
    const { request } = fake({
      "GET /repos/{owner}/{repo}/git/ref/{ref}": () => ({ object: { sha: "s" } }),
      "POST /repos/{owner}/{repo}/git/refs": () => {
        throw new Error("Reference already exists");
      },
    });
    await expect(submitProposal(new GitHubPrClient(request), cfg(), proposal)).rejects.toThrow(
      "creating branch crew-config/backend-20261219-183005: Reference already exists",
    );
  });

  it("refuses a repo that is not owner/name", async () => {
    const { request } = fake({});
    await expect(new GitHubPrClient(request).headSha("acme", "main")).rejects.toThrow(/owner\/name/);
  });
});
