import { describe, expect, it } from "vitest";
import { checkProject, type ProjectView } from "../src/check.js";
import type { RepoPath } from "../src/config.js";
import { baseDoc, cfg, p } from "./fixtures.js";

const PROMPTS = new Set(["agents/backend.md", "agents/security.md", "agents/principal.md"]);
const FILES = [p("server/a.rs"), p("server/auth/k.rs"), p("Cargo.lock"), p("README.md")];

function view(files: RepoPath[] = FILES, over: Partial<ProjectView> = {}): ProjectView {
  return { files, unchecked: [], fileExists: (f) => PROMPTS.has(f), ...over };
}

describe("checkProject", () => {
  it("finds nothing wrong with a consistent project", () => {
    expect(checkProject(cfg(), view())).toEqual([]);
  });

  it("errors on a missing prompt file", () => {
    const probs = checkProject(cfg(), view(FILES, { fileExists: (f) => f !== "agents/security.md" }));
    expect(probs).toEqual([{ level: "error", message: expect.stringMatching(/security.*agents\/security\.md/) }]);
  });

  it("errors on a lane overlap, naming the path and both roles", () => {
    const doc = baseDoc();
    doc.roles.security.lane.include.push("server/a.rs");
    const probs = checkProject(cfg(doc), view());
    expect(probs).toHaveLength(1);
    expect(probs[0]).toMatchObject({ level: "error" });
    expect(probs[0]!.message).toMatch(/server\/a\.rs/);
    expect(probs[0]!.message).toMatch(/backend.*security/);
  });

  it("warns on a pathspec that matches no file", () => {
    const doc = baseDoc();
    doc.roles.backend.lane.include.push("sever/**");
    doc.gates[0].paths.push("server/tls/**");
    const msgs = checkProject(cfg(doc), view()).map((x) => `${x.level}: ${x.message}`);
    expect(msgs).toEqual([
      expect.stringMatching(/^warning: .*backend.*sever\/\*\*/),
      expect.stringMatching(/^warning: .*keys.*server\/tls\/\*\*/),
    ]);
  });

  it("does not warn about pathspecs in a repo with no checkout", () => {
    const doc = baseDoc();
    doc.repos.push("acme/infra");
    doc.roles.backend.lane.include.push("infra:deploy/**");
    expect(checkProject(cfg(doc), view(FILES, { unchecked: ["acme/infra"] }))).toEqual([]);
  });
});

describe("checkProject: shared preambles", () => {
  it("errors on a preamble file that does not exist", () => {
    const doc = baseDoc();
    doc.prompts = { preamble: "agents/rules.md", authorPreamble: "agents/author.md" };
    const exists = (f: string) => PROMPTS.has(f) || f === "agents/rules.md";
    const probs = checkProject(cfg(doc), view(FILES, { fileExists: exists }));
    expect(probs).toEqual([{ level: "error", message: expect.stringMatching(/authorPreamble.*agents\/author\.md/) }]);
  });
});
