/**
 * `crew status`: every open agent PR with its author role, loop state and
 * round count. Pure: the GitHub reads happen in `github.ts`, which hands this
 * module {@link PrSnapshot}s.
 */
import { authors, branchPrefixFor, roleLabelFor, type Config } from "./config.js";
import { cycleCounts, parseMarker, type Marker, type ReviewPost } from "./markers.js";
import { isTrustedLogin } from "./trust.js";

/** Everything `status` needs to know about one open PR. */
export interface PrSnapshot {
  /** `owner/name`. */
  repo: string;
  number: number;
  title: string;
  headRefName: string;
  /** Login of the account that opened the PR (REST form: an App is `name[bot]`), or null if deleted. */
  author: string | null;
  /** Whether the head branch lives in another repository (a fork). */
  fromFork: boolean;
  /** Whether GitHub has it as a draft: still being written, so the loop leaves it alone. */
  draft: boolean;
  labels: readonly string[];
  /** Posts that may carry a review marker, oldest first. */
  reviews: readonly ReviewPost[];
  /** When a human last removed the needs-human label, or null. */
  handbackAt: string | null;
  /** The head commit. A review marker for any other sha is of an older push. */
  headSha: string;
  /** Repo-relative paths the PR changes (empty when not fetched). */
  files: readonly string[];
  /**
   * The newest post by a human or the team (reviews, comments, inline
   * comments), and whose it was. `human` means the human is waiting on the
   * agents. Strangers' posts never take the last word.
   */
  lastWord: { at: string; trust: "human" | "team" } | null;
  /** GitHub would merge it now, checks green. False when not asked or not yet known. */
  mergeable: boolean;
  /** `github.approver` has reviewed this head: approved it, or had that approval dismissed. */
  approverDone?: boolean;
}

/**
 * A PR's position in the review loop. `untracked` means no state label yet;
 * `draft` that it is outside the loop, whatever its labels, until it is marked
 * ready for review.
 */
export type LoopState = "draft" | "needs-human" | "approved" | "changes" | "needs-review" | "untracked";

/** One row of `crew status`. */
export interface PrStatus {
  repo: string;
  number: number;
  title: string;
  /** The author role, or null for a PR on no role's branch. */
  role: string | null;
  state: LoopState;
  rounds: number;
  restarts: number;
  /** The latest marker on the PR, across every cycle. */
  lastMarker: Marker | null;
}

/** The author role a branch belongs to, from `branchPrefix`, or null. */
export function roleOfBranch(config: Config, branch: string): string | null {
  for (const [name] of authors(config)) {
    if (branch.startsWith(branchPrefixFor(config, name))) return name;
  }
  return null;
}

/**
 * Whether crew itself opened a PR: its author is one of `agentLogins`. Without
 * any, agents post as a human's account, and only a role's branch tells their
 * PRs from that human's.
 */
export function openedByCrew(config: Config, pr: Pick<PrSnapshot, "author" | "headRefName">): boolean {
  if (config.agentLogins.length > 0) return pr.author !== null && config.agentLogins.includes(pr.author);
  return isTrustedLogin(config, pr.author) && roleOfBranch(config, pr.headRefName) !== null;
}

/**
 * Whether the review loop acts on a PR: crew opened it, or a human did and it
 * carries a state or role label. Adding `labels.needsReview` is how a human
 * asks for a review: GitHub cannot request one from an App, nor from a PR's
 * own author.
 *
 * The labels are not enough: the PR gets checked out and built, so it must be
 * on a branch of the project's own repo, opened by a human or `agentLogins`.
 */
export function inLoop(config: Config, pr: Pick<PrSnapshot, "fromFork" | "author" | "headRefName" | "labels">): boolean {
  if (pr.fromFork || !isTrustedLogin(config, pr.author)) return false;
  return (
    openedByCrew(config, pr) ||
    loopState(config, pr.labels) !== "untracked" ||
    authors(config).some(([role]) => pr.labels.includes(roleLabelFor(config, role)))
  );
}

/**
 * The loop state from a PR's labels. When several state labels are present
 * the strongest wins: needs-human, then approved, changes, needs-review.
 */
export function loopState(config: Config, labels: readonly string[]): LoopState {
  const L = config.labels;
  const order: [string, LoopState][] = [
    [L.needsHuman, "needs-human"],
    [L.approved, "approved"],
    [L.changes, "changes"],
    [L.needsReview, "needs-review"],
  ];
  return order.find(([label]) => labels.includes(label))?.[1] ?? "untracked";
}

/** Status rows for the PRs in the loop among `prs`, sorted by repo then number. Others are dropped. */
export function computeStatus(config: Config, prs: readonly PrSnapshot[]): PrStatus[] {
  const rows: PrStatus[] = [];
  for (const pr of prs) {
    if (!inLoop(config, pr)) continue;
    const markers = pr.reviews.flatMap((r) => parseMarker(r.body, config.markerTags) ?? []);
    rows.push({
      repo: pr.repo,
      number: pr.number,
      title: pr.title,
      role: roleOfBranch(config, pr.headRefName),
      state: pr.draft ? "draft" : loopState(config, pr.labels),
      ...cycleCounts(pr.reviews, pr.handbackAt, config.markerTags),
      lastMarker: markers.at(-1) ?? null,
    });
  }
  return rows.sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number);
}

function showMarker(m: Marker | null): string {
  if (m === null) return "none";
  let s = `${m.verdict}@${m.sha.slice(0, 7)}`;
  if (m.notes) s += `,notes=${m.notes}`;
  if (m.next) s += `,next=${m.next}`;
  return s;
}

/**
 * Render rows as an aligned text table, one PR per line. PRs are shown as
 * `#n` for a one-repo project and `name#n` otherwise. No rows renders as
 * `no open agent PRs`.
 */
export function formatStatus(config: Config, rows: readonly PrStatus[]): string {
  if (rows.length === 0) return "no open agent PRs";
  const multi = config.repos.length > 1;
  const cells = rows.map((r) => [
    `${multi ? r.repo.split("/")[1] : ""}#${r.number}`,
    r.role === null ? "-" : (config.roles[r.role]?.title ?? r.role),
    r.state,
    `rounds=${r.rounds} restarts=${r.restarts} last=${showMarker(r.lastMarker)}`,
    r.title,
  ]);
  const widths = [0, 1, 2, 3].map((i) => Math.max(...cells.map((c) => c[i]!.length)));
  return cells.map((c) => c.map((cell, i) => (i < 4 ? cell.padEnd(widths[i]!) : cell)).join("  ")).join("\n");
}
