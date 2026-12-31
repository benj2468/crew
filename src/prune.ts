/**
 * Clearing the agents' build caches when the disk runs low.
 *
 * Each role keeps a persistent worktree so its build output survives between
 * runs, and some of that output (Rust's incremental caches, say) only ever
 * grows. wayfinder lost 17 GB to them across three worktrees in two days,
 * until every run died at the free-disk check. The caches named in
 * `env.prune.dirs` go when space is short: before each session of a run, which
 * holds the lock, and on the service's tick, which takes it, so no session is
 * building meanwhile.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, rmSync, statfsSync, statSync } from "node:fs";
import { homedir } from "node:os";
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

/** Space an unprivileged user can still write on `path`'s filesystem, in GB. */
export function freeGbAt(path: string): number {
  const { bavail, bsize } = statfsSync(path);
  return (bavail * bsize) / 2 ** 30;
}

/**
 * The `env.prune.dirs` that exist in each role's worktree (`worktrees` with
 * `{role}` substituted) and in `sharedRoot` (the dirs the worktrees share
 * through symlinks, which globbing a worktree does not follow). A `~/` glob
 * names a cache in the run user's `home` instead (uv's, say, which every role
 * shares), matched once. None when the config names no caches.
 */
export function cacheDirs(config: Config, worktrees: string, sharedRoot?: string, home = homedir()): string[] {
  const prune = config.env.prune;
  if (!prune) return [];
  const found: string[] = [];
  const roots = Object.keys(config.roles).map((role) => worktrees.replaceAll("{role}", role));
  if (sharedRoot) roots.push(sharedRoot);
  for (const wt of roots) {
    try {
      if (!statSync(wt).isDirectory()) continue;
    } catch {
      continue;
    }
    for (const pattern of prune.dirs) {
      if (!pattern.startsWith("~/")) found.push(...expandDirGlob(wt, pattern));
    }
  }
  for (const pattern of prune.dirs) {
    if (pattern.startsWith("~/")) found.push(...expandDirGlob(home, pattern.slice(2)));
  }
  return found;
}

/** Remove the {@link cacheDirs}, and return them. The caller holds the lock. */
export function pruneCaches(config: Config, worktrees: string, sharedRoot?: string, home?: string): string[] {
  const dirs = cacheDirs(config, worktrees, sharedRoot, home);
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  return dirs;
}

/**
 * Remove `dirs` holding the lock at `lock`, unless a run has it. Needs no free
 * space, so it works on a full disk, where no run gets far enough to prune.
 *
 * @returns whether they were removed; false when a run holds the lock.
 * @throws when flock or rm fails.
 */
export function removeUnderLock(lock: string, dirs: readonly string[]): boolean {
  const busy = 75;
  const r = spawnSync("flock", ["-n", "-E", String(busy), lock, "rm", "-rf", "--", ...dirs], { encoding: "utf8" });
  if (r.status === busy) return false;
  if (r.status !== 0) throw new Error(`clearing build caches: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim()}`);
  return true;
}
