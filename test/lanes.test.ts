import { describe, expect, it } from "vitest";
import { Lanes } from "../src/lanes.js";
import { baseDoc, cfg, p } from "./fixtures.js";

describe("Lanes", () => {
  const lanes = new Lanes(cfg());

  it("assigns a path to the lane that includes it", () => {
    expect(lanes.ownersOf(p("server/routes.rs"))).toEqual(["backend"]);
    expect(lanes.inLane("backend", p("server/routes.rs"))).toBe(true);
  });

  it("carves excludes out of a lane", () => {
    expect(lanes.ownersOf(p("server/auth/keys.rs"))).toEqual(["security"]);
    expect(lanes.inLane("backend", p("server/auth/keys.rs"))).toBe(false);
  });

  it("owns nothing outside every lane", () => {
    expect(lanes.ownersOf(p("README.md"))).toEqual([]);
  });

  it("scopes globs to their repo", () => {
    expect(lanes.ownersOf(p("server/routes.rs", "acme/other"))).toEqual([]);
  });

  it("lists out-of-lane files in input order", () => {
    const files = [p("README.md"), p("server/a.rs"), p("server/auth/k.rs")];
    expect(lanes.outOfLane("backend", files)).toEqual([p("README.md"), p("server/auth/k.rs")]);
  });

  it("matches dotfiles", () => {
    expect(lanes.ownersOf(p("server/.env.example"))).toEqual(["backend"]);
  });

  it("reports gates a path trips", () => {
    expect(lanes.gatesFor(p("server/auth/k.rs"))).toEqual(["keys"]);
    expect(lanes.gatesFor(p("server/a.rs"))).toEqual([]);
  });

  describe("overlaps", () => {
    it("allows lanes to share a path listed in shared", () => {
      expect(lanes.isShared(p("Cargo.lock"))).toBe(true);
      expect(lanes.ownersOf(p("Cargo.lock"))).toEqual(["backend", "security"]);
      expect(lanes.overlaps([p("Cargo.lock"), p("server/a.rs")])).toEqual([]);
    });

    it("reports a path two lanes claim outside shared", () => {
      const doc = baseDoc();
      doc.roles.security.lane.include.push("server/middleware.rs");
      const l = new Lanes(cfg(doc));
      expect(l.overlaps([p("server/middleware.rs"), p("server/a.rs")])).toEqual([
        { path: p("server/middleware.rs"), roles: ["backend", "security"] },
      ]);
    });

    it("does not let shared put a path in any lane", () => {
      const doc = baseDoc();
      doc.shared.push("docs/**");
      const l = new Lanes(cfg(doc));
      expect(l.ownersOf(p("docs/x.md"))).toEqual([]);
    });
  });

  it("supports pathspecs across repos", () => {
    const doc = baseDoc();
    doc.repos.push("acme/infra");
    doc.roles.backend.lane.include.push("infra:deploy/**");
    const l = new Lanes(cfg(doc));
    expect(l.ownersOf(p("deploy/x.nix", "acme/infra"))).toEqual(["backend"]);
    expect(l.ownersOf(p("deploy/x.nix"))).toEqual([]);
  });
});
