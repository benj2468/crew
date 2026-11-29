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
import type { Config } from "../config.js";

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
  throw new Error("not implemented");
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
  throw new Error("not implemented");
}

/** The PR title, Conventional-Commits style: `feat(crew): add the <role> role` or `chore(crew): update the <role> role`. */
export function prTitle(role: string, isNew: boolean): string {
  throw new Error("not implemented");
}

/**
 * Why `p` must not be submitted, or `[]`. Refuses: no files; a branch equal
 * to the base; a branch under any role's branch prefix; a file path that is
 * absolute, has an empty segment or a `..` segment.
 */
export function proposalProblems(config: Config, p: Proposal): string[] {
  throw new Error("not implemented");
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
  throw new Error("not implemented");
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
    throw new Error("not implemented");
  }
  async createBranch(repo: string, branch: string, sha: string): Promise<void> {
    throw new Error("not implemented");
  }
  async commitFiles(repo: string, branch: string, message: string, files: readonly { path: string; content: string }[]): Promise<string> {
    throw new Error("not implemented");
  }
  async openPullRequest(repo: string, pr: { title: string; body: string; head: string; base: string }): Promise<{ number: number; url: string }> {
    throw new Error("not implemented");
  }
}
