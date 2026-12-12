/**
 * Words for people. The loop's own vocabulary (cron strings, label states,
 * model ids, orchestrator reasons) is precise but not how a manager thinks
 * about the team; these turn it into the phrases the dashboard leads with.
 * The raw values stay one click away on every page.
 */
import type { LoopState } from "../status.js";

const pad2 = (n: number) => String(n).padStart(2, "0");

/** A cron expression in words: `every hour at :20`, `daily at 23:30`; else `cron <expr>`. */
export function describeCron(expr: string): string {
  const f = expr.trim().split(/\s+/);
  if (f.length === 5) {
    const [mi, h, dom, mon, dow] = f as [string, string, string, string, string];
    const num = (s: string) => /^\d+$/.test(s);
    const restAny = dom === "*" && mon === "*";
    let m: RegExpExecArray | null;
    if (restAny && dow === "*" && h === "*" && (m = /^\*\/(\d+)$/.exec(mi))) return `every ${m[1]} minutes`;
    if (restAny && dow === "*" && h === "*" && num(mi)) return Number(mi) === 0 ? "every hour on the hour" : `every hour at :${pad2(Number(mi))}`;
    if (restAny && num(h) && num(mi)) {
      const time = `${pad2(Number(h))}:${pad2(Number(mi))}`;
      if (dow === "*") return `daily at ${time}`;
      if (dow === "1-5") return `weekdays at ${time}`;
    }
  }
  return `cron ${expr}`;
}

/** The set of values a cron field allows, or null if it cannot be read. */
function field(spec: string, lo: number, hi: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of spec.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[4] ? Number(m[4]) : 1;
    const from = m[1] === "*" ? lo : Number(m[2]);
    const to = m[1] === "*" ? hi : m[3] !== undefined ? Number(m[3]) : m[4] ? hi : from;
    if (step < 1 || from < lo || to > hi || from > to) return null;
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return out;
}

/**
 * The first time strictly after `from` that `expr` (5-field cron: numbers,
 * `*`, `*\/n`, `a-b`, lists) matches, in the host's local time; null if the
 * expression cannot be read or never matches within 400 days.
 */
export function nextRun(expr: string, from: Date): Date | null {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const minute = field(f[0]!, 0, 59);
  const hour = field(f[1]!, 0, 23);
  const dom = field(f[2]!, 1, 31);
  const mon = field(f[3]!, 1, 12);
  const dowRaw = field(f[4]!, 0, 7);
  if (!minute || !hour || !dom || !mon || !dowRaw) return null;
  const dow = new Set([...dowRaw].map((d) => d % 7));
  const domAny = f[2] === "*";
  const dowAny = f[4] === "*";
  const t = new Date(from.getFullYear(), from.getMonth(), from.getDate(), from.getHours(), from.getMinutes() + 1);
  const end = from.getTime() + 400 * 86_400_000;
  while (t.getTime() <= end) {
    const dayOk =
      domAny && dowAny ? true : domAny ? dow.has(t.getDay()) : dowAny ? dom.has(t.getDate()) : dom.has(t.getDate()) || dow.has(t.getDay());
    if (!mon.has(t.getMonth() + 1) || !dayOk) {
      t.setDate(t.getDate() + 1);
      t.setHours(0, 0, 0, 0);
      continue;
    }
    if (!hour.has(t.getHours())) {
      t.setHours(t.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (minute.has(t.getMinutes())) return new Date(t);
    t.setMinutes(t.getMinutes() + 1);
  }
  return null;
}

/** The usual gap between two runs of `expr`, in minutes, or null. */
export function cronInterval(expr: string): number | null {
  // Measured from a fixed reference, so the answer does not depend on today's date.
  const a = nextRun(expr, new Date(2026, 0, 5, 0, 0));
  const b = a && nextRun(expr, a);
  return a && b ? Math.round((b.getTime() - a.getTime()) / 60_000) : null;
}

/** A duration as `12 min`, `3 h` or `2 days`. */
export function duration(ms: number): string {
  const min = Math.round(Math.abs(ms) / 60_000);
  if (min < 60) return `${Math.max(1, min)} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} days`;
}

/** `just now`, `40 min ago`, `3 h ago`, `yesterday`, `4 days ago`, `in 12 min`, `in 3 h`. */
export function relTime(when: string | Date, now: Date): string {
  const t = typeof when === "string" ? Date.parse(when) : when.getTime();
  const ms = now.getTime() - t;
  if (Math.abs(ms) < 60_000) return "just now";
  if (ms < 0) return `in ${duration(-ms)}`;
  const h = ms / 3_600_000;
  if (h >= 24 && h < 48) return "yesterday";
  return `${duration(ms)} ago`;
}

/** `sonnet` → `Sonnet`, `claude-opus-5-5` → `Opus 5.5`; unknown ids unchanged. */
export function modelName(id: string): string {
  const m = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-(\d+)(?:-(\d+))?)?$/i.exec(id);
  if (!m) return id;
  const family = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1).toLowerCase();
  const version = m[2] ? (m[3] ? `${m[2]}.${m[3]}` : m[2]) : "";
  return version ? `${family} ${version}` : family;
}

