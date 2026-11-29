/**
 * Words for people. The loop's own vocabulary (cron strings, label states,
 * model ids, orchestrator reasons) is precise but not how a manager thinks
 * about the team; these turn it into the phrases the dashboard leads with.
 * The raw values stay one click away on every page.
 */
import type { LoopState } from "../status.js";

/** A cron expression in words: `every hour at :20`, `daily at 23:30`; else `cron <expr>`. */
export function describeCron(expr: string): string {
  throw new Error("not implemented");
}

/**
 * The first time strictly after `from` that `expr` (5-field cron: numbers,
 * `*`, `*\/n`, `a-b`, lists) matches, in the host's local time; null if the
 * expression cannot be read or never matches within 400 days.
 */
export function nextRun(expr: string, from: Date): Date | null {
  throw new Error("not implemented");
}

/** The usual gap between two runs of `expr`, in minutes, or null. */
export function cronInterval(expr: string): number | null {
  throw new Error("not implemented");
}

/** `just now`, `40 min ago`, `3 h ago`, `yesterday`, `4 days ago`, `in 12 min`, `in 3 h`. */
export function relTime(when: string | Date, now: Date): string {
  throw new Error("not implemented");
}

/** A duration as `12 min`, `3 h` or `2 days`. */
export function duration(ms: number): string {
  throw new Error("not implemented");
}

/** `sonnet` → `Sonnet`, `claude-opus-5-5` → `Opus 5.5`; unknown ids unchanged. */
export function modelName(id: string): string {
  throw new Error("not implemented");
}

/** A PR's loop state, said from the manager's side. */
export function stateWords(state: LoopState): string {
  throw new Error("not implemented");
}

/** What a task's first line asks for: `Mode: respond 133` → `answering review on #133`. */
export function taskPhrase(task: string): string {
  throw new Error("not implemented");
}

/**
 * An orchestrator reason (`…; …` clauses) as short phrases, one per clause.
 * Unknown clauses pass through unchanged, so nothing is ever hidden.
 */
export function reasonPhrases(text: string): string[] {
  throw new Error("not implemented");
}
