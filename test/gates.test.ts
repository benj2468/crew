import { describe, expect, it } from "vitest";
import { Gates, ownRules } from "../src/gates.js";
import { baseDoc, cfg, p } from "./fixtures.js";

describe("Gates", () => {
  const gates = new Gates(cfg());

  it("reports gates a path trips", () => {
    expect(gates.gatesFor(p("server/auth/k.rs"))).toEqual(["keys"]);
    expect(gates.gatesFor(p("server/a.rs"))).toEqual([]);
  });

  it("matches dotfiles", () => {
    expect(gates.gatesFor(p("server/auth/.env"))).toEqual(["keys"]);
  });

  it("scopes globs to their repo", () => {
    expect(gates.gatesFor(p("server/auth/k.rs", "acme/other"))).toEqual([]);
  });

  it("lists the gates a set of files trips, once each, in declaration order", () => {
    const doc = baseDoc();
    doc.gates.unshift({ name: "wire", paths: ["proto/**"] });
    const g = new Gates(cfg(doc));
    expect(g.tripped([p("server/auth/a.rs"), p("proto/x.proto"), p("server/auth/b.rs")])).toEqual(["wire", "keys"]);
    expect(g.tripped([p("README.md")])).toEqual([]);
  });

  it("supports pathspecs across repos", () => {
    const doc = baseDoc();
    doc.repos.push("acme/infra");
    doc.gates.push({ name: "deploy", paths: ["infra:deploy/**"] });
    const g = new Gates(cfg(doc));
    expect(g.gatesFor(p("deploy/x.nix", "acme/infra"))).toEqual(["deploy"]);
    expect(g.gatesFor(p("deploy/x.nix"))).toEqual([]);
  });
});

describe("ownRules", () => {
  it("counts a role's own settings file among the team's rules", () => {
    const doc = baseDoc();
    doc.roles.backend.settings = "agents/backend.json";
    expect(ownRules(cfg(doc), [p("agents/backend.json"), p("server/a.rs")])).toEqual(["agents/backend.json"]);
  });
});