/** A PR's loop state, said from the manager's side. */
export function stateWords(state: LoopState): string {
  switch (state) {
    case "needs-human":
      return "Waiting for you";
    case "approved":
      return "Approved, ready to merge";
    case "changes":
      return "Changes requested";
    case "needs-review":
      return "Waiting for review";
    case "untracked":
      return "Not in the review loop yet";
  }
}

/** What a task's first line asks for: `Mode: respond 133` → `answering review on #133`. */
export function taskPhrase(task: string): string {
  let m: RegExpExecArray | null;
  if (/^Mode: work\b/.test(task)) return "picking its next task";
  if ((m = /^Mode: respond (\d+)/.exec(task))) return `answering review on #${m[1]}`;
  if ((m = /^Mode: notes (\d+)/.exec(task))) return `fixing review notes on #${m[1]}`;
  if ((m = /^Mode: review (\d+)(?: round=(\d+)\/(\d+))?/.exec(task))) {
    return m[2] ? `reviewing #${m[1]} (round ${m[2]} of ${m[3]})` : `reviewing #${m[1]}`;
  }
  if (/^Mode: sweep\b/.test(task)) return "sweeping for anything the loop missed";
  return task;
}

/**
 * An orchestrator reason (`…; …` clauses) as short phrases, one per clause.
 * Unknown clauses pass through unchanged, so nothing is ever hidden.
 */
export function reasonPhrases(text: string): string[] {
  return text
    .split(/;\s+/)
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => {
      let m: RegExpExecArray | null;
      if (/^the \S+ judged it outside the \S+ lane$/.test(c)) return "the reviewer judged it outside its lane";
      if ((m = /^it changes files outside the \S+ lane \(([^)]*)\)/.exec(c))) {
        const n = m[1]!.split(",").filter((x) => x.trim()).length;
        return `it changes ${n} file${n === 1 ? "" : "s"} outside its lane`;
      }
      if (/^it touches keys, credentials or the wire/.test(c)) return "it touches keys, credentials or the wire format";
      if ((m = /^it has had (\d+) review rounds/.exec(c))) return `it hit the cap of ${m[1]} review rounds`;
      if (/^the principal handed it to \S+ after/.test(c)) return "the reviewer handed it to you to decide";
      if (/^the principal asked to restart again/.test(c)) return "the reviewer wanted another restart, but none are left";
      if ((m = /^the author is blocked \((.*)\)$/.exec(c))) return `the author is blocked: ${m[1]}`;
      if (/^the principal's run posted no verdict marker/.test(c)) return "the review run left no verdict";
      return c;
    });
}
