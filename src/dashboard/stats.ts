/**
 * Per-role signals from runs and PRs: what each role did, what it cost, and
 * where it is struggling. This is the evidence the role page puts beside the
 * prompt, so the manager edits the prompt against what actually happened.
 */
import type { Config } from "../config.js";
import type { PrStatus } from "../status.js";
import type { ResultKind, Run, Session } from "./runs.js";

/** A session, with the run it belongs to. */
export interface SessionRef {
  runId: string;
  session: Session;
}

/** A PR-level event attributed to the PR's author role. */
export interface PrSignal {
  runId: string;
  at: string;
  pr: number;
  /** `changes` (a reviewer verdict), `escalated` or `flagged` (sent to a human). */
  kind: "changes" | "escalated" | "flagged";
  /** The escalation or flag reason; empty for a verdict. */
  reason: string;
}

/** Everything the dashboard knows about one role's recent behaviour. */
export interface RoleStats {
  role: string;
  sessions: number;
  results: Record<ResultKind, number>;
  costUsd: number;
  /** Cost by local day (`YYYY-MM-DD`). */
  costByDay: Record<string, number>;
  /** Sessions that reported `blocked`. */
  blocked: SessionRef[];
  /** Sessions with a non-zero exit, or no `RESULT:` line (a crash, timeout or exhausted budget). */
  failed: SessionRef[];
  /** `changes` verdicts, escalations and flags on the role's PRs. */
  prSignals: PrSignal[];
  /** The role's sessions, newest first. */
  recent: SessionRef[];
}

/**
 * The role key an orchestrator agent name refers to: a role whose `title`
 * is the name, else a role whose key is the name, else null.
 */
export function agentToRole(config: Config, agent: string): string | null {
  throw new Error("not implemented");
}

/**
 * Which author role each PR number belongs to. Sources, later ones winning:
 * an author session that opened or updated it, an `adopted` event naming an
 * agent, and the open PR status rows (attributed by branch prefix, the
 * authoritative answer for open PRs).
 */
export function prOwners(config: Config, runs: readonly Run[], statuses: readonly PrStatus[]): Map<number, string> {
  throw new Error("not implemented");
}

/**
 * Stats for every role in `config` (reviewers included: their own sessions,
 * results and cost). Runs that started before `since` (ISO) are ignored.
 * PR signals go to the PR's author role, per {@link prOwners}: a reviewer's
 * `reviewed #n changes` session, and the run's `escalated`/`flagged` events.
 */
export function roleStats(
  config: Config,
  runs: readonly Run[],
  opts: { since?: string; statuses?: readonly PrStatus[] } = {},
): Map<string, RoleStats> {
  throw new Error("not implemented");
}
