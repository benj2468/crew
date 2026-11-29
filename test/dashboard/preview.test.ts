import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config.js";
import { roleEditFrom, type RoleEdit } from "../../src/dashboard/edit.js";
import { previewEdit, type ProjectSnapshot } from "../../src/dashboard/preview.js";
import { p } from "../fixtures.js";

const TEXT = `project: demo
repos: [acme/app]
humans: [alice]
roles:
  backend:
    kind: author
    prompt: agents/backend.md
    model: sonnet
    lane:
      include: ["server/**"]
  principal:
    kind: reviewer
    prompt: agents/principal.md
    model: opus
`;

const PROMPTS: Record<string, string> = { "agents/backend.md": "# backend\n", "agents/principal.md": "# principal\n" };
const NOW = new Date("2026-11-28T19:05:09Z");

function snap(over: Partial<ProjectSnapshot> = {}): ProjectSnapshot {
  const r = parseConfig(TEXT);
  if (!r.ok) throw new Error("bad fixture");
  return {
    repo: "acme/app",
    base: "main",
    configText: TEXT,
    config: r.config,
    configPath: "crew.yaml",
    files: [p("server/a.rs"), p("server/b.rs"), p("docs/x.md")],
    unchecked: [],
    readFile: (path) => PROMPTS[path] ?? null,
    ...over,
  };
}

const backend = (over: Partial<RoleEdit> = {}): RoleEdit => ({ ...roleEditFrom(snap().config, "backend", "# backend\n"), ...over });

describe("previewEdit", () => {
  it("fails when nothing changed", () => {
    expect(previewEdit(snap(), backend(), false, NOW)).toEqual({ ok: false, errors: [expect.stringMatching(/nothing/)] });
  });

  it("fails with parse errors from the new config", () => {
    const r = previewEdit(snap(), backend({ lane: { include: [], exclude: [] } }), false, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join()).toMatch(/lane\.include/);
  });

  it("fails when the edit cannot be applied", () => {
    const r = previewEdit(snap(), backend({ name: "ghost" }), false, NOW);
    expect(r).toMatchObject({ ok: false });
  });

  it("previews a lane change with its PR", () => {
    const r = previewEdit(snap(), backend({ lane: { include: ["server/**", "docs/**"], exclude: [] } }), false, NOW);
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.lane).toMatchObject({ gained: [p("docs/x.md")], lost: [], before: 2, after: 3 });
    expect(r.changes).toEqual(["lane include: + docs/**"]);
    expect(r.blocking).toBe(false);
    expect(r.proposal).toMatchObject({
      repo: "acme/app",
      base: "main",
      branch: "crew-config/backend-20261128-190509",
      title: "chore(crew): update the backend role",
      warnings: [],
    });
    expect(r.proposal.files.map((f) => [f.path, f.kind])).toEqual([["crew.yaml", "update"]]);
    expect(r.proposal.body).toContain("docs/x.md");
  });

  it("proposes a prompt-only change as one file", () => {
    const r = previewEdit(snap(), backend({ promptText: "# backend\nBe careful.\n" }), false, NOW);
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.proposal.files).toEqual([{ path: "agents/backend.md", kind: "update", before: "# backend\n", after: "# backend\nBe careful.\n" }]);
    expect(r.changes).toEqual(["prompt agents/backend.md edited"]);
  });

  it("reports check problems introduced and resolved, and blocks on a new error", () => {
    const r = previewEdit(snap(), backend({ prompt: "agents/missing.md", promptText: "# backend\n" }), false, NOW);
    if (!r.ok) throw new Error(r.errors.join());
    // The edited prompt counts as existing (the PR creates it), so moving it is not an error.
    expect(r.introduced).toEqual([]);
    expect(r.proposal.files.map((f) => [f.path, f.kind])).toEqual([
      ["crew.yaml", "update"],
      ["agents/missing.md", "create"],
    ]);

    const overlap = previewEdit(
      snap({
        configText: TEXT.replace("  principal:", '  web:\n    kind: author\n    prompt: agents/backend.md\n    model: m\n    lane:\n      include: ["docs/**"]\n  principal:'),
      }),
      { ...backend(), lane: { include: ["server/**", "docs/**"], exclude: [] } },
      false,
      NOW,
    );
    if (!overlap.ok) throw new Error(overlap.errors.join());
    expect(overlap.introduced.map((x) => x.level)).toEqual(["error"]);
    expect(overlap.introduced[0]!.message).toMatch(/docs\/x\.md.*more than one lane/);
    expect(overlap.blocking).toBe(true);
    expect(overlap.lane!.newOverlaps).toHaveLength(1);
  });

  it("reports resolved problems", () => {
    const r = previewEdit(snap(), backend({ lane: { include: ["server/**", "nothing/**"], exclude: [] } }), false, NOW);
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.introduced.map((x) => x.message)).toEqual([expect.stringMatching(/nothing\/\*\*.*matches no file/)]);
    const fixed = previewEdit(snap({ configText: r.newConfigText, config: r.newConfig }), backend(), false, NOW);
    if (!fixed.ok) throw new Error(fixed.errors.join());
    expect(fixed.resolved.map((x) => x.message)).toEqual([expect.stringMatching(/nothing\/\*\*/)]);
  });

  it("adds a new role with its prompt", () => {
    const e: RoleEdit = {
      name: "docs",
      kind: "author",
      model: "sonnet",
      prompt: "agents/docs.md",
      lane: { include: ["docs/**"], exclude: [] },
      promptText: "# docs\n",
    };
    const r = previewEdit(snap(), e, true, NOW);
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.changes).toEqual(["new author role"]);
    expect(r.proposal.title).toBe("feat(crew): add the docs role");
    expect(r.proposal.files.map((f) => [f.path, f.kind])).toEqual([
      ["crew.yaml", "update"],
      ["agents/docs.md", "create"],
    ]);
    expect(r.lane).toMatchObject({ before: 0, after: 1 });
  });

  it("in dev mode, creates .crew/crew.yaml and warns", () => {
    const r = previewEdit(snap({ configPath: null }), backend({ model: "opus" }), false, NOW);
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.proposal.files[0]).toMatchObject({ path: ".crew/crew.yaml", kind: "create", before: TEXT });
    expect(r.proposal.warnings.join()).toMatch(/outside the control repo/);
  });
});
