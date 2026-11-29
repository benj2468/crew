import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { authors, branchPrefixFor, parseConfig, parsePathspec } from "../src/config.js";
import { baseDoc, cfg } from "./fixtures.js";

function errorsOf(doc: Record<string, any>): string[] {
  const r = parseConfig(stringify(doc));
  if (r.ok) throw new Error("expected the config to be rejected");
  return r.errors;
}

describe("parseConfig", () => {
  it("accepts a minimal project and applies defaults", () => {
    const c = cfg();
    expect(c.backend.kind).toBe("claude-login");
    expect(c.review.style).toBe("comments");
    expect(c.branchPrefix).toBe("crew/{role}/");
    expect(c.labels.needsHuman).toBe("crew::needs-human");
    expect(c.markerTags).toEqual(["crew-review"]);
    expect(c.limits).toEqual({ wipPerRole: 2, roundsPerCycle: 3, restartsPerCycle: 1, runTimeout: "90m" });
    expect(c.roles.security).toMatchObject({ kind: "author", lane: { exclude: [] } });
  });

  it("reports YAML syntax errors instead of throwing", () => {
    const r = parseConfig("project: [unterminated");
    expect(r.ok).toBe(false);
  });

  it("reports schema errors with their path", () => {
    const doc = baseDoc();
    doc.roles.backend.lane.include = [];
    expect(errorsOf(doc).join("\n")).toMatch(/roles\.backend\.lane\.include/);
  });

  it("requires at least one reviewer", () => {
    const doc = baseDoc();
    delete doc.roles.principal;
    expect(errorsOf(doc).join("\n")).toMatch(/reviewer/);
  });

  it("rejects a schedule key that is neither an author nor a command", () => {
    const doc = baseDoc();
    doc.schedule = { backend: "0 * * * *", sweep: "30 23 * * *", nobody: "0 0 * * *" };
    const errs = errorsOf(doc);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/schedule.*nobody/);
  });

  it("does not schedule the reviewer by name", () => {
    const doc = baseDoc();
    doc.schedule = { principal: "0 * * * *" };
    expect(errorsOf(doc).join("\n")).toMatch(/schedule.*principal/);
  });

  it("rejects pathspecs naming an undeclared repo, wherever they appear", () => {
    const doc = baseDoc();
    doc.roles.backend.lane.include.push("other:lib/**");
    doc.shared.push("nope:x");
    doc.gates[0].paths.push("ghost:y");
    const errs = errorsOf(doc).join("\n");
    expect(errs).toMatch(/other/);
    expect(errs).toMatch(/nope/);
    expect(errs).toMatch(/ghost/);
  });

  it("requires {role} in branchPrefix", () => {
    const doc = baseDoc();
    doc.branchPrefix = "agents/";
    expect(errorsOf(doc).join("\n")).toMatch(/\{role\}/);
  });
});

describe("parsePathspec", () => {
  const repos = ["acme/app", "acme/infra"];

  it("scopes a bare glob to the control repo", () => {
    expect(parsePathspec("src/**", repos)).toEqual({ repo: "acme/app", glob: "src/**" });
  });

  it("resolves an alias to its repo", () => {
    expect(parsePathspec("infra:nix/**", repos)).toEqual({ repo: "acme/infra", glob: "nix/**" });
  });

  it("throws on an unknown alias", () => {
    expect(() => parsePathspec("web:src/**", repos)).toThrow(/web/);
  });
});

describe("helpers", () => {
  it("lists authors in declaration order, without reviewers", () => {
    expect(authors(cfg()).map(([name]) => name)).toEqual(["backend", "security"]);
  });

  it("substitutes the role into the branch prefix", () => {
    const doc = baseDoc();
    doc.branchPrefix = "agent/{role}/";
    expect(branchPrefixFor(cfg(doc), "security")).toBe("agent/security/");
  });
});
