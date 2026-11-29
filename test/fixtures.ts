import { stringify } from "yaml";
import { parseConfig, type Config, type RepoPath } from "../src/config.js";

/** A small but complete two-author project, as a plain object. */
export function baseDoc(): Record<string, any> {
  return {
    project: "demo",
    repos: ["acme/app"],
    humans: ["alice"],
    roles: {
      backend: {
        kind: "author",
        prompt: "agents/backend.md",
        model: "claude-sonnet-5-5",
        lane: { include: ["server/**", "Cargo.lock"], exclude: ["server/auth/**"] },
      },
      security: {
        kind: "author",
        prompt: "agents/security.md",
        model: "claude-sonnet-5-5",
        lane: { include: ["server/auth/**", "Cargo.lock"] },
      },
      principal: { kind: "reviewer", prompt: "agents/principal.md", model: "claude-opus-5-5" },
    },
    shared: ["Cargo.lock"],
    gates: [{ name: "keys", paths: ["server/auth/**"] }],
  };
}

/** Parse `doc` (default {@link baseDoc}) and fail the test if it is invalid. */
export function cfg(doc: Record<string, any> = baseDoc()): Config {
  const r = parseConfig(stringify(doc));
  if (!r.ok) throw new Error(`fixture config invalid:\n${r.errors.join("\n")}`);
  return r.config;
}

/** A path in `acme/app`, or in `repo` when given. */
export function p(path: string, repo = "acme/app"): RepoPath {
  return { repo, path };
}
