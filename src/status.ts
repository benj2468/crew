/**
 * `crew status`: every open agent PR with its author role, loop state and
 * round count. Pure: the GitHub reads happen in `github.ts`, which hands this
 * module {@link PrSnapshot}s.
 */
import { authors, branchPrefixFor, type Config } from "./config.js";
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
  role: string;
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
 * The author role a PR belongs to, or null if it is not an agent PR.
 *
 * The branch name is not enough: a fork's PR reports the fork's branch name,
 * so a stranger can name theirs `crew/<role>/…`, and an agent PR gets checked
 * out and built. An agent PR is on a role's branch *of the project's own
 * repo*, opened by a human or one of `agentLogins`.
 */
export function agentRoleOf(config: Config, pr: Pick<PrSnapshot, "fromFork" | "author" | "headRefName">): string | null {
  if (pr.fromFork || !isTrustedLogin(config, pr.author)) return null;
  return roleOfBranch(config, pr.headRefName);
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

/** Status rows for the agent PRs among `prs`, sorted by repo then number. Non-agent PRs are dropped. */
export function computeStatus(config: Config, prs: readonly PrSnapshot[]): PrStatus[] {
  const rows: PrStatus[] = [];
  for (const pr of prs) {
    const role = agentRoleOf(config, pr);
    if (role === null) continue;
    const markers = pr.reviews.flatMap((r) => parseMarker(r.body, config.markerTags) ?? []);
    rows.push({
      repo: pr.repo,
      number: pr.number,
      title: pr.title,
      role,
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
    config.roles[r.role]?.title ?? r.role,
    r.state,
    `rounds=${r.rounds} restarts=${r.restarts} last=${showMarker(r.lastMarker)}`,
    r.title,
  ]);
  const widths = [0, 1, 2, 3].map((i) => Math.max(...cells.map((c) => c[i]!.length)));
  return cells.map((c) => c.map((cell, i) => (i < 4 ? cell.padEnd(widths[i]!) : cell)).join("  ")).join("\n");
}
