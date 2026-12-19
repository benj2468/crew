/**
 * Five-field cron, the form of `crew.yaml`'s `schedule:`. Read by `crew
 * service`, which runs the schedule, and by the dashboard, which shows it.
 */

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
 * expression cannot be read or never matches within 400 days. Minute
 * granularity: the seconds of `from` are ignored.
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

/** Whether `expr` is a cron expression {@link nextRun} can read and that ever matches. */
export function isCron(expr: string): boolean {
  return nextRun(expr, new Date(2026, 0, 1)) !== null;
}
