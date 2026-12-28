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
import { APP_PERMISSIONS } from "./app.js";
import { installationsFor, loadAppCredentials, resolveAppDir, type AppCredentials } from "./appauth.js";
import type { Config, MergeMethod } from "./config.js";
import { apiUrl, githubHost, tokenVars } from "./host.js";
import type { ReviewPost } from "./markers.js";
import { inLoop, loopState, type PrSnapshot } from "./status.js";
import { throttledFetch, type ThrottleOptions } from "./throttle.js";
import { classifyPost, isTrustedLogin } from "./trust.js";
import type { Board } from "./prompt.js";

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
  draft?: boolean;
  /** Who opened it; null for a deleted account. */
  user: { login: string } | null;
  /** `repo` is null when the head repository (a fork) has been deleted. */
  head: { ref: string; sha: string; repo: { full_name: string } | null };
  labels: { name?: string }[];
  /** GitHub's own word on whether it can be merged now. Only a single-PR read has it. */
  mergeable_state?: string;
}

/** A PR review or an issue comment, as the REST API returns it. */
export interface RawPost {
  user: { login: string } | null;
  body?: string | null;
  /** Set on reviews. */
  submitted_at?: string | null;
  /** Set on reviews: `APPROVED`, `DISMISSED`, … */
  state?: string;
  /** Set on reviews: the head it was submitted on. */
  commit_id?: string | null;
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
  // The orchestrator's notices (escalations, restarts) are bookkeeping, not
  // an answer: one posted after a human's comment must not hide that comment.
  const notice = `${config.agentSignature} **orchestrator**`;
  for (const [post, at] of all) {
    if (!at || !post.body || post.body.trimStart().startsWith(notice)) continue;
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
    draft: pull.draft === true,
    labels: pull.labels.flatMap((l) => (l.name ? [l.name] : [])),
    reviews: posts,
    handbackAt,
    headSha: pull.head.sha,
    files: [...(extras.files ?? [])],
    lastWord,
    // has_hooks is clean on a server with pre-receive hooks.
    mergeable: pull.mergeable_state === "clean" || pull.mergeable_state === "has_hooks",
    // A dismissed one counts too, so a human's dismissal sticks.
    approverDone: reviews.some(
      (r) =>
        r.user?.login === `${config.github.approver}[bot]` &&
        r.commit_id === pull.head.sha &&
        (r.state === "APPROVED" || r.state === "DISMISSED"),
    ),
  };
}

/**
 * An Octokit authenticated as the operator: `GH_TOKEN` or `GITHUB_TOKEN`
 * (`GH_ENTERPRISE_TOKEN` or `GITHUB_ENTERPRISE_TOKEN` for a server) if set, else
 * whatever `gh auth token` prints. M2 replaces this with the GitHub App's
 * installation token.
 */
