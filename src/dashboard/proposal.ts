/**
 * A config change as a pull request against the control repo.
 *
 * Design 01: config and prompts are read only from the default branch, so
 * the dashboard never writes them in place. A save is a {@link Proposal}: a
 * new branch carrying the changed files, and a PR a human merges.
 * {@link submitProposal} is the only code that turns one into GitHub calls,
 * through the narrow {@link PrClient}, and it refuses any proposal that would
 * write the base branch or be mistaken for an agent's PR.
 */
import { branchPrefixFor, type Config } from "../config.js";

/** One file the PR changes, as a path relative to the control repo's root. */
export interface FileChange {
  path: string;
  /** `create` when the file does not exist on the base branch. */
  kind: "create" | "update";
  /** The text the diff is shown against. */
  before: string;
  after: string;
}

/** Everything a PR would contain. */
export interface Proposal {
  /** The control repo, `owner/name`. */
  repo: string;
  /** The default branch the PR targets, e.g. `main`. */
  base: string;
  branch: string;
  title: string;
  body: string;
  commitMessage: string;
  files: FileChange[];
  /** Things the human should know before merging (dev-mode config, check errors). */
  warnings: string[];
  /** ISO-8601. */
  createdAt: string;
}

/**
 * The branch for a config PR: `crew-config/<role>-<YYYYMMDD-HHMMSS>` (UTC).
 * Deliberately outside every role's branch prefix, so the review loop never
 * adopts a human's config change as an agent's work.
 */
export function proposalBranch(role: string, now: Date): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  return `crew-config/${role}-${stamp}`;
}

/**
 * Whether `path` is a plain path inside a repo: non-empty, relative, `/`
 * separated, with no empty, `.` or `..` segment and no backslash or NUL.
 */
export function isRepoRelativePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || /[\\\0]/.test(path)) return false;
  return path.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

/** Inputs for {@link prBody}. */
export interface BodyInput {
  role: string;
  isNew: boolean;
  /** Field-level changes, from `describeRoleChanges`. */
  changes: readonly string[];
  /** Files the role's lane gains and loses (display paths), and how many it owns after. */
  lane?: { gained: readonly string[]; lost: readonly string[]; after: number };
  /** `crew check` messages the change introduces and resolves. */
  introduced: readonly string[];
  resolved: readonly string[];
  files: readonly string[];
  warnings: readonly string[];
}

/**
 * The PR description: a summary, the field changes, the lane impact (at most
 * 20 paths listed per direction, then a count), the `crew check` delta, the
 * files, any warnings, and a line saying a human made the change through the
 * dashboard and that it takes effect only once merged to the default branch.
 */
export function prBody(input: BodyInput): string {
  const MAX = 20;
  const list = (items: readonly string[], fmt: (s: string) => string = (s) => `- ${s}`) => {
    const shown = items.slice(0, MAX).map(fmt);
    if (items.length > MAX) shown.push(`- … and ${items.length - MAX} more`);
    return shown.join("\n");
  };
  const code = (s: string) => `- \`${s.replaceAll("`", "'")}\``;
  const out: string[] = [];
  out.push("## Summary", "");
  out.push(input.isNew ? `Adds the \`${input.role}\` role.` : `Updates the \`${input.role}\` role.`, "");
  if (input.changes.length) out.push("## Changes", "", list(input.changes), "");
  if (input.lane) {
    const { gained, lost, after } = input.lane;
    out.push("## Lane impact", "", `The lane owns ${after} file(s) after this change: +${gained.length}, -${lost.length}.`, "");
    if (gained.length) out.push("Gains:", "", list(gained, code), "");
    if (lost.length) out.push("Loses:", "", list(lost, code), "");
  }
  out.push("## crew check", "");
  if (!input.introduced.length && !input.resolved.length) out.push("No change in `crew check` findings.", "");
  if (input.introduced.length) out.push("Introduces:", "", list(input.introduced), "");
  if (input.resolved.length) out.push("Resolves:", "", list(input.resolved), "");
  out.push("## Files", "", list(input.files, code), "");
  if (input.warnings.length) out.push("## Warnings", "", list(input.warnings), "");
  out.push(
    "---",
    "",
    "Made by a human through the crew dashboard. crew reads config and prompts only from the default branch, " +
      "so this takes effect once a human merges it there. It is not an agent PR and the review loop does not track it.",
  );
  return out.join("\n") + "\n";
}

/** The PR title, Conventional-Commits style: `feat(crew): add the <role> role` or `chore(crew): update the <role> role`. */
export function prTitle(role: string, isNew: boolean): string {
  return isNew ? `feat(crew): add the ${role} role` : `chore(crew): update the ${role} role`;
}

