import { describe, expect, it } from "vitest";
import { beanWork, claimedBeans, shownWork, type BeanWork, type RawWorkPull } from "../../src/dashboard/beanwork.js";
import { baseDoc, cfg } from "../fixtures.js";

const doc = baseDoc();
doc.agentLogins = ["crew-app[bot]"];
const c = cfg(doc);

function pull(over: Partial<RawWorkPull>): RawWorkPull {
  return { number: 7, title: "fix: x", html_url: "https://github.com/acme/app/pull/7", draft: false, body: "Part of wf-1.", user: { login: "alice" }, ...over };
}

describe("claimedBeans", () => {
  it("reads both phrases however agents format them", () => {
    for (const [body, ids] of [
      ["Completes wf-0gqn.", ["wf-0gqn"]],
      ["🤖 **routing**: Completes wf-d4op. More.", ["wf-d4op"]],
      ["Part of wf-65, and step 2 of design 40.", ["wf-65", "step"]],
      ["So this is **Part of wf-k9ff**. Open.", ["wf-k9ff"]],
      ["- Completes **wf-197**.", ["wf-197"]],
      ["Completes `wf-u0sa` and `wf-nhmy`.", ["wf-u0sa", "wf-nhmy"]],
      ["Completes: wf-1, wf-2, and wf-3", ["wf-1", "wf-2", "wf-3"]],
      ["Completes [wf-1](https://x.test/a) & wf-2 (filed here)", ["wf-1", "wf-2"]],
      ["Part of wf-1.\n\nCompletes wf-2; files wf-3.", ["wf-1", "wf-2"]],
    ] as const) {
      expect(claimedBeans(body), body).toEqual(ids);
    }
  });

  it("skips beans a PR only mentions, files, denies or comments out", () => {
    for (const body of ["Files `wf-g4me`.", "Same schedule (bug wf-k9ff).", "`wf-68te` stays as it is.", "This is not part of wf-9.", "<!-- Part of wf-9 -->", "Completes\n\nwf-9"]) {
      expect(claimedBeans(body), body).toEqual([]);
    }
  });
});

describe("beanWork", () => {
  it("takes humans' and agents' PRs on any branch, drafts included", () => {
    const work = beanWork(c, "acme/app", [pull({}), pull({ number: 8, draft: true, user: { login: "crew-app[bot]" } })]);
    expect(work.map((w) => [w.number, w.draft, w.beans])).toEqual([
      [7, false, ["wf-1"]],
      [8, true, ["wf-1"]],
    ]);
  });

  it("ignores strangers' PRs and PRs that claim nothing", () => {
    expect(beanWork(c, "acme/app", [pull({ user: { login: "mallory" } }), pull({ user: null }), pull({ body: null })])).toEqual([]);
  });
});

describe("shownWork", () => {
  const work: BeanWork[] = beanWork(c, "acme/app", [pull({ number: 9 }), pull({ number: 7 })]);
  const status = (id: string, s: string, w: readonly BeanWork[] | undefined = work) => shownWork({ id, status: s }, w).shownStatus;

  it("shows an open bean with a PR as in progress, with its PRs", () => {
    expect(status("wf-1", "todo")).toBe("in-progress");
    expect(status("wf-1", "draft")).toBe("in-progress");
    expect(shownWork({ id: "wf-1", status: "todo" }, work).prs.map((p) => p.number)).toEqual([7, 9]);
  });

  it("matches whole ids", () => {
    expect(status("wf-10", "todo")).toBe("todo");
    expect(status("wf", "todo")).toBe("todo");
  });

  it("does not believe a stored in-progress with no PR", () => {
    expect(status("wf-2", "in-progress")).toBe("todo");
  });

  it("leaves finished beans finished", () => {
    expect(status("wf-1", "completed")).toBe("completed");
    expect(status("wf-1", "scrapped")).toBe("scrapped");
  });

  it("falls back to the stored status when GitHub could not be read", () => {
    expect(shownWork({ id: "wf-2", status: "in-progress" }, undefined)).toEqual({ shownStatus: "in-progress", prs: [] });
  });
});
