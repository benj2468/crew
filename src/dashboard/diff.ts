/**
 * Line diffs for the would-be PR.
 *
 * Prompts and configs are a few hundred lines, so a plain LCS table is fast
 * enough and needs no dependency. Past {@link MAX_CELLS} the diff degrades to
 * "remove everything, add everything", which is still correct, only coarse.
 */

/** Above this many LCS cells (`before lines × after lines`) the diff is not minimised. */
export const MAX_CELLS = 4_000_000;

/** One line of a diff. */
export interface DiffLine {
  op: " " | "-" | "+";
  text: string;
}

function lines(s: string): string[] {
  if (s === "") return [];
  const out = s.split("\n");
  if (out.at(-1) === "") out.pop();
  return out;
}

/** The edit script from `before` to `after`, line by line. Equal inputs give all `" "` lines. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = lines(before);
  const b = lines(after);
  // Trim the common prefix and suffix first: most edits touch a few lines.
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);

  const middle: DiffLine[] = [];
  const n = am.length;
  const m = bm.length;
  if (n * m > MAX_CELLS) {
    for (const t of am) middle.push({ op: "-", text: t });
    for (const t of bm) middle.push({ op: "+", text: t });
  } else {
    // lcs[i][j] = LCS length of am[i..] and bm[j..], flattened.
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = am[i] === bm[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && am[i] === bm[j]) {
        middle.push({ op: " ", text: am[i]! });
        i++;
        j++;
      } else if (i < n && (j >= m || lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!)) {
        // On a tie, delete first, so a changed line reads `-old` then `+new`.
        middle.push({ op: "-", text: am[i]! });
        i++;
      } else {
        middle.push({ op: "+", text: bm[j]! });
        j++;
      }
    }
  }
  return [
    ...a.slice(0, pre).map((text) => ({ op: " " as const, text })),
    ...middle,
    ...a.slice(a.length - suf).map((text) => ({ op: " " as const, text })),
  ];
}

/**
 * A unified diff (`--- a/path`, `+++ b/path`, `@@ -l,n +l,n @@` hunks) with
 * `context` lines around each change. Empty string when the texts are equal.
 * A `before` of `null` is a new file (`--- /dev/null`).
 */
export function unifiedDiff(path: string, before: string | null, after: string, context = 3): string {
  const d = diffLines(before ?? "", after);
  const changed = d.map((l, i) => (l.op === " " ? -1 : i)).filter((i) => i >= 0);
  if (changed.length === 0) return "";

  // Group changed indices into hunks whose context windows touch.
  const hunks: [number, number][] = [];
  for (const i of changed) {
    const lo = Math.max(0, i - context);
    const hi = Math.min(d.length - 1, i + context);
    const last = hunks.at(-1);
    if (last && lo <= last[1] + 1) last[1] = hi;
    else hunks.push([lo, hi]);
  }

  // Line numbers in a and b at each index of d.
  const aLine: number[] = [];
  const bLine: number[] = [];
  let ai = 1;
  let bi = 1;
  for (const l of d) {
    aLine.push(ai);
    bLine.push(bi);
    if (l.op !== "+") ai++;
    if (l.op !== "-") bi++;
  }

  const out = [before === null ? "--- /dev/null" : `--- a/${path}`, `+++ b/${path}`];
  for (const [lo, hi] of hunks) {
    const slice = d.slice(lo, hi + 1);
    const aCount = slice.filter((l) => l.op !== "+").length;
    const bCount = slice.filter((l) => l.op !== "-").length;
    const aStart = aCount === 0 ? aLine[lo]! - 1 : aLine[lo]!;
    const bStart = bCount === 0 ? bLine[lo]! - 1 : bLine[lo]!;
    out.push(`@@ -${aStart},${aCount} +${bStart},${bCount} @@`);
    for (const l of slice) out.push(l.op + l.text);
  }
  return out.join("\n") + "\n";
}
