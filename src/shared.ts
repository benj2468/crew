/**
 * Build dirs shared across the roles' worktrees.
 *
 * Every role keeps its own worktree, and each one compiling the same
 * dependencies into its own `target/` stores them once per role: on wayfinder
 * that was ~31 GB for four worktrees on a ~100 GB disk. Runs hold one lock, so
 * no two sessions build at once, and the worktrees can share one dir. A path
 * listed in `env.sharedDirs` becomes, in every worktree, a symlink to
 * `<state>/shared/<path>`.
 *
 * The path must be gitignored *as a file name* (`target`, not `target/`),
 * or the `git clean` between sessions deletes the symlink.
 */
import { existsSync, lstatSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, normalize } from "node:path";

/** What {@link linkShared} did with one path. */
export interface SharedAction {
  path: string;
  /**
   * - `ok`: already linked
   * - `linked`: made (or repointed) the link
   * - `adopted`: moved this worktree's real dir in as the shared one, contents kept
   * - `replaced`: deleted this worktree's own copy, since a shared one existed
   */
  action: "ok" | "linked" | "adopted" | "replaced";
}

/**
 * Make each of `paths` in worktree `wt` a symlink to `<sharedRoot>/<path>`.
 *
 * @throws for a path that is absolute or climbs out of the worktree.
 */
export function linkShared(wt: string, sharedRoot: string, paths: readonly string[]): SharedAction[] {
  const out: SharedAction[] = [];
  for (const path of paths) {
    const rel = normalize(path);
    if (isAbsolute(rel) || rel === ".." || rel.startsWith("../")) throw new Error(`shared path ${path} must stay inside the worktree`);
    const target = join(sharedRoot, rel);
    const link = join(wt, rel);
    let action: SharedAction["action"] = "linked";

    let stat;
    try {
      stat = lstatSync(link);
    } catch {
      stat = undefined;
    }
    if (stat?.isSymbolicLink()) {
      if (readlinkSync(link) === target && existsSync(target)) {
        out.push({ path, action: "ok" });
        continue;
      }
      unlinkSync(link);
    } else if (stat) {
      if (!existsSync(target)) {
        mkdirSync(dirname(target), { recursive: true });
        try {
          renameSync(link, target);
          action = "adopted";
        } catch {
          // Another filesystem: start the shared dir empty instead.
          rmSync(link, { recursive: true, force: true });
          action = "replaced";
        }
      } else {
        rmSync(link, { recursive: true, force: true });
        action = "replaced";
      }
    }
    mkdirSync(target, { recursive: true });
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(target, link);
    out.push({ path, action });
  }
  return out;
}
