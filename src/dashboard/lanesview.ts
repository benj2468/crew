/**
 * Lane ownership over a real file tree, and how an edit would move it.
 *
 * Built on {@link Lanes}, so the dashboard answers "who owns this path" with
 * exactly the code the post-run diff check uses.
 */
import type { Config, RepoPath } from "../config.js";
import type { Overlap } from "../lanes.js";

/** Files under one directory prefix. */
export interface DirCount {
  /** `a/b/` for a directory, or a file's own path for a file at shallower depth. */
  dir: string;
  files: number;
}

/** What one author role owns. */
export interface LaneOwnership {
  role: string;
  files: RepoPath[];
  dirs: DirCount[];
}

/** The whole tree, classified. */
export interface OwnershipView {
  total: number;
  lanes: LaneOwnership[];
  /** Files in no lane and not shared, grouped by directory. */
  unowned: DirCount[];
  unownedCount: number;
  /** Files matching a `shared` pathspec. */
  shared: RepoPath[];
  /** Each gate, with the files it covers. */
  gates: { name: string; files: RepoPath[] }[];
  overlaps: Overlap[];
}

/**
 * Group paths by their first `depth` directory components, largest group
 * first (then by name). A file with fewer than `depth` directories is its own
 * group under its parent directory, e.g. `Cargo.lock` stays `Cargo.lock`.
 * Paths of other repos are prefixed `name:` when the config has several repos.
 */
export function dirCounts(config: Config, paths: readonly RepoPath[], depth: number): DirCount[] {
  throw new Error("not implemented");
}

/** Classify every file under `config`'s lanes, shared paths and gates. */
export function ownershipView(config: Config, files: readonly RepoPath[], depth = 2): OwnershipView {
  throw new Error("not implemented");
}

/** How one role's lane changes between two configs. */
export interface LanePreview {
  role: string;
  /** Files the role owns after but not before, in input order. */
  gained: RepoPath[];
  /** Files the role owned before but not after, in input order. */
  lost: RepoPath[];
  /** Overlaps in `after` that `before` did not have. */
  newOverlaps: Overlap[];
  /** Files owned before and after. A role new in `after` owned 0 before. */
  before: number;
  after: number;
}

/** Compare `role`'s lane in two configs over `files`. */
export function previewLane(before: Config, after: Config, role: string, files: readonly RepoPath[]): LanePreview {
  throw new Error("not implemented");
}
