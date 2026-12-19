import { describe, expect, it } from "vitest";
import {
  beanBranch,
  beanFileName,
  beanOwners,
  beansProposal,
  beansSettings,
  editBeanText,
  listBeans,
  newBeanText,
  parseBean,
  planBeanChanges,
  type Bean,
  type PlanInput,
} from "../../src/dashboard/beans.js";
import { proposalProblems } from "../../src/dashboard/proposal.js";
import { baseDoc, cfg } from "../fixtures.js";

const NOW = new Date("2026-12-19T18:30:05.123Z");

const WF107 = `---
# wf-107
title: 'feat(auth): renew management sessions silently before they expire'
status: todo
type: feature
priority: normal
tags:
    - 'area::auth'
    - 'effort::M'
created_at: 2026-10-18T23:21:59Z
updated_at: 2026-10-18T23:21:59Z
---

## Problem

priority: low is not front matter, and neither is
status: draft
`;

const NO_PRIORITY = `---
# wf-02yw
title: 'chore(issues): decide what GitHub Issues is for'
status: draft
type: task
tags:
    - area::infra
blocked_by:
    - wf-107
created_at: 2026-12-16T04:22:06Z
updated_at: 2026-12-16T04:22:06Z
---

Body.
`;

const FILES: Record<string, string> = {
  ".beans/wf-107--featauth-renew.md": WF107,
  ".beans/wf-02yw--choreissues.md": NO_PRIORITY,
  ".beans/archive/wf-1--old.md": WF107,
  ".beans/README.txt": "x",
  "src/.beans/wf-5--nested.md": WF107,
};
const read = (p: string) => FILES[p] ?? null;
const BEANS = listBeans(Object.keys(FILES), read, ".beans");

describe("beansSettings", () => {
  it("reads path, prefix and id length from .beans.yml", () => {
    expect(beansSettings("beans:\n  path: .beans/\n  prefix: wf-\n  id_length: 4\n")).toEqual({ dir: ".beans", prefix: "wf-", idLength: 4 });
  });
  it("falls back to beans' defaults for anything missing or unsafe", () => {
    expect(beansSettings(null)).toEqual({ dir: ".beans", prefix: "", idLength: 4 });
    expect(beansSettings("not: [valid")).toEqual({ dir: ".beans", prefix: "", idLength: 4 });
    expect(beansSettings("beans:\n  path: ../outside\n  prefix: '../'\n  id_length: 99\n")).toEqual({ dir: ".beans", prefix: "", idLength: 4 });
  });
});

describe("parseBean and listBeans", () => {
  it("reads the front matter, the id from its comment, and the body", () => {
    expect(parseBean(".beans/wf-107--a.md", WF107)).toEqual<Bean>({
      id: "wf-107",
      path: ".beans/wf-107--a.md",
      title: "feat(auth): renew management sessions silently before they expire",
      status: "todo",
      type: "feature",
      priority: "normal",
      tags: ["area::auth", "effort::M"],
      blockedBy: [],
      body: "## Problem\n\npriority: low is not front matter, and neither is\nstatus: draft\n",
      createdAt: "2026-10-18T23:21:59Z",
      updatedAt: "2026-10-18T23:21:59Z",
    });
  });

  it("defaults a missing priority to normal, and takes the id from the file name without a comment", () => {
    expect(parseBean(".beans/wf-02yw--c.md", NO_PRIORITY)!.priority).toBe("normal");
    expect(parseBean(".beans/wf-9--x.md", WF107.replace("# wf-107\n", ""))!.id).toBe("wf-9");
  });

  it("refuses a file without front matter or without a title", () => {
    expect(parseBean(".beans/a.md", "# just markdown\n")).toBeNull();
    expect(parseBean(".beans/a.md", "---\nstatus: todo\n---\n")).toBeNull();
    expect(parseBean(".beans/a.md", "---\ntitle: [unclosed\n---\n")).toBeNull();
  });

  it("lists the beans directly in the directory, not the archive or other files", () => {
    expect(BEANS.map((b) => b.id).sort()).toEqual(["wf-02yw", "wf-107"]);
  });
});

describe("beanOwners", () => {
  const doc = baseDoc();
  doc.roles.security.beanTags = ["area::auth"];
  const config = cfg(doc);
  it("is the role an agent:: tag names, and each author whose beanTags match", () => {
    expect(beanOwners(config, { tags: ["area::auth", "agent::backend"] })).toEqual(["backend", "security"]);
    expect(beanOwners(config, { tags: ["area::auth"] })).toEqual(["security"]);
    expect(beanOwners(config, { tags: ["agent::nobody", "area::infra"] })).toEqual([]);
  });
});

