import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse as parseYaml, stringify } from "yaml";
import { authors, branchPrefixFor, parseConfig, parsePathspec, promptFiles, roleLabelFor } from "../src/config.js";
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
    expect(c.labels.role).toBe("crew::{role}");
    expect(c.markerTags).toEqual(["crew-review"]);
    expect(c.limits).toEqual({ wipPerRole: 2, roundsPerCycle: 3, restartsPerCycle: 1, runTimeout: "90m" });
    expect(c.roles.security).toMatchObject({ kind: "author", lane: "Authentication and key handling: server/auth/." });
  });

  it("reports YAML syntax errors instead of throwing", () => {
    const r = parseConfig("project: [unterminated");
    expect(r.ok).toBe(false);
  });

  it("reports schema errors with their path", () => {
    const doc = baseDoc();
    doc.roles.backend.lane = "  ";
    expect(errorsOf(doc).join("\n")).toMatch(/roles\.backend\.lane: a lane cannot be empty/);
  });

  it("says a lane is prose when given the old path lists", () => {
    const doc = baseDoc();
    doc.roles.backend.lane = { include: ["server/**"] };
    expect(errorsOf(doc).join("\n")).toMatch(/roles\.backend\.lane: a lane is a description of what the role owns, in prose/);
  });

  it("trims a lane", () => {
    const doc = baseDoc();
    doc.roles.backend.lane = "The server.\n";
    expect(cfg(doc).roles.backend).toMatchObject({ lane: "The server." });
  });

  it("requires the role label to name the role", () => {
    const doc = baseDoc();
    doc.labels = { role: "agent" };
    expect(errorsOf(doc).join("\n")).toMatch(/labels\.role/);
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

  it("runs a scheduled retro only as an author named in retro:", () => {
    const doc = baseDoc();
    doc.schedule = { retro: "0 9 * * 1" };
    expect(errorsOf(doc).join("\n")).toMatch(/schedule\.retro: needs a retro:/);
    doc.retro = { role: "principal" };
    expect(errorsOf(doc).join("\n")).toMatch(/retro\.role: principal is not an author/);
    doc.retro = { role: "backend" };
    const r = parseConfig(stringify(doc));
    expect(r.ok && r.config.retro).toEqual({ role: "backend", days: 7 });
  });

  it("does not schedule the reviewer by name", () => {
    const doc = baseDoc();
    doc.schedule = { principal: "0 * * * *" };
    expect(errorsOf(doc).join("\n")).toMatch(/schedule.*principal/);
  });

  it("rejects a schedule crew cannot read, since `crew service` runs it", () => {
    const doc = baseDoc();
    doc.schedule = { backend: "@hourly", sweep: "61 * * * *", poke: "*/3 * * * *" };
    const errs = errorsOf(doc);
    expect(errs).toHaveLength(2);
    expect(errs[0]).toMatch(/schedule\.backend: .*cron/);
    expect(errs[1]).toMatch(/schedule\.sweep: .*cron/);
  });

  it("rejects a gate pathspec naming an undeclared repo", () => {
    const doc = baseDoc();
    doc.gates[0].paths.push("ghost:y");
    expect(errorsOf(doc).join("\n")).toMatch(/gates\.0\.paths\.1: .*ghost/);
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

describe("prompts", () => {
  it("defaults to no shared preamble", () => {
    expect(cfg().prompts).toEqual({});
    expect(promptFiles(cfg(), "backend")).toEqual([{ part: "role", path: "agents/backend.md" }]);
  });

  it("composes preamble, author preamble, then the role file", () => {
    const doc = baseDoc();
    doc.prompts = { preamble: "agents/rules.md", authorPreamble: "agents/author.md" };
    const c = cfg(doc);
    expect(promptFiles(c, "backend")).toEqual([
      { part: "preamble", path: "agents/rules.md" },
      { part: "authorPreamble", path: "agents/author.md" },
      { part: "role", path: "agents/backend.md" },
    ]);
    // The author preamble is for authors only.
    expect(promptFiles(c, "principal")).toEqual([
      { part: "preamble", path: "agents/rules.md" },
      { part: "role", path: "agents/principal.md" },
    ]);
  });

  it("throws for an unknown role", () => {
    expect(() => promptFiles(cfg(), "nobody")).toThrow(/nobody/);
  });
});

describe("roleLabelFor", () => {
  it("substitutes the role into the label template", () => {
    const doc = baseDoc();
    doc.labels = { role: "agent::{role}" };
    expect(roleLabelFor(cfg(doc), "security")).toBe("agent::security");
    expect(roleLabelFor(cfg(), "backend")).toBe("crew::backend");
  });
});

describe("examples/wayfinder/crew.yaml", () => {
  const r = parseConfig(readFileSync(new URL("../examples/wayfinder/crew.yaml", import.meta.url), "utf8"));
  const c = r.ok ? r.config : null;

  it("parses", () => {
    expect(r.ok ? [] : r.errors).toEqual([]);
  });

  it("gives the HIL rig and its tests to the hil-engineer, not to firmware", () => {
    expect(c!.roles.hil).toMatchObject({ kind: "author", title: "hil-engineer", prompt: "scripts/agents/hil-engineer.md", model: "opus", budgetUsd: 15 });
    const lane = c!.roles.hil!.kind === "author" ? c!.roles.hil!.lane : "";
    for (const path of ["libs/wayfinder-hil", "nix/machines/hil-rig", "example.hil.toml", "scripts/hil-rig-secrets.sh"]) {
      expect(lane).toContain(path);
    }
    expect(lane).toMatch(/Not the rig's CI workflow under \.github\//);
    const firmware = c!.roles.firmware!.kind === "author" ? c!.roles.firmware!.lane : "";
    expect(firmware).toMatch(/Not the HIL rig, which is the hil-engineer's/);
    expect(c!.schedule.hil).toBe("30 * * * *");
  });
});

describe("examples/starter", () => {
  const root = new URL("../examples/starter/", import.meta.url);
  const text = readFileSync(new URL(".crew/crew.yaml", root), "utf8");

  it("parses, and every prompt it names is there to copy", () => {
    const c = cfg(parseYaml(text));
    const files = Object.keys(c.roles).flatMap((r) => promptFiles(c, r).map((f) => f.path));
    expect(files.filter((f) => !existsSync(new URL(f, root)))).toEqual([]);
  });

  it("still parses with its schedule uncommented", () => {
    const schedule = text.slice(text.indexOf("# schedule:")).replace(/^# /gm, "");
    const c = cfg({ ...parseYaml(text), ...parseYaml(schedule) });
    expect(Object.keys(c.schedule)).toEqual(["engineer", "poke", "sweep"]);
  });
});

describe("github.approver", () => {
  const errors = (github: object) => {
    const r = parseConfig(JSON.stringify({ ...baseDoc(), github }));
    return r.ok ? [] : r.errors;
  };

  it("needs a second App beside github.app", () => {
    expect(errors({ app: "a", approver: "b" })).toEqual([]);
    expect(errors({ approver: "b" })).toHaveLength(1);
    expect(errors({ app: "a", approver: "a" })).toHaveLength(1);
  });
});
