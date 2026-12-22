/**
 * A run, told as what happened rather than as a list of sessions.
 *
 * `work <role>` is one agent's turn; the review pass that follows it is a run
 * of its own. Until 2026-12-22 a turn also held a review pass before and after
 * the agent's session, so most of its sessions were other agents', and those
 * runs are still shown. A pass drives PRs breadth first, so in time order
 * several PRs' reviews interleave and read as one agent running over and over.
 * Here each PR's steps are put back together, so the hand-offs show.
 *
 * PRs are known by number alone, as in the rest of the run-log views.
 */
import type { LoopEvent, Run, Session } from "./runs.js";

/** Where a PR stood when the run was done with it. */
export type ThreadEnd =
  /** Sent to a human: flagged on approval, or escalated. */
  | { kind: "human"; reason: string }
  /** The reviewer's reject closed it. */
  | { kind: "closed" }
  /** The owner's turn ended with it opened or pushed: the review pass has it next. */
  | { kind: "to-review" }
  /** The last state label the loop set. */
  | { kind: "label"; label: string };

/** One PR's passage through one phase of a run. */
export interface Thread {
  pr: number;
  /** Its sessions, oldest first. Empty when the loop only escalated it. */
  steps: Session[];
  /** Absent when the log does not say, or a session on it has not finished. */
  end?: ThreadEnd;
}

/** How the run's own turn went, when it is some agent's turn. */
export type OwnTurn =
  /** Its session ran. `thread` follows the PR it opened or pushed to, starting with that session. */
  | { kind: "ran"; session: Session; thread?: Thread }
  | { kind: "wip-limit" }
  | { kind: "lock-skip" }
  /** The run ended (or has got no further) before its turn came. */
  | { kind: "not-reached" };

/** One run's story. */
export interface RunStory {
  /** The role whose turn it was, from `work-<role>`; null for a review pass or a sweep. */
  owner: string | null;
  /** PRs moved before the owner's session; for other commands, all of them. */
  before: Thread[];
  /** Null when the run is nobody's turn. */
  own: OwnTurn | null;
  /** Other PRs moved after it. */
  after: Thread[];
  /** Sessions about no PR (a sweep). */
  other: Session[];
  /** The run died on an error. */
  fatal: boolean;
}

/** What a session was asked to do, from its task's `Mode:` line. */
export function sessionMode(s: Session): string | null {
  return /^Mode: ([a-z-]+)/.exec(s.task)?.[1] ?? null;
}

/** The PR a session was about: the one its task names, else the one its result does. */
function sessionPr(s: Session): number | undefined {
  const m = /^Mode: (?:review|respond|notes|peer-review) (?:\S*#)?(\d+)\b/.exec(s.task);
  return m ? Number(m[1]) : s.result.pr;
}

function threadEnd(steps: readonly Session[], events: readonly LoopEvent[]): ThreadEnd | undefined {
  if (steps.some((s) => s.endedAt === undefined)) return undefined;
  const sent = events.findLast((e) => e.kind === "flagged" || e.kind === "escalated");
  if (sent) return { kind: "human", reason: sent.text };
  if (steps.at(-1)?.result.verdict === "reject") return { kind: "closed" };
  const label = events.findLast((e) => e.kind === "label")?.label;
  return label === undefined ? undefined : { kind: "label", label };
}

/** Group sessions by PR, in the order the run first touched each; add PRs it only sent to a human. */
function threads(sessions: readonly Session[], events: readonly LoopEvent[]): Thread[] {
  const steps = new Map<number, Session[]>();
  for (const s of sessions) {
    const pr = sessionPr(s);
    if (pr !== undefined) steps.set(pr, [...(steps.get(pr) ?? []), s]);
  }
  for (const e of events) {
    if ((e.kind === "flagged" || e.kind === "escalated") && e.pr !== undefined && !steps.has(e.pr)) steps.set(e.pr, []);
  }
  return [...steps].map(([pr, own]) => {
    const end = threadEnd(own, events.filter((e) => e.pr === pr));
    return { pr, steps: own, ...(end && { end }) };
  });
}

/** Tell `run` as a story. */
export function runStory(run: Run): RunStory {
  const owner = /^work-(.+)$/.exec(run.command)?.[1] ?? null;
  const fatal = run.events.some((e) => e.kind === "fatal");
  const at = owner === null ? -1 : run.sessions.findIndex((s) => sessionMode(s) === "work");
  const session = run.sessions[at];
  const skip = run.events.find((e) => e.kind === "wip-limit" || e.kind === "lock-skip");
  const cutAt = session?.startedAt ?? skip?.at;
  const cut = cutAt === undefined ? Infinity : Date.parse(cutAt);

  const first = session ? run.sessions.slice(0, at) : run.sessions;
  const rest = session ? run.sessions.slice(at + 1) : [];
  const before = threads(first, run.events.filter((e) => Date.parse(e.at) < cut));
  let after = threads(rest, run.events.filter((e) => Date.parse(e.at) >= cut));

  let own: OwnTurn | null = null;
  if (session) {
    own = { kind: "ran", session };
    const pr = session.result.pr;
    if (pr !== undefined) {
      const found = after.find((t) => t.pr === pr);
      after = after.filter((t) => t !== found);
      const r = session.result.kind;
      const next: Thread = found ?? { pr, steps: [], ...((r === "opened" || r === "updated") && { end: { kind: "to-review" } }) };
      own.thread = { ...next, steps: [session, ...next.steps] };
    }
  } else if (owner !== null) {
    own = { kind: skip?.kind === "wip-limit" || skip?.kind === "lock-skip" ? skip.kind : "not-reached" };
  }
  const other = run.sessions.filter((s) => s !== session && sessionPr(s) === undefined);
  return { owner, before, own, after, other, fatal };
}

/**
 * What the session at `i` of a thread did to its PR, in a few words.
 * An approval followed by a peer review was provisional: the reviewer asked
 * for that input and reviews again with it.
 */
export function stepWords(steps: readonly Session[], i: number): string {
  const s = steps[i]!;
  const mode = sessionMode(s);
  const r = s.result;
  if (s.endedAt === undefined) return "has not finished";
  if (r.kind === "blocked") return "got blocked";
  if (r.kind === "none") return "ended without a result";
  if (mode === "peer-review") return "gave a peer review";
  if (r.kind === "reviewed") {
    if (r.verdict === "reject") return "rejected it";
    const next = steps[i + 1];
    const asked = next !== undefined && sessionMode(next) === "peer-review" ? ", and asked for a peer review" : "";
    return (r.verdict === "approve" ? "approved" : r.verdict === "changes" ? "asked for changes" : "reviewed it") + asked;
  }
  if (r.kind === "opened") return "opened it";
  if (r.kind === "updated") return "pushed changes";
  return mode === "respond" || mode === "notes" ? "replied without pushing" : "found nothing to do";
}
