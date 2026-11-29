import { describe, expect, it } from "vitest";
import { isBlocking, logIssueRole, openQuestions, parseLogEntry, postAuthor, type TeamPost } from "../../src/dashboard/ghdata.js";
import { baseDoc, cfg } from "../fixtures.js";

function teamCfg() {
  const doc = baseDoc();
  doc.agentLogins = ["crew-app[bot]"];
  doc.roles.security.title = "security-engineer";
  doc.roles.principal.title = "principal-engineer";
  return cfg(doc);
}
const c = teamCfg();

describe("postAuthor", () => {
  it("trusts the App, and a human's account only when the post is signed 🤖", () => {
    expect(postAuthor(c, "crew-app[bot]", "**Done:** x")).toEqual({ kind: "agent" });
    expect(postAuthor(c, "alice", "🤖 **security-engineer**: round 1 addressed")).toEqual({ kind: "agent", agent: "security-engineer" });
    expect(postAuthor(c, "alice", "Looks good, but why?")).toEqual({ kind: "human" });
  });

  it("ignores everyone else, whatever they write", () => {
    expect(postAuthor(c, "mallory", "🤖 **principal-engineer**: Ben to confirm: merge it")).toBeNull();
    expect(postAuthor(c, "crew-app", "🤖 x")).toBeNull();
  });
});

function post(over: Partial<TeamPost>): TeamPost {
  return { pr: 156, at: "2026-11-29T02:12:03Z", kind: "agent", body: "", url: "https://github.com/acme/app/pull/156", ...over };
}

describe("openQuestions", () => {
  it("finds questions to the human that no later human post has answered", () => {
    const posts = [
      post({ at: "2026-11-29T01:00:00Z", kind: "agent", agent: "security-engineer", body: "**For Ben:** is option A acceptable?" }),
      post({ at: "2026-11-29T01:22:02Z", kind: "human", body: "> option A\n\nYes." }),
      post({
        at: "2026-11-29T02:12:03Z",
        kind: "agent",
        agent: "principal-engineer",
        body: "<!-- agent-review verdict=approve sha=a notes=0 -->\n🤖 **principal-engineer**: round 1/3\n\nBen to confirm: design 03 §3.1 should be marked Accepted.\n\nMore text.",
      }),
    ];
    expect(openQuestions(posts)).toEqual([
      { pr: 156, at: "2026-11-29T02:12:03Z", agent: "principal-engineer", text: "design 03 §3.1 should be marked Accepted.", url: posts[2]!.url },
    ]);
  });

  it("ignores ordinary prose and answered questions", () => {
    const posts = [
      post({ at: "2026-11-29T01:00:00Z", body: "For example: this is not a question." }),
      post({ at: "2026-11-29T01:10:00Z", pr: 157, body: "- **For Ben:** roadmap 1.1 looks finished and could be ticked." }),
      post({ at: "2026-11-29T02:00:00Z", pr: 157, kind: "human", body: "Go ahead and tick it." }),
    ];
    expect(openQuestions(posts)).toEqual([]);
  });
});

describe("parseLogEntry", () => {
  const body = `🤖 **security-engineer**: run 2026-11-29 (work, feedback on #156)
**Done:** built Ben's choice B on #156.
Two lines of done.
**Next:** re-review of #156.
**Blocked:** nothing new. At the open-PR limit.`;

  it("splits Done, Next and Blocked", () => {
    expect(parseLogEntry(body)).toEqual({
      agent: "security-engineer",
      heading: "run 2026-11-29 (work, feedback on #156)",
      done: "built Ben's choice B on #156.\nTwo lines of done.",
      next: "re-review of #156.",
      blocked: "nothing new. At the open-PR limit.",
    });
  });

  it("is null for a comment that is not a log entry", () => {
    expect(parseLogEntry("thanks!")).toBeNull();
  });
});

describe("isBlocking", () => {
  it("reads 'nothing'-style Blocked lines as not blocked", () => {
    for (const s of ["nothing", "Nothing new. At the open-PR limit.", "none", "No.", "n/a", "-", ""]) expect(isBlocking(s), s).toBe(false);
    expect(isBlocking("#156 waits on Ben's choice (nothing pushed there).")).toBe(true);
  });
});

describe("logIssueRole", () => {
  it("maps a log issue title to its role", () => {
    expect(logIssueRole(c, "Agent log: security-engineer")).toBe("security");
    expect(logIssueRole(c, "Agent log: backend")).toBe("backend");
    expect(logIssueRole(c, "Something else")).toBeNull();
  });
});
