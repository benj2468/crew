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
  /** For `reviewed`; absent for a peer review, which gives the reviewer input but no verdict. */
  verdict?: "approve" | "changes" | "reject";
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
 * `reviewed #n approve|changes|reject` (a peer review: just `reviewed #n`),
 * `blocked <reason>`. Anything else, including `<no RESULT line>` and
 * undefined, is `none`.
 */
export function parseResult(line: string | undefined): SessionResult {
  const m = /RESULT:\s*(.*)$/.exec(line ?? "");
  if (!m) return { kind: "none" };
  const r = m[1]!.trim();
  let x: RegExpExecArray | null;
  if (r === "noop") return { kind: "noop" };
  if ((x = /^(opened|updated) #(\d+)\b/.exec(r))) return { kind: x[1] as "opened" | "updated", pr: Number(x[2]) };
  if ((x = /^reviewed #(\d+) (approve|changes|reject)\b/.exec(r))) {
    return { kind: "reviewed", pr: Number(x[1]), verdict: x[2] as "approve" | "changes" | "reject" };
  }
  if ((x = /^reviewed #(\d+)$/.exec(r))) return { kind: "reviewed", pr: Number(x[1]) };
  if ((x = /^blocked\b\s*(.*)$/.exec(r))) return { kind: "blocked", reason: x[1]! };
  return { kind: "none" };
}

const LINE = /^(\d{4}-\d{2}-\d{2}T\S+) \[[^\]]*\] (.*)$/;
const START = /^→ (\S+) \(([^)]*)\): (.*)$/;
const END = /^← (\S+) exit=(\d+) (?:api-equiv|cost)=\$(\S+)\s*(.*)$/;

function classify(at: string, msg: string): LoopEvent {
  let m: RegExpExecArray | null;
  if ((m = /^#(\d+) → (\S+)$/.exec(msg))) return { at, kind: "label", pr: Number(m[1]), label: m[2]!, text: msg };
  if ((m = /^#(\d+) escalated: (.*)$/.exec(msg))) return { at, kind: "escalated", pr: Number(m[1]), text: m[2]! };
  if ((m = /^#(\d+) flagged for (?:a human|\S+): (.*)$/.exec(msg))) return { at, kind: "flagged", pr: Number(m[1]), text: m[2]! };
  if ((m = /^#(\d+): (?:the )?\S+ restarted the review cycle/.exec(msg))) return { at, kind: "restart", pr: Number(m[1]), text: msg };
  if ((m = /^adopting #(\d+)(?: \(([^)]+)\))?/.exec(msg))) {
    const e: LoopEvent = { at, kind: "adopted", pr: Number(m[1]), text: msg };
    if (m[2]) e.agent = m[2];
    return e;
  }
  if ((m = /^(\S+) is at the WIP limit/.exec(msg))) return { at, kind: "wip-limit", agent: m[1]!, text: msg };
  if (/^another run still holds the lock/.test(msg)) return { at, kind: "lock-skip", text: msg };
  if (/^FATAL:/.test(msg)) return { at, kind: "fatal", text: msg };
  if (/^WARN:|^warn:/.test(msg)) return { at, kind: "warn", text: msg };
  return { at, kind: "other", text: msg };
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
  const out: ParsedLoopLog = { sessions: [], events: [] };
  for (const raw of text.split("\n")) {
    const l = LINE.exec(raw);
    if (!l) continue;
    const [, at, msg] = l as unknown as [string, string, string];
    out.startedAt ??= at;
    let m: RegExpExecArray | null;
    if ((m = START.exec(msg))) {
      out.sessions.push({ agent: m[1]!, model: m[2]!, task: m[3]!, startedAt: at, result: { kind: "none" } });
    } else if ((m = END.exec(msg))) {
      const agent = m[1]!;
      const s = out.sessions.findLast((x) => x.agent === agent && x.endedAt === undefined);
      if (!s) continue;
      s.endedAt = at;
      s.exit = Number(m[2]);
      const cost = Number(m[3]);
      if (m[3] !== "?" && Number.isFinite(cost)) s.costUsd = cost;
      s.result = parseResult(m[4]);
    } else {
      out.events.push(classify(at, msg));
    }
  }
  return out;
}

/**
 * Give each session the id of its files. `stems` are the run directory's
 * `<HHMMSS>-<agent>` file stems; the k-th session of an agent gets that
 * agent's k-th stem in time order.
 */
export function matchSessionIds(sessions: Session[], stems: readonly string[]): Session[] {
  const byAgent = new Map<string, string[]>();
  for (const stem of [...stems].sort()) {
    const agent = stem.slice(7);
    byAgent.set(agent, [...(byAgent.get(agent) ?? []), stem]);
  }
  return sessions.map((s) => {
    const id = byAgent.get(s.agent)?.shift();
    return id === undefined ? s : { ...s, id };
  });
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
    const days = (await entries(this.#dir)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
    const ids: string[] = [];
    for (const day of days) {
      for (const run of await entries(join(this.#dir, day))) {
        const id = `${day}/${run}`;
        if (RUN_ID.test(id)) ids.push(id);
      }
    }
    ids.sort().reverse();
    const runs = await Promise.all(ids.map((id) => this.#load(id)));
    return runs.filter((r): r is Run => r !== null);
  }

  async getRun(id: string): Promise<RunDetail | null> {
    const run = await this.#load(id);
    if (!run) return null;
    const dir = join(this.#dir, id);
    const tasks: Record<string, string> = {};
    const stderr: Record<string, string> = {};
    for (const f of await entries(dir)) {
      const m = /^(\d{6}-[a-z0-9][a-z0-9-]*)\.(task|stderr)$/.exec(f);
      if (!m) continue;
      const text = await readText(join(dir, f), 1 << 20);
      if (text !== null) (m[2] === "task" ? tasks : stderr)[m[1]!] = text;
    }
    return { ...run, tasks, stderr };
  }

  async readTranscript(runId: string, sessionId: string): Promise<string | null> {
    if (!RUN_ID.test(runId) || !SESSION_ID.test(sessionId)) return null;
    return readText(join(this.#dir, runId, `${sessionId}.jsonl`), MAX_TRANSCRIPT_BYTES);
  }

  async #load(id: string): Promise<Run | null> {
    if (!RUN_ID.test(id)) return null;
    const dir = join(this.#dir, id);
    const files = await entries(dir, true);
    if (files === null) return null;
    const text = (await readText(join(dir, "loop.log"), 4 << 20)) ?? "";
    const parsed = parseLoopLog(text);
    const stems = files.filter((f) => f.endsWith(".task")).map((f) => f.slice(0, -".task".length)).filter((s) => SESSION_ID.test(s));
    const sessions = matchSessionIds(parsed.sessions, stems);
    const [day, rest] = id.split("/") as [string, string];
    const startedAt = parsed.startedAt ?? `${day}T${rest.slice(0, 2)}:${rest.slice(2, 4)}:${rest.slice(4, 6)}`;
    return {
      id,
      command: rest.slice(7),
      startedAt,
      sessions,
      events: parsed.events,
      costUsd: sessions.reduce((a, s) => a + (s.costUsd ?? 0), 0),
      log: text.split("\n").filter((l) => l !== ""),
    };
  }
}

/** Directory entries, or `[]` (or null with `nullIfMissing`) when the directory is absent. */
async function entries(dir: string, nullIfMissing: true): Promise<string[] | null>;
async function entries(dir: string): Promise<string[]>;
async function entries(dir: string, nullIfMissing = false): Promise<string[] | null> {
  try {
    return await readdir(dir);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return nullIfMissing ? null : [];
    throw e;
  }
}

/** A file's text, or null if it is absent or larger than `max` bytes. */
async function readText(path: string, max: number): Promise<string | null> {
  try {
    const s = await stat(path);
    if (!s.isFile() || s.size > max) return null;
    return await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}