describe("editBeanText", () => {
  it("changes only the edited lines, and stamps updated_at", () => {
    const r = editBeanText(WF107, { priority: "high" }, NOW);
    expect(r).toEqual({
      ok: true,
      text: WF107.replace("priority: normal", "priority: high").replace("updated_at: 2026-10-18T23:21:59Z", "updated_at: 2026-12-19T18:30:05Z"),
      changes: ["priority: normal → high"],
    });
  });

  it("never touches the body when it is not edited, even where it looks like front matter", () => {
    const r = editBeanText(WF107, { priority: "critical", status: "in-progress" }, NOW);
    if (!r.ok) throw new Error(r.error);
    expect(r.text.split("---\n")[2]).toBe(WF107.split("---\n")[2]);
    expect(r.changes).toEqual(["status: todo → in-progress", "priority: normal → critical"]);
  });

  it("rewrites a list as a block, and drops it when emptied", () => {
    const r = editBeanText(WF107, { tags: ["area::auth", "needs-design"] }, NOW);
    if (!r.ok) throw new Error(r.error);
    // The kept tag keeps its original quoting, so the diff is the one added line and the one removed.
    expect(r.text).toContain("tags:\n    - 'area::auth'\n    - needs-design\ncreated_at:");
    expect(r.changes).toEqual(["tags: +needs-design -effort::M"]);
    const cleared = editBeanText(NO_PRIORITY, { blockedBy: [] }, NOW);
    if (!cleared.ok) throw new Error(cleared.error);
    expect(cleared.text).not.toContain("blocked_by");
    expect(cleared.text).toContain("    - area::infra\ncreated_at:");
  });

  it("adds a missing key where beans would put it", () => {
    const r = editBeanText(NO_PRIORITY, { priority: "high" }, NOW);
    if (!r.ok) throw new Error(r.error);
    expect(r.text).toContain("type: task\npriority: high\ntags:\n");
    const linked = editBeanText(WF107, { blockedBy: ["wf-02yw"] }, NOW);
    if (!linked.ok) throw new Error(linked.error);
    expect(linked.text).toContain("    - 'effort::M'\nblocked_by:\n    - wf-02yw\ncreated_at:");
  });

  it("quotes a title only when YAML needs it, and replaces an edited body", () => {
    const r = editBeanText(WF107, { title: "fix: it's: tricky", body: "New body.\r\n\r\n" }, NOW);
    if (!r.ok) throw new Error(r.error);
    expect(r.text).toContain(`title: "fix: it's: tricky"\n`);
    expect(r.text.endsWith("---\n\nNew body.\n")).toBe(true);
    expect(parseBean(".beans/x.md", r.text)!.title).toBe("fix: it's: tricky");
  });

  it("says when nothing changed", () => {
    expect(editBeanText(WF107, { priority: "normal", status: "todo", tags: ["area::auth", "effort::M"] }, NOW)).toEqual({ ok: false, error: "nothing changed" });
    expect(editBeanText(WF107, { body: "## Problem\n\npriority: low is not front matter, and neither is\nstatus: draft\n\n\n" }, NOW).ok).toBe(false);
  });
});

describe("new beans", () => {
  it("names the file the way beans does (wayfinder's wf-107 has exactly this name)", () => {
    expect(beanFileName("wf-107", "feat(auth): renew management sessions silently before they expire (design 06 §6.4)")).toBe(
      "wf-107--featauth-renew-management-sessions-silently.md",
    );
    expect(beanFileName("wf-ab12", "!!!")).toBe("wf-ab12--bean.md");
  });

  it("writes every field beans writes, and reads back as itself", () => {
    const text = newBeanText("wf-ab12", { title: "fix: a thing", type: "bug", tags: ["area::ui"], body: "Steps." }, NOW);
    expect(text).toBe(
      "---\n# wf-ab12\ntitle: 'fix: a thing'\nstatus: todo\ntype: bug\npriority: normal\ntags:\n    - area::ui\ncreated_at: 2026-12-19T18:30:05Z\nupdated_at: 2026-12-19T18:30:05Z\n---\n\nSteps.\n",
    );
    expect(parseBean(".beans/wf-ab12--fix.md", text)).toMatchObject({ id: "wf-ab12", title: "fix: a thing", type: "bug", body: "Steps.\n" });
  });
});

