import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config.js";
import { applyRoleEdit, describeRoleChanges, parseRoleForm, roleEditFrom, type RoleEdit } from "../../src/dashboard/edit.js";
import { baseDoc, cfg } from "../fixtures.js";

const TEXT = `project: demo
repos: [acme/app]
humans: [alice]
roles:
  backend:
    kind: author
    prompt: agents/backend.md
    model: sonnet
    budgetUsd: 10
    # auth is security's
    lane: The HTTP server under server/, except auth.
  principal:
    kind: reviewer
    prompt: agents/principal.md
    model: opus
# hourly
schedule:
  backend: "0 * * * *"
`;

function parsed(text: string) {
  const r = parseConfig(text);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.config;
}

function edit(over: Partial<RoleEdit> = {}): RoleEdit {
  return {
    ...roleEditFrom(parsed(TEXT), "backend", "# backend\n"),
    ...over,
  };
}

describe("roleEditFrom", () => {
  it("prefills from the config", () => {
    expect(roleEditFrom(parsed(TEXT), "backend", "P")).toEqual({
      name: "backend",
      kind: "author",
      model: "sonnet",
      budgetUsd: 10,
      prompt: "agents/backend.md",
      lane: "The HTTP server under server/, except auth.",
      schedule: "0 * * * *",
      promptText: "P",
    });
    expect(roleEditFrom(parsed(TEXT), "principal", "")).toEqual({
      name: "principal",
      kind: "reviewer",
      model: "opus",
      prompt: "agents/principal.md",
      promptText: "",
    });
  });
});

describe("parseRoleForm", () => {
  const form = (o: Record<string, string>) => new URLSearchParams(o);
  const base = {
    name: "docs",
    kind: "author",
    model: "sonnet",
    prompt: "agents/docs.md",
    lane: "  The docs.\r\nNot the code.\r\n",
    budgetUsd: "5",
    title: "docs-writer",
    schedule: " 10 * * * * ",
    promptText: "line1\r\nline2\r\n",
  };

  it("reads a full author form, normalising lines", () => {
    expect(parseRoleForm(form(base))).toEqual({
      ok: true,
      edit: {
        name: "docs",
        kind: "author",
        title: "docs-writer",
        model: "sonnet",
        budgetUsd: 5,
        prompt: "agents/docs.md",
        lane: "The docs.\nNot the code.",
        schedule: "10 * * * *",
        promptText: "line1\nline2\n",
      },
    });
  });

  it("drops empty optional fields and the lane for a reviewer", () => {
    const r = parseRoleForm(form({ ...base, kind: "reviewer", title: "", budgetUsd: "", schedule: "" }));
    expect(r).toEqual({
      ok: true,
      edit: { name: "docs", kind: "reviewer", model: "sonnet", prompt: "agents/docs.md", promptText: "line1\nline2\n" },
    });
  });

  it("collects every error", () => {
    const r = parseRoleForm(form({ ...base, name: "", model: "", kind: "boss", budgetUsd: "-1" }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toHaveLength(4);
  });

  it("requires an author's lane", () => {
    const r = parseRoleForm(form({ ...base, lane: " \r\n " }));
    expect(r).toEqual({ ok: false, errors: [expect.stringMatching(/^lane: required/)] });
  });

  it("refuses prompt paths outside the repo", () => {
    for (const prompt of ["/etc/passwd", "../x.md", "agents/../../x.md", ""]) {
      expect(parseRoleForm(form({ ...base, prompt })).ok, prompt).toBe(false);
    }
  });
});

describe("applyRoleEdit", () => {
  it("changes only what differs and keeps comments", () => {
    const out = applyRoleEdit(TEXT, edit({ model: "opus" }), false);
    expect(out).toContain("# auth is security's");
    expect(out).toContain("# hourly");
    expect(out).toContain("model: opus");
    const changed = out.split("\n").filter((l, i) => l !== TEXT.split("\n")[i]);
    expect(changed).toEqual(["    model: opus"]);
  });

  it("rewrites a lane in place, keeping its comment, and round-trips a multi-line one", () => {
    const lane = "The HTTP server under server/.\nNot auth: that is security's.";
    const out = applyRoleEdit(TEXT, edit({ lane }), false);
    expect(out).toContain("    # auth is security's\n    lane: |-\n");
    expect(parsed(out).roles.backend).toMatchObject({ lane });
  });

  it("is the identity when nothing changed", () => {
    expect(applyRoleEdit(TEXT, edit(), false)).toBe(TEXT);
  });

  it("edits the lane, budget, title and schedule", () => {
    const out = applyRoleEdit(
      TEXT,
      edit({ lane: "The server.", budgetUsd: 20, title: "backend-engineer", schedule: "5 * * * *" }),
      false,
    );
    const c = parsed(out);
    const r = c.roles.backend!;
    expect(r).toMatchObject({ budgetUsd: 20, title: "backend-engineer", lane: "The server." });
    expect(c.schedule.backend).toBe("5 * * * *");
  });

  it("removes optional keys and the schedule entry", () => {
    const e = edit();
    delete e.budgetUsd;
    delete e.schedule;
    const out = applyRoleEdit(TEXT, e, false);
    expect(out).not.toMatch(/budgetUsd/);
    expect(parsed(out).schedule).toEqual({});
  });

  it("adds a new role", () => {
    const e: RoleEdit = {
      name: "docs",
      kind: "author",
      model: "sonnet",
      prompt: "agents/docs.md",
      lane: "The docs.",
      schedule: "30 * * * *",
      promptText: "x",
    };
    const c = parsed(applyRoleEdit(TEXT, e, true));
    expect(c.roles.docs).toEqual({ kind: "author", prompt: "agents/docs.md", model: "sonnet", lane: "The docs." });
    expect(c.schedule.docs).toBe("30 * * * *");
  });

  it("refuses to add an existing role, edit a missing one, or change a kind", () => {
    expect(() => applyRoleEdit(TEXT, edit(), true)).toThrow(/exists/);
    expect(() => applyRoleEdit(TEXT, edit({ name: "nope" }), false)).toThrow(/no role/);
    expect(() => applyRoleEdit(TEXT, edit({ kind: "reviewer" }), false)).toThrow(/kind/);
  });

  it("never writes the prompt text into the config", () => {
    expect(applyRoleEdit(TEXT, edit({ promptText: "SECRET-PROMPT" }), false)).not.toContain("SECRET-PROMPT");
  });
});

describe("describeRoleChanges", () => {
  it("lists field changes", () => {
    const after = baseDoc();
    after.roles.backend.model = "claude-opus-5-5";
    after.roles.backend.budgetUsd = 3;
    after.roles.backend.lane = "The server, and the docs.";
    after.schedule = { backend: "0 * * * *" };
    expect(describeRoleChanges(cfg(), cfg(after), "backend")).toEqual([
      "model: claude-sonnet-5-5 → claude-opus-5-5",
      "budgetUsd: (none) → 3",
      "lane rewritten",
      "schedule: (none) → 0 * * * *",
    ]);
  });

  it("says when a role is new, and when nothing changed", () => {
    const after = baseDoc();
    after.roles.docs = { kind: "reviewer", prompt: "a.md", model: "m" };
    expect(describeRoleChanges(cfg(), cfg(after), "docs")).toEqual(["new reviewer role"]);
    expect(describeRoleChanges(cfg(), cfg(), "backend")).toEqual([]);
  });
});
