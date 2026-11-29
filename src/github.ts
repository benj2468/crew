/**
 * GitHub reads for `status` and the loop.
 *
 * Split in two: {@link toSnapshot} is pure and holds every trust decision
 * (whose markers count, who can hand a PR back), so it is unit-tested; the
 * fetch functions only page through the REST API and hand it the results.
 */
import { execFileSync } from "node:child_process";
import { Octokit } from "@octokit/rest";
import type { Config } from "./config.js";
import type { ReviewPost } from "./markers.js";
import { roleOfBranch, type PrSnapshot } from "./status.js";

/** The fields of a REST pull request that crew reads. */
export interface RawPull {
  number: number;
  title: string;
  head: { ref: string };
  labels: { name?: string }[];
}

/** A PR review or an issue comment, as the REST API returns it. */
export interface RawPost {
  user: { login: string } | null;
  body?: string | null;
  /** Set on reviews. */
  submitted_at?: string | null;
  /** Set on issue comments. */
  created_at?: string;
}

/** An issue timeline event, as the REST API returns it. */
export interface RawEvent {
  event?: string;
  label?: { name: string };
  actor?: { login: string } | null;
  created_at?: string;
}

/**
 * Build a PR snapshot from raw API results.
 *
 * - Review posts are the PR's reviews and issue comments together (so both
 *   `review.style`s are read), oldest first, keeping only those written by a
 *   login in `humans` or `agentLogins`. A marker from anyone else would let
 *   them forge a verdict.
 * - `handbackAt` is the latest removal of the needs-human label by a login in
 *   `humans`; the orchestrator, or an agent, removing it is not a hand-back.
 */
export function toSnapshot(
  config: Config,
  repo: string,
  pull: RawPull,
  reviews: readonly RawPost[],
  comments: readonly RawPost[],
  events: readonly RawEvent[],
): PrSnapshot {
  const trusted = new Set([...config.humans, ...config.agentLogins]);
  const humans = new Set(config.humans);

  const posts: ReviewPost[] = [];
  const keep = (p: RawPost, at: string | null | undefined) => {
    if (p.user && trusted.has(p.user.login) && at && p.body) posts.push({ submittedAt: at, body: p.body });
  };
  for (const r of reviews) keep(r, r.submitted_at);
  for (const c of comments) keep(c, c.created_at);
  posts.sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt));

  let handbackAt: string | null = null;
  for (const e of events) {
    if (
      e.event === "unlabeled" &&
      e.label?.name === config.labels.needsHuman &&
      e.actor &&
      humans.has(e.actor.login) &&
      e.created_at &&
      (handbackAt === null || Date.parse(e.created_at) > Date.parse(handbackAt))
    ) {
      handbackAt = e.created_at;
    }
  }

  return {
    repo,
    number: pull.number,
    title: pull.title,
    headRefName: pull.head.ref,
    labels: pull.labels.flatMap((l) => (l.name ? [l.name] : [])),
    reviews: posts,
    handbackAt,
  };
}

/**
 * An Octokit authenticated as the operator: `GH_TOKEN` or `GITHUB_TOKEN` if
 * set, else whatever `gh auth token` prints. M2 replaces this with the
 * GitHub App's installation token.
 */
export function operatorOctokit(): Octokit {
  const auth =
    process.env.GH_TOKEN ||
    process.env.GITHUB_TOKEN ||
    execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  return new Octokit({ auth });
}

/** Snapshots of every open agent PR across the project's repos. */
export async function fetchSnapshots(octokit: Octokit, config: Config): Promise<PrSnapshot[]> {
  const out: PrSnapshot[] = [];
  for (const repo of config.repos) {
    const [owner, name] = repo.split("/") as [string, string];
    const pulls = await octokit.paginate(octokit.rest.pulls.list, { owner, repo: name, state: "open", per_page: 100 });
    const agentPulls = pulls.filter((p) => roleOfBranch(config, p.head.ref) !== null);
    const snaps = await Promise.all(
      agentPulls.map(async (p) => {
        const q = { owner, repo: name, per_page: 100 };
        const [reviews, comments, events] = await Promise.all([
          octokit.paginate(octokit.rest.pulls.listReviews, { ...q, pull_number: p.number }),
          octokit.paginate(octokit.rest.issues.listComments, { ...q, issue_number: p.number }),
          octokit.paginate(octokit.rest.issues.listEventsForTimeline, { ...q, issue_number: p.number }),
        ]);
        return toSnapshot(config, repo, p, reviews, comments, events as RawEvent[]);
      }),
    );
    out.push(...snaps);
  }
  return out;
}
