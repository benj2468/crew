/**
 * The {@link PrClient} that talks to GitHub, through the REST API's git data
 * endpoints: read a ref, create a branch, make one commit of whole files on
 * it, open a pull request. Nothing else.
 *
 * It acts as whoever `request` is authenticated as. Design 02 decided that is
 * the manager's own `gh` login, not the agents' App: a dashboard PR is a
 * human's change, and the review loop must not mistake it for agent work
 * (`submitProposal` refuses role branch prefixes for the same reason).
 *
 * It has no call that moves the base branch: the only ref it updates is the
 * one it has just created, and `submitProposal` refuses a branch equal to the
 * base before any call is made.
 */
import type { PrClient } from "./proposal.js";

/** The shape of Octokit's `request`, which is all this client needs. */
export type GitHubRequest = (route: string, params: Record<string, unknown>) => Promise<{ data: unknown }>;

function split(repo: string): { owner: string; repo: string } {
  const m = /^([^/\s]+)\/([^/\s]+)$/.exec(repo);
  if (!m) throw new Error(`repo ${JSON.stringify(repo)} is not owner/name`);
  return { owner: m[1]!, repo: m[2]! };
}

/** A {@link PrClient} over GitHub's REST API. */
export class GitHubPrClient implements PrClient {
  constructor(private readonly request: GitHubRequest) {}

  async headSha(repo: string, branch: string): Promise<string> {
    const { data } = await this.request("GET /repos/{owner}/{repo}/git/ref/{ref}", { ...split(repo), ref: `heads/${branch}` });
    return (data as { object: { sha: string } }).object.sha;
  }

  async createBranch(repo: string, branch: string, sha: string): Promise<void> {
    // Creating a ref fails with 422 when it exists, which is what the interface asks for.
    await this.request("POST /repos/{owner}/{repo}/git/refs", { ...split(repo), ref: `refs/heads/${branch}`, sha });
  }

  async commitFiles(repo: string, branch: string, message: string, files: readonly { path: string; content: string }[]): Promise<string> {
    const r = split(repo);
    const parent = await this.headSha(repo, branch);
    const { data: commit } = await this.request("GET /repos/{owner}/{repo}/git/commits/{commit_sha}", { ...r, commit_sha: parent });
    // Mode 100644: the dashboard only writes text (config, prompts, beans), never an executable.
    const { data: tree } = await this.request("POST /repos/{owner}/{repo}/git/trees", {
      ...r,
      base_tree: (commit as { tree: { sha: string } }).tree.sha,
      tree: files.map((f) => ({ path: f.path, mode: "100644", type: "blob", content: f.content })),
    });
    const { data: made } = await this.request("POST /repos/{owner}/{repo}/git/commits", {
      ...r,
      message,
      tree: (tree as { sha: string }).sha,
      parents: [parent],
    });
    const sha = (made as { sha: string }).sha;
    await this.request("PATCH /repos/{owner}/{repo}/git/refs/{ref}", { ...r, ref: `heads/${branch}`, sha, force: false });
    return sha;
  }

  async openPullRequest(repo: string, pr: { title: string; body: string; head: string; base: string }): Promise<{ number: number; url: string }> {
    const { data } = await this.request("POST /repos/{owner}/{repo}/pulls", { ...split(repo), ...pr });
    const d = data as { number: number; html_url: string };
    return { number: d.number, url: d.html_url };
  }
}
