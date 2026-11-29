/**
 * Agent runs, as the dashboard sees them, and the adapter for wayfinder's
 * `run-loop.sh` log layout.
 *
 * Views only ever see {@link RunSource}. wayfinder's bash loop writes one
 * layout today; crew will write its own later and get its own adapter, so no
 * view may assume a path.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

/** What a session said it did. `none` means it printed no `RESULT:` line. */
export type ResultKind = "noop" | "opened" | "updated" | "reviewed" | "blocked" | "none";

/** Every {@link ResultKind}, in display order. */
export const RESULT_KINDS: readonly ResultKind[] = ["opened", "updated", "reviewed", "noop", "blocked", "none"];

/** A session's parsed result line. */
export interface SessionResult {
  kind: ResultKind;
  /** The PR it opened, updated or reviewed. */
  pr?: number;
  /** For `reviewed`. */
  verdict?: "approve" | "changes";
  /** For `blocked`: the text after the keyword. */
  reason?: string;
}

/** One agent invocation inside a run. */
export interface Session {
  /** The adapter's id for the session's files (wayfinder: `<HHMMSS>-<agent>`), when found. */
  id?: string;
  /** The agent's name as the orchestrator logs it: a role title such as `security-engineer`. */
  agent: string;
  model: string;
  /** The task's first line, e.g. `Mode: review 156 round=1/3 restarts=0/1`. */
  task: string;
  /** ISO-8601, from the log line that started the session. */
  startedAt: string;
  /** Set once the session's end line is seen. */
  endedAt?: string;
  exit?: number;
  /** API-equivalent cost estimate (`total_cost_usd`); not a charge on a subscription. */
  costUsd?: number;
  result: SessionResult;
}

/** What kind of orchestrator decision a log line records. */
export type LoopEventKind =
  | "label"
  | "escalated"
  | "flagged"
  | "adopted"
  | "wip-limit"
  | "lock-skip"
  | "restart"
  | "fatal"
  | "warn"
  | "other";

/** One orchestrator decision that is not a session start or end. */
export interface LoopEvent {
  at: string;
  kind: LoopEventKind;
  /** The PR the decision is about, when it names one. */
  pr?: number;
  /** The agent it is about (adoption, WIP limit), when it names one. */
  agent?: string;
  /** For `label`: the label set. */
  label?: string;
  /** The rest of the line, for display. */
  text: string;
}

/** One orchestrator invocation: a `work <role>`, `review`, `sweep`, … */
export interface Run {
  /** Adapter-specific, stable, URL-safe id (wayfinder: `2026-11-28/180839-work-ml`). */
  id: string;
  /** The orchestrator command, e.g. `work-ml`, `sweep`. */
  command: string;
  /** ISO-8601. */
  startedAt: string;
  sessions: Session[];
  events: LoopEvent[];
  /** Sum of the sessions' costs. */
  costUsd: number;
  /** The run's log, line by line, for display. */
  log: string[];
}

/** A run with its sessions' task texts and stderr, keyed by session id. */
export interface RunDetail extends Run {
  tasks: Record<string, string>;
  stderr: Record<string, string>;
}

/** Where runs come from. */
export interface RunSource {
  /** Every run, newest first. */
  listRuns(): Promise<Run[]>;
  /** One run, or null if the id is malformed or unknown. */
  getRun(id: string): Promise<RunDetail | null>;
  /** A session's raw stream-json transcript, or null. */
  readTranscript(runId: string, sessionId: string): Promise<string | null>;
}

/**
 * Parse the text after `←  <agent> exit=N api-equiv=$X ` (or a bare
 * `RESULT: …` line): `noop`, `opened #n`, `updated #n`,
 * `reviewed #n approve|changes`, `blocked <reason>`. Anything else, including
 * `<no RESULT line>` and undefined, is `none`.
 */
export function parseResult(line: string | undefined): SessionResult {
  throw new Error("not implemented");
}

/** What one `loop.log` says. */
export interface ParsedLoopLog {
  /** The first line's timestamp, if any line parsed. */
  startedAt?: string;
  sessions: Session[];
  events: LoopEvent[];
}

/**
 * Parse `run-loop.sh`'s `loop.log`: lines of `<ISO> [<cmd>] <message>`.
 *
 * `→ <agent> (<model>): <task>` starts a session and
 * `← <agent> exit=<n> api-equiv=$<x> <RESULT…>` ends the latest open session
 * of that agent (older logs spell `api-equiv` as `cost`, and the cost may be
 * `?`). Other lines become {@link LoopEvent}s; lines that do not parse are
 * skipped.
 */
export function parseLoopLog(text: string): ParsedLoopLog {
  throw new Error("not implemented");
}

/**
 * Give each session the id of its files. `stems` are the run directory's
 * `<HHMMSS>-<agent>` file stems; the k-th session of an agent gets that
 * agent's k-th stem in time order.
 */
export function matchSessionIds(sessions: Session[], stems: readonly string[]): Session[] {
  throw new Error("not implemented");
}

/** A run id in wayfinder's layout: `<YYYY-MM-DD>/<HHMMSS>-<cmd>`. */
export const RUN_ID = /^\d{4}-\d{2}-\d{2}\/\d{6}-[a-z0-9][a-z0-9-]*$/;
/** A session id in wayfinder's layout: `<HHMMSS>-<agent>`. */
export const SESSION_ID = /^\d{6}-[a-z0-9][a-z0-9-]*$/;

/** Largest transcript the dashboard will read, in bytes. */
export const MAX_TRANSCRIPT_BYTES = 32 << 20;

/**
 * `run-loop.sh`'s layout: `<dir>/<date>/<HHMMSS>-<cmd>/` holding `loop.log`
 * and, per session, `<HHMMSS>-<agent>.task`, `.jsonl` and `.stderr`. Ids are
 * checked against {@link RUN_ID} and {@link SESSION_ID} before any path is
 * built from them.
 */
export class WayfinderRunSource implements RunSource {
  readonly #dir: string;

  /** @param dir the `runs` directory, e.g. `~/.local/state/wayfinder-agents/runs`. */
  constructor(dir: string) {
    this.#dir = dir;
  }

  async listRuns(): Promise<Run[]> {
    void readdir;
    void readFile;
    void stat;
    void join;
    void this.#dir;
    throw new Error("not implemented");
  }

  async getRun(id: string): Promise<RunDetail | null> {
    throw new Error("not implemented");
  }

  async readTranscript(runId: string, sessionId: string): Promise<string | null> {
    throw new Error("not implemented");
  }
}