describe("planBeanChanges", () => {
  let n = 0;
  const input = (edits: unknown): PlanInput => ({
    settings: { dir: ".beans", prefix: "wf-", idLength: 4 },
    beans: BEANS,
    readFile: read,
    edits,
    now: NOW,
    randomChar: () => "abcd"[n++ % 4]!,
  });

  it("turns edits and new beans into files", () => {
    n = 0;
    const r = planBeanChanges(input([{ id: "wf-107", status: "in-progress" }, { title: "feat: a new idea", blockedBy: ["wf-107"] }]));
    if (!r.ok) throw new Error(r.errors.join("; "));
    expect(r.beans.map((b) => [b.id, b.isNew, b.file.path, b.file.kind])).toEqual([
      ["wf-107", false, ".beans/wf-107--featauth-renew.md", "update"],
      ["wf-abcd", true, ".beans/wf-abcd--feat-a-new-idea.md", "create"],
    ]);
    expect(r.beans[1]!.file.after).toContain("blocked_by:\n    - wf-107\n");
  });

  it("never reuses an id, and gives up rather than loop when none is free", () => {
    const chars = "abcdabcdbbbb";
    let k = 0;
    const taken = [...BEANS, { ...BEANS[0]!, id: "wf-abcd" }];
    const r = planBeanChanges({ ...input([{ title: "x" }]), beans: taken, randomChar: () => chars[k++ % chars.length]! });
    if (!r.ok) throw new Error(r.errors.join("; "));
    expect(r.beans[0]!.id).toBe("wf-bbbb");
    expect(planBeanChanges({ ...input([{ title: "x" }]), beans: taken, randomChar: () => "abcd"[k++ % 4]! })).toEqual({
      ok: false,
      errors: ["new bean 1: no free id found"],
    });
  });

  it("refuses the whole batch, listing every problem", () => {
    const r = planBeanChanges(
      input([
        { id: "wf-nope", status: "todo" },
        { id: "wf-107", status: "todo" },
        { id: "wf-02yw", blockedBy: ["wf-02yw", "wf-gone"] },
        { id: "wf-02yw", status: "todo" },
        { status: "todo" },
      ]),
    );
    expect(r).toEqual({
      ok: false,
      errors: [
        "wf-nope: no such bean at the ref",
        "wf-107: nothing changed",
        "wf-02yw: blocked by wf-gone, which does not exist",
        "wf-02yw: cannot block itself",
        "wf-02yw: changed twice",
        "new bean 5: a new bean needs a title",
      ],
    });
  });

  it("refuses values beans does not know, and anything that is not a list of edits", () => {
    expect(planBeanChanges(input([{ id: "wf-107", priority: "urgent" }])).ok).toBe(false);
    expect(planBeanChanges(input([{ id: "wf-107", title: "two\nlines" }])).ok).toBe(false);
    expect(planBeanChanges(input([{ id: "wf-107", tags: ["a b"] }])).ok).toBe(false);
    expect(planBeanChanges(input([{ id: "wf-107", path: "../../etc/passwd" }])).ok).toBe(false);
    expect(planBeanChanges(input([])).ok).toBe(false);
    expect(planBeanChanges(input("nope")).ok).toBe(false);
  });
});

describe("beansProposal", () => {
  const plan = (edits: unknown) => {
    const r = planBeanChanges({ settings: { dir: ".beans", prefix: "wf-", idLength: 4 }, beans: BEANS, readFile: read, edits, now: NOW, randomChar: () => "z" });
    if (!r.ok) throw new Error(r.errors.join("; "));
    return beansProposal({ repo: "acme/app", base: "main", beans: BEANS, planned: r.beans, now: NOW });
  };

  it("titles one move by where it moved", () => {
    const p = plan([{ id: "wf-107", priority: "high", status: "in-progress" }]);
    expect(p.title).toBe("chore(beans): move wf-107 to high priority, in progress");
    expect(p.branch).toBe("crew-beans/wf-107-20261219-183005");
    expect(beanBranch("x", NOW)).toBe("crew-beans/x-20261219-183005");
    expect(p.body).toContain("  - priority: normal → high");
    expect(proposalProblems(cfg(), p)).toEqual([]);
  });

  it("titles other single changes plainly, and a batch by its counts", () => {
    expect(plan([{ id: "wf-107", body: "x" }]).title).toBe("chore(beans): update wf-107");
    expect(plan([{ title: "feat: y" }]).title).toBe("chore(beans): add wf-zzzz");
    const batch = plan([{ id: "wf-107", status: "draft" }, { id: "wf-02yw", priority: "low" }, { title: "feat: y" }]);
    expect(batch.title).toBe("chore(beans): add 1, update 2 beans");
    expect(batch.branch).toBe("crew-beans/3-beans-20261219-183005");
    expect(batch.files.map((f) => f.kind)).toEqual(["update", "update", "create"]);
    expect(batch.body).toMatch(/through the crew dashboard/);
  });
});