/**
 * Why `p` must not be submitted, or `[]`. Refuses: no files; a branch equal
 * to the base; a branch under any role's branch prefix; a file path that is
 * absolute, has an empty segment or a `..` segment.
 */
export function proposalProblems(config: Config, p: Proposal): string[] {
  const problems: string[] = [];
  if (p.files.length === 0) problems.push("the proposal changes no files");
  if (p.branch === p.base) problems.push(`the branch is the base branch (${p.base}); a proposal never writes the base`);
  const prefix = Object.keys(config.roles)
    .map((r) => branchPrefixFor(config, r))
    .find((pre) => p.branch.startsWith(pre));
  if (prefix !== undefined) problems.push(`the branch ${p.branch} is under the role prefix ${prefix}, so the loop would adopt it as agent work`);
  for (const f of p.files) {
    if (!isRepoRelativePath(f.path)) problems.push(`file path ${JSON.stringify(f.path)} is not a plain path inside the repo`);
  }
  return problems;
}

/** The GitHub operations a proposal needs, and no others. */
export interface PrClient {
  /** The head commit of `branch` in `repo`. */
  headSha(repo: string, branch: string): Promise<string>;
  /** Create `branch` at `sha`. Must fail if the branch exists. */
  createBranch(repo: string, branch: string, sha: string): Promise<void>;
  /** One commit on `branch` setting each file's content; returns its sha. */
  commitFiles(repo: string, branch: string, message: string, files: readonly { path: string; content: string }[]): Promise<string>;
  openPullRequest(repo: string, pr: { title: string; body: string; head: string; base: string }): Promise<{ number: number; url: string }>;
}

/** What {@link submitProposal} returns. */
export interface Submitted {
  number: number;
  url: string;
  commit: string;
}

/**
 * Submit `p` through `client`: read the base's head, branch from it, commit
 * every file on the new branch, open the PR. Never writes the base branch.
 *
 * @throws listing {@link proposalProblems} before making any call, or the
 *   client's error, prefixed with the step that failed.
 */
export async function submitProposal(client: PrClient, config: Config, p: Proposal): Promise<Submitted> {
  const problems = proposalProblems(config, p);
  if (problems.length) throw new Error(`refusing to submit: ${problems.join("; ")}`);
  const step = async <T>(what: string, f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      throw new Error(`${what}: ${(e as Error).message}`);
    }
  };
  const sha = await step(`reading ${p.base}`, () => client.headSha(p.repo, p.base));
  await step(`creating branch ${p.branch}`, () => client.createBranch(p.repo, p.branch, sha));
  const files = p.files.map((f) => ({ path: f.path, content: f.after }));
  const commit = await step(`committing to ${p.branch}`, () => client.commitFiles(p.repo, p.branch, p.commitMessage, files));
  const pr = await step("opening the pull request", () =>
    client.openPullRequest(p.repo, { title: p.title, body: p.body, head: p.branch, base: p.base }),
  );
  return { ...pr, commit };
}

/** One recorded {@link PrClient} call. */
export type RecordedCall =
  | { op: "headSha"; repo: string; branch: string }
  | { op: "createBranch"; repo: string; branch: string; sha: string }
  | { op: "commitFiles"; repo: string; branch: string; message: string; paths: string[] }
  | { op: "openPullRequest"; repo: string; title: string; head: string; base: string };

/**
 * A {@link PrClient} that talks to nothing: it records each call and answers
 * with placeholders. The dashboard's only client in this version, so a
 * "propose" shows exactly what would be sent and sends nothing.
 */
export class RecordingPrClient implements PrClient {
  /** Every call, in order. */
  readonly calls: RecordedCall[] = [];

  async headSha(repo: string, branch: string): Promise<string> {
    this.calls.push({ op: "headSha", repo, branch });
    return "0".repeat(40);
  }
  async createBranch(repo: string, branch: string, sha: string): Promise<void> {
    this.calls.push({ op: "createBranch", repo, branch, sha });
  }
  async commitFiles(repo: string, branch: string, message: string, files: readonly { path: string; content: string }[]): Promise<string> {
    this.calls.push({ op: "commitFiles", repo, branch, message, paths: files.map((f) => f.path) });
    return "1".repeat(40);
  }
  async openPullRequest(repo: string, pr: { title: string; body: string; head: string; base: string }): Promise<{ number: number; url: string }> {
    this.calls.push({ op: "openPullRequest", repo, title: pr.title, head: pr.head, base: pr.base });
    return { number: 0, url: `(not sent) https://github.com/${repo}/compare/${pr.base}...${pr.head}` };
  }
}
