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

/** The edit script from `before` to `after`, line by line. Equal inputs give all `" "` lines. */
export function diffLines(before: string, after: string): DiffLine[] {
  throw new Error("not implemented");
}

/**
 * A unified diff (`--- a/path`, `+++ b/path`, `@@ -l,n +l,n @@` hunks) with
 * `context` lines around each change. Empty string when the texts are equal.
 * A `before` of `null` is a new file (`--- /dev/null`).
 */
export function unifiedDiff(path: string, before: string | null, after: string, context = 3): string {
  throw new Error("not implemented");
}