export function operatorOctokit(throttle: ThrottleOptions = {}): Octokit {
  const [first, second] = tokenVars();
  const auth =
    process.env[first] ||
    process.env[second] ||
    execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  return new Octokit({ auth, baseUrl: apiUrl(), request: { fetch: throttledFetch(throttle) } });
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
export async function appAccess(config: Config, creds: AppCredentials, throttle: ThrottleOptions = {}): Promise<GitHubAccess> {
  // A 404 from the installation lookup is an expected answer ("not installed"), so the
  // request log is silenced here; every other failure still throws and is reported.
  const quiet = { debug() {}, info() {}, warn: console.warn, error() {} };
  const asApp = new Octokit({
    authStrategy: createAppAuth,
    auth: { appId: creds.id, privateKey: creds.privateKey },
    baseUrl: apiUrl(),
    log: quiet,
    request: { fetch: throttledFetch(throttle) },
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
        `${app.html_url}/installations/new`,
    );
  }
  const clients = new Map<number, Octokit>();
  for (const id of new Set(found.installations.values())) {
    clients.set(
      id,
      new Octokit({
        authStrategy: createAppAuth,
        auth: { appId: creds.id, privateKey: creds.privateKey, installationId: id },
        baseUrl: apiUrl(),
        request: { fetch: throttledFetch(throttle) },
      }),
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
 * Every client caps its requests in flight; `throttle.maxWaitMs` also has it
 * wait out a rate limit rather than fail.
 */
export async function configAccess(config: Config, throttle: ThrottleOptions = {}): Promise<GitHubAccess> {
  const slug = config.github.app;
  if (!slug) return operatorAccess(throttle);
  const dir = resolveAppDir(slug, process.env, homedir());
  return appAccess(config, loadAppCredentials(dir, slug, (p) => readFileSync(p, "utf8")), throttle);
}

/**
 * Access as the config's approver App. `CREW_APP_DIR` names the main App's
 * directory, so it does not apply here.
 */
export async function approverAccess(config: Config, throttle: ThrottleOptions = {}): Promise<GitHubAccess> {
  const slug = config.github.approver;
  if (!slug) throw new Error("the config names no github.approver");
  const dir = resolveAppDir(slug, { ...process.env, CREW_APP_DIR: undefined }, homedir());
  return appAccess(config, loadAppCredentials(dir, slug, (p) => readFileSync(p, "utf8")), throttle);
}

/** Access as the operator (`gh` login or `GH_TOKEN`), for configs that name no App. */
export async function operatorAccess(throttle: ThrottleOptions = {}): Promise<GitHubAccess> {
  const octokit = operatorOctokit(throttle);
  const { data } = await octokit.rest.users.getAuthenticated();
  return { forRepo: () => octokit, login: data.login };
}

/** Snapshots of every open PR in the loop across the project's repos. */
export async function fetchSnapshots(access: GitHubAccess, config: Config): Promise<PrSnapshot[]> {
  const out: PrSnapshot[] = [];
  for (const repo of config.repos) {
    const octokit = access.forRepo(repo);
    const [owner, name] = repo.split("/") as [string, string];
    const pulls = await octokit.paginate(octokit.rest.pulls.list, { owner, repo: name, state: "open", per_page: 100 });
    // The full rule for what is in the loop, applied before any per-PR request: listing every
    // page means a flood of strangers' PRs cannot hide one of ours, and
    // filtering here means each one costs no further calls.
    const agentPulls = pulls.filter((p) => inLoop(config, toSnapshot(config, repo, p, [], [], [])));
    out.push(...(await Promise.all(agentPulls.map((p) => snapshotOf(octokit, config, repo, p)))));
  }
  return out;
}

/** Every per-PR read a snapshot needs, for one pull already listed or fetched. */
async function snapshotOf(octokit: Octokit, config: Config, repo: string, p: RawPull): Promise<PrSnapshot> {
  const [owner, name] = repo.split("/") as [string, string];
  const q = { owner, repo: name, per_page: 100 };
  // A listed pull does not say whether it can be merged, so ask, but only for one crew might merge.
  const ask = config.merge && p.mergeable_state === undefined && loopState(config, p.labels.flatMap((l) => l.name ?? [])) === "approved";
  const [pull, reviews, comments, events, reviewComments, files] = await Promise.all([
    ask ? octokit.rest.pulls.get({ owner, repo: name, pull_number: p.number }).then((r) => r.data) : p,
    octokit.paginate(octokit.rest.pulls.listReviews, { ...q, pull_number: p.number }),
    octokit.paginate(octokit.rest.issues.listComments, { ...q, issue_number: p.number }),
    octokit.paginate(octokit.rest.issues.listEventsForTimeline, { ...q, issue_number: p.number }),
    octokit.paginate(octokit.rest.pulls.listReviewComments, { ...q, pull_number: p.number }),
    octokit.paginate(octokit.rest.pulls.listFiles, { ...q, pull_number: p.number }),
  ]);
  return toSnapshot(config, repo, pull, reviews, comments, events as RawEvent[], {
    reviewComments,
    // A rename touches both paths, so moving a file out of a gate still trips it.
    files: files.flatMap((f) => (f.previous_filename ? [f.previous_filename, f.filename] : [f.filename])),
  });
}

/** A fresh snapshot of one PR, open or not. */
export async function fetchSnapshot(access: GitHubAccess, config: Config, pr: { repo: string; number: number }): Promise<PrSnapshot> {
  const octokit = access.forRepo(pr.repo);
  const [owner, name] = pr.repo.split("/") as [string, string];
  const { data } = await octokit.rest.pulls.get({ owner, repo: name, pull_number: pr.number });
  return snapshotOf(octokit, config, pr.repo, data);
}

/**
 * Everything open across the project's repos, for a session's context block:
 * every PR and issue (titles included; the prompt builder withholds
 * strangers'), and each role's log issue. A log issue is an open issue with
 * the log label, opened by a trusted login, titled `Agent log: <role title>`.
 */
export async function fetchBoard(access: GitHubAccess, config: Config): Promise<Board> {
  const board: Board = { prs: [], issues: [], logIssues: {} };
  const titles = new Map(Object.entries(config.roles).map(([n, r]) => [`Agent log: ${r.title ?? n}`, n]));
  for (const repo of config.repos) {
    const octokit = access.forRepo(repo);
    const [owner, name] = repo.split("/") as [string, string];
    const q = { owner, repo: name, state: "open" as const, per_page: 100 };
    const [pulls, issues] = await Promise.all([
      octokit.paginate(octokit.rest.pulls.list, q),
      octokit.paginate(octokit.rest.issues.listForRepo, q),
    ]);
    for (const p of pulls) {
      board.prs.push({
        repo,
        number: p.number,
        title: p.title,
        headRefName: p.head.ref,
        labels: p.labels.flatMap((l) => (l.name ? [l.name] : [])),
        author: p.user?.login ?? null,
        fromFork: p.head.repo?.full_name !== repo,
        draft: p.draft === true,
      });
    }
    for (const i of issues) {
      if (i.pull_request) continue;
      const labels = i.labels.flatMap((l) => (typeof l === "string" ? [l] : l.name ? [l.name] : []));
      const author = i.user?.login ?? null;
      board.issues.push({ repo, number: i.number, title: i.title, labels, author });
      const role = titles.get(i.title);
      if (role && labels.includes(config.labels.log) && isTrustedLogin(config, author) && board.logIssues[role] === undefined) {
        board.logIssues[role] = i.number;
      }
    }
  }
  return board;
}

/** Add and remove labels on a PR. Removing a label that is already gone is not an error. */
export async function editPrLabels(access: GitHubAccess, pr: { repo: string; number: number }, add: string[], remove: string[]): Promise<void> {
  const octokit = access.forRepo(pr.repo);
  const [owner, name] = pr.repo.split("/") as [string, string];
  const q = { owner, repo: name, issue_number: pr.number };
  if (add.length) await octokit.rest.issues.addLabels({ ...q, labels: add });
  for (const label of remove) {
    try {
      await octokit.rest.issues.removeLabel({ ...q, name: label });
    } catch (e) {
      if ((e as { status?: number }).status !== 404) throw e;
    }
  }
}

/** Close a PR, leaving its head branch in place so a human can reopen it. */
export async function closePr(access: GitHubAccess, pr: { repo: string; number: number }): Promise<void> {
  const octokit = access.forRepo(pr.repo);
  const [owner, name] = pr.repo.split("/") as [string, string];
  await octokit.rest.pulls.update({ owner, repo: name, pull_number: pr.number, state: "closed" });
}

/** Merge a PR if its head is still `sha`. Throws when GitHub refuses: the token may not, or the branch's rules say no. */
export async function mergePr(access: GitHubAccess, pr: { repo: string; number: number }, sha: string, method: MergeMethod): Promise<void> {
  const octokit = access.forRepo(pr.repo);
  const [owner, name] = pr.repo.split("/") as [string, string];
  await octokit.rest.pulls.merge({ owner, repo: name, pull_number: pr.number, sha, merge_method: method });
}

/** Submit an approving review of `sha` as `access`: the approver App's. */
export async function approvePr(access: GitHubAccess, pr: { repo: string; number: number }, sha: string, body: string): Promise<void> {
  const [owner, name] = pr.repo.split("/") as [string, string];
  await access.forRepo(pr.repo).rest.pulls.createReview({ owner, repo: name, pull_number: pr.number, commit_id: sha, event: "APPROVE", body });
}

/** Post a comment on a PR or issue. */
export async function postComment(access: GitHubAccess, pr: { repo: string; number: number }, body: string): Promise<void> {
  const octokit = access.forRepo(pr.repo);
  const [owner, name] = pr.repo.split("/") as [string, string];
  await octokit.rest.issues.createComment({ owner, repo: name, issue_number: pr.number, body });
}

/**
 * A fresh installation token for `repo`, and when it expires. It carries
 * {@link APP_PERMISSIONS} and no more, whatever the App has; with `workflows`,
 * everything the App has.
 */
export async function mintInstallationToken(creds: AppCredentials, repo: string, workflows = false): Promise<{ token: string; expiresAt: string }> {
  const [owner, name] = repo.split("/") as [string, string];
  const asApp = new Octokit({ authStrategy: createAppAuth, auth: { appId: creds.id, privateKey: creds.privateKey }, baseUrl: apiUrl() });
  const { data: inst } = await asApp.rest.apps.getRepoInstallation({ owner, repo: name });
  const auth = createAppAuth({ appId: creds.id, privateKey: creds.privateKey, request: asApp.request });
  const { token, expiresAt } = await auth({ type: "installation", installationId: inst.id, ...(!workflows && { permissions: { ...APP_PERMISSIONS } }) });
  return { token, expiresAt };
}

/** The commit identity of an App's bot account: `<slug>[bot]` and its noreply address. */
export async function botIdentity(access: GitHubAccess, repo: string, slug: string): Promise<{ name: string; email: string }> {
  const login = `${slug}[bot]`;
  const { data } = await access.forRepo(repo).rest.users.getByUsername({ username: login });
  return { name: login, email: `${data.id}+${login}@users.noreply.${githubHost()}` };
}
