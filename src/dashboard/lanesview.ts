/**
 * The `/lanes` page's data: each author's lane as the reviewer reads it, and
 * the files each gate covers over a real file tree.
 *
 * Built on {@link Gates}, so the dashboard answers "does this path trip a
 * gate" with exactly the code the loop uses. Lanes are prose, with no files to
 * count: whether a PR leaves one is the reviewer's call.
 */
import { authors, type Config, type RepoPath } from "../config.js";
import { Gates } from "../gates.js";

/** Lanes and gates over the whole tree. */
export interface LanesView {
  total: number;
  /** Each author role's lane, in declaration order. */
  lanes: { role: string; lane: string }[];
  /** Each gate, with the files it covers. */
  gates: { name: string; files: RepoPath[] }[];
}

/** Every author's lane, and every gate's files among `files`. */
export function lanesView(config: Config, files: readonly RepoPath[]): LanesView {
  const g = new Gates(config);
  const gates = config.gates.map((gate) => ({ name: gate.name, files: [] as RepoPath[] }));
  for (const f of files) {
    const tripped = new Set(g.gatesFor(f));
    for (const gate of gates) if (tripped.has(gate.name)) gate.files.push(f);
  }
  return {
    total: files.length,
    lanes: authors(config).map(([role, r]) => ({ role, lane: r.lane })),
    gates,
  };
}
