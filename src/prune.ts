/**
 * Clearing the agents' build caches when the disk runs low.
 *
 * Each role keeps a persistent worktree so its build output survives between
 * runs, and some of that output (Rust's incremental caches, say) only ever
 * grows. wayfinder lost 17 GB to them across three worktrees in two days,
 * until every run died at the free-disk check. A run clears the caches named
 * in `env.prune.dirs`, under the lock, so no session is building meanwhile.
 */
import { readdirSync, rmSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import picomatch from "picomatch";
import type { Config } from "./config.js";

/**
 * The directories under `root` matching `pattern`, a `/`-separated glob whose
 * `*`s match within one segment. Sorted. Symlinks are not followed.
 *
 * @throws for an absolute pattern or one with a `..` segment: a cache glob never leaves its worktree.
 */
export function expandDirGlob(root: string, pattern: string): string[] {
  const segs = pattern.split("/").filter(Boolean);
  if (isAbsolute(pattern) || segs.includes("..")) throw new Error(`cache glob ${pattern} must stay inside the worktree`);
  let current = [root];
  for (const seg of segs) {
    const next: string[] = [];
    const match = picomatch(seg, { dot: true });
    for (const dir of current) {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) if (e.isDirectory() && match(e.name)) next.push(join(dir, e.name));
    }
    current = next;
  }
  return current.sort();
}

/**
 * Remove `env.prune.dirs` from each role's worktree (`worktrees` with
 * `{role}` substituted) that exists, and from `sharedRoot` (the dirs the
 * worktrees share through symlinks, which globbing a worktree does not
 * follow). Returns what was removed; nothing when the config names no caches.
 */
export function pruneCaches(config: Config, worktrees: string, sharedRoot?: string): string[] {
  const prune = config.env.prune;
  if (!prune) return [];
  const removed: string[] = [];
  const roots = Object.keys(config.roles).map((role) => worktrees.replaceAll("{role}", role));
  if (sharedRoot) roots.push(sharedRoot);
  for (const wt of roots) {
    try {
      if (!statSync(wt).isDirectory()) continue;
    } catch {
      continue;
    }
    for (const pattern of prune.dirs) {
      for (const dir of expandDirGlob(wt, pattern)) {
        rmSync(dir, { recursive: true, force: true });
        removed.push(dir);
      }
    }
  }
  return removed;
}
