/**
 * GitHub reads for `status` and the loop.
 *
 * Split in two: {@link toSnapshot} is pure and holds every trust decision
 * (whose markers count, who can hand a PR back), so it is unit-tested; the
 * fetch functions only page through the REST API and hand it the results.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createAppAuth } from "@octokit/auth-app";
import { Octokit } from "@octokit/rest";
import { installationsFor, loadAppCredentials, resolveAppDir, type AppCredentials } from "./appauth.js";
import type { Config } from "./config.js";
import type { ReviewPost } from "./markers.js";
import { agentRoleOf, type PrSnapshot } from "./status.js";
import { classifyPost } from "./trust.js";

/** Per-PR reads beyond reviews, comments and events, which only the loop needs. */
export interface SnapshotExtras {
  /** Inline review comments (`pulls.listReviewComments`). */
  reviewComments?: readonly RawPost[];
  /** The PR's changed file paths. */
  files?: readonly string[];
}

/** The fields of a REST pull request that crew reads. */
export interface RawPull {
  number: number;
  title: string;
  /** Who opened it; null for a deleted account. */
  user: { login: string } | null;
  /** `repo` is null when the head repository (a fork) has been deleted. */
  head: { ref: string; sha: string; repo: { full_name: string } | null };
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
 * - `lastWord` is the newest non-empty post by a human or the team across
 *   reviews, comments and inline comments, classified by `classifyPost`.
 */
export function toSnapshot(
  config: Config,
  repo: string,
  pull: RawPull,
  reviews: readonly RawPost[],
  comments: readonly RawPost[],
  events: readonly RawEvent[],
  extras: SnapshotExtras = {},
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

  let lastWord: PrSnapshot["lastWord"] = null;
  const all: [RawPost, string | null | undefined][] = [
    ...reviews.map((r): [RawPost, string | null | undefined] => [r, r.submitted_at]),
    ...comments.map((c): [RawPost, string | undefined] => [c, c.created_at]),
    ...(extras.reviewComments ?? []).map((c): [RawPost, string | undefined] => [c, c.created_at]),
  ];
  for (const [post, at] of all) {
    if (!at || !post.body) continue;
    const trust = classifyPost(config, post.user?.login, post.body);
    if (trust === "untrusted") continue;
    if (lastWord === null || Date.parse(at) > Date.parse(lastWord.at)) lastWord = { at, trust };
  }

  return {
    repo,
    number: pull.number,
    title: pull.title,
    headRefName: pull.head.ref,
    author: pull.user?.login ?? null,
    // A deleted head repo can only have been a fork: the project's own repo exists.
    fromFork: pull.head.repo?.full_name !== repo,
    labels: pull.labels.flatMap((l) => (l.name ? [l.name] : [])),
    reviews: posts,
    handbackAt,
    headSha: pull.head.sha,
    files: [...(extras.files ?? [])],
    lastWord,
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

/** A GitHub client per project repo, and who it acts as. */
export interface GitHubAccess {
  /** The client to use for `repo` (`owner/name`). */
  forRepo(repo: string): Octokit;
  /** `<slug>[bot]` for an App, or the operator's login. */
  login: string;
  /** Set when acting as an App. */
  app?: { slug: string; permissions: Record<string, string> };
}

/**
 * Access as the config's GitHub App: one installation client per repo, each
 * refreshing its hour-long token on its own (`@octokit/auth-app`).
 *
 * @throws listing every repo the App is not installed on, with the URL to fix it.
 */
export async function appAccess(config: Config, creds: AppCredentials): Promise<GitHubAccess> {
  // A 404 from the installation lookup is an expected answer ("not installed"), so the
  // request log is silenced here; every other failure still throws and is reported.
  const quiet = { debug() {}, info() {}, warn: console.warn, error() {} };
  const asApp = new Octokit({
    authStrategy: createAppAuth,
    auth: { appId: creds.id, privateKey: creds.privateKey },
    log: quiet,
  });
  const { data: app } = await asApp.rest.apps.getAuthenticated();
  if (!app) throw new Error(`GitHub returned no App for id ${creds.id}`);
  const lookup = async (repo: string) => {
    const [owner, name] = repo.split("/") as [string, string];
    try {
      return (await asApp.rest.apps.getRepoInstallation({ owner, repo: name })).data.id;
    } catch (e) {
      if ((e as { status?: number }).status === 404) return null;
      throw e;
    }
  };
  const found = await installationsFor(config.repos, lookup);
  if (!found.ok) {
    throw new Error(
      `App ${creds.slug} is not installed on ${found.missing.join(", ")}; add ${found.missing.length > 1 ? "them" : "it"} at ` +
        `https://github.com/apps/${creds.slug}/installations/new`,
    );
  }
  const clients = new Map<number, Octokit>();
  for (const id of new Set(found.installations.values())) {
    clients.set(
      id,
      new Octokit({ authStrategy: createAppAuth, auth: { appId: creds.id, privateKey: creds.privateKey, installationId: id } }),
    );
  }
  return {
    forRepo: (repo) => {
      const id = found.installations.get(repo);
      if (id === undefined) throw new Error(`${repo} is not one of the project's repos`);
      return clients.get(id)!;
    },
    login: `${creds.slug}[bot]`,
    app: { slug: creds.slug, permissions: { ...(app.permissions as Record<string, string>) } },
  };
}

/**
 * GitHub access for `config`: as its App when it names one (credentials from
 * `$CREW_APP_DIR` or `~/.config/crew/apps/<slug>/`), else as the operator.
 */
export async function configAccess(config: Config): Promise<GitHubAccess> {
  const slug = config.github.app;
  if (!slug) return operatorAccess();
  const dir = resolveAppDir(slug, process.env, homedir());
  return appAccess(config, loadAppCredentials(dir, slug, (p) => readFileSync(p, "utf8")));
}

/** Access as the operator (`gh` login or `GH_TOKEN`), for configs that name no App. */
export async function operatorAccess(): Promise<GitHubAccess> {
  const octokit = operatorOctokit();
  const { data } = await octokit.rest.users.getAuthenticated();
  return { forRepo: () => octokit, login: data.login };
}

/** Snapshots of every open agent PR across the project's repos. */
export async function fetchSnapshots(access: GitHubAccess, config: Config): Promise<PrSnapshot[]> {
  const out: PrSnapshot[] = [];
  for (const repo of config.repos) {
    const octokit = access.forRepo(repo);
    const [owner, name] = repo.split("/") as [string, string];
    const pulls = await octokit.paginate(octokit.rest.pulls.list, { owner, repo: name, state: "open", per_page: 100 });
    // The full agent-PR rule, applied before any per-PR request: listing every
    // page means a flood of strangers' PRs cannot hide an agent PR, and
    // filtering here means each one costs no further calls.
    const agentPulls = pulls.filter((p) => agentRoleOf(config, toSnapshot(config, repo, p, [], [], [])) !== null);
    const snaps = await Promise.all(
      agentPulls.map(async (p) => {
        const q = { owner, repo: name, per_page: 100 };
        const [reviews, comments, events, reviewComments, files] = await Promise.all([
          octokit.paginate(octokit.rest.pulls.listReviews, { ...q, pull_number: p.number }),
          octokit.paginate(octokit.rest.issues.listComments, { ...q, issue_number: p.number }),
          octokit.paginate(octokit.rest.issues.listEventsForTimeline, { ...q, issue_number: p.number }),
          octokit.paginate(octokit.rest.pulls.listReviewComments, { ...q, pull_number: p.number }),
          octokit.paginate(octokit.rest.pulls.listFiles, { ...q, pull_number: p.number }),
        ]);
        return toSnapshot(config, repo, p, reviews, comments, events as RawEvent[], {
          reviewComments,
          files: files.map((f) => f.filename),
        });
      }),
    );
    out.push(...snaps);
  }
  return out;
}
