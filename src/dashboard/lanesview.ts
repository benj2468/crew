/**
 * Lane ownership over a real file tree, and how an edit would move it.
 *
 * Built on {@link Lanes}, so the dashboard answers "who owns this path" with
 * exactly the code the post-run diff check uses.
 */
import { authors, type Config, type RepoPath } from "../config.js";
import { Lanes, type Overlap } from "../lanes.js";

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
  const multi = config.repos.length > 1;
  const counts = new Map<string, number>();
  for (const p of paths) {
    const parts = p.path.split("/");
    const key = parts.length > depth ? `${parts.slice(0, depth).join("/")}/` : p.path;
    const shown = multi ? `${p.repo.split("/")[1]}:${key}` : key;
    counts.set(shown, (counts.get(shown) ?? 0) + 1);
  }
  return [...counts]
    .map(([dir, files]) => ({ dir, files }))
    .sort((a, b) => b.files - a.files || (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0));
}

/** Classify every file under `config`'s lanes, shared paths and gates. */
export function ownershipView(config: Config, files: readonly RepoPath[], depth = 2): OwnershipView {
  const lanes = new Lanes(config);
  const byRole = new Map<string, RepoPath[]>(authors(config).map(([name]) => [name, []]));
  const unowned: RepoPath[] = [];
  const shared: RepoPath[] = [];
  const gates = config.gates.map((g) => ({ name: g.name, files: [] as RepoPath[] }));
  for (const f of files) {
    const owners = lanes.ownersOf(f);
    for (const r of owners) byRole.get(r)!.push(f);
    const isShared = lanes.isShared(f);
    if (isShared) shared.push(f);
    if (owners.length === 0 && !isShared) unowned.push(f);
    const tripped = new Set(lanes.gatesFor(f));
    for (const g of gates) if (tripped.has(g.name)) g.files.push(f);
  }
  return {
    total: files.length,
    lanes: [...byRole].map(([role, fs]) => ({ role, files: fs, dirs: dirCounts(config, fs, depth) })),
    unowned: dirCounts(config, unowned, depth),
    unownedCount: unowned.length,
    shared,
    gates,
    overlaps: lanes.overlaps(files),
  };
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
  const lb = new Lanes(before);
  const la = new Lanes(after);
  const gained: RepoPath[] = [];
  const lost: RepoPath[] = [];
  let nb = 0;
  let na = 0;
  for (const f of files) {
    const was = lb.inLane(role, f);
    const is = la.inLane(role, f);
    if (was) nb++;
    if (is) na++;
    if (is && !was) gained.push(f);
    if (was && !is) lost.push(f);
  }
  const key = (p: RepoPath) => `${p.repo}\0${p.path}`;
  const old = new Set(lb.overlaps(files).map((o) => key(o.path)));
  const newOverlaps = la.overlaps(files).filter((o) => !old.has(key(o.path)));
  return { role, gained, lost, newOverlaps, before: nb, after: na };
}
