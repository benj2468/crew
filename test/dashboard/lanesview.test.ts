import { describe, expect, it } from "vitest";
import { dirCounts, ownershipView, previewLane } from "../../src/dashboard/lanesview.js";
import { baseDoc, cfg, p } from "../fixtures.js";

const FILES = [
  p("server/a.rs"),
  p("server/b.rs"),
  p("server/routes/x.rs"),
  p("server/auth/k.rs"),
  p("Cargo.lock"),
  p("README.md"),
  p("docs/x.md"),
  p("docs/y.md"),
];

describe("dirCounts", () => {
  it("groups by the first depth components, biggest first", () => {
    expect(dirCounts(cfg(), FILES, 1)).toEqual([
      { dir: "server/", files: 4 },
      { dir: "docs/", files: 2 },
      { dir: "Cargo.lock", files: 1 },
      { dir: "README.md", files: 1 },
    ]);
  });

  it("keeps a shallow file under its own path at greater depth", () => {
    expect(dirCounts(cfg(), [p("server/a.rs"), p("server/auth/k.rs"), p("server/auth/l.rs")], 2)).toEqual([
      { dir: "server/auth/", files: 2 },
      { dir: "server/a.rs", files: 1 },
    ]);
  });

  it("prefixes the repo alias in a multi-repo project", () => {
    const doc = baseDoc();
    doc.repos.push("acme/infra");
    expect(dirCounts(cfg(doc), [p("deploy/x.nix", "acme/infra")], 1)).toEqual([{ dir: "infra:deploy/", files: 1 }]);
  });
});

describe("ownershipView", () => {
  const v = ownershipView(cfg(), FILES, 1);

  it("assigns files to lanes", () => {
    expect(v.total).toBe(8);
    expect(v.lanes.map((l) => [l.role, l.files.length])).toEqual([
      ["backend", 4],
      ["security", 2],
    ]);
    expect(v.lanes[1]!.files).toEqual([p("server/auth/k.rs"), p("Cargo.lock")]);
  });

  it("lists unowned files outside shared, grouped", () => {
    expect(v.unownedCount).toBe(3);
    expect(v.unowned).toEqual([
      { dir: "docs/", files: 2 },
      { dir: "README.md", files: 1 },
    ]);
  });

  it("lists shared files, gates and overlaps", () => {
    expect(v.shared).toEqual([p("Cargo.lock")]);
    expect(v.gates).toEqual([{ name: "keys", files: [p("server/auth/k.rs")] }]);
    expect(v.overlaps).toEqual([]);
  });
});

describe("previewLane", () => {
  it("reports gained and lost files", () => {
    const after = baseDoc();
    after.roles.backend.lane.include = ["server/routes/**", "docs/**"];
    const r = previewLane(cfg(), cfg(after), "backend", FILES);
    expect(r).toEqual({
      role: "backend",
      gained: [p("docs/x.md"), p("docs/y.md")],
      lost: [p("server/a.rs"), p("server/b.rs"), p("Cargo.lock")],
      newOverlaps: [],
      before: 4,
      after: 3,
    });
  });

  it("reports overlaps the edit creates, not ones that already existed", () => {
    const before = baseDoc();
    before.roles.security.lane.include.push("server/a.rs");
    const after = structuredClone(before);
    after.roles.security.lane.include.push("server/b.rs");
    const r = previewLane(cfg(before), cfg(after), "security", FILES);
    expect(r.newOverlaps).toEqual([{ path: p("server/b.rs"), roles: ["backend", "security"] }]);
    expect(r.gained).toEqual([p("server/b.rs")]);
  });

  it("treats a role missing from before as owning nothing", () => {
    const after = baseDoc();
    after.roles.docs = { kind: "author", prompt: "agents/docs.md", model: "m", lane: { include: ["docs/**"] } };
    const r = previewLane(cfg(), cfg(after), "docs", FILES);
    expect(r).toMatchObject({ before: 0, after: 2, gained: [p("docs/x.md"), p("docs/y.md")], lost: [] });
  });
});
