import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TOKEN_REFRESH_MS, beansAt, keepTokenFresh, salvageWorktree, sessionModel } from "../src/runner.js";

let dir: string;
const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "pipe" });
const commit = () => {
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "x");
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "crew-beans-"));
  git("init", "-q");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("beansAt", () => {
  it("is null for a project with no .beans.yml, whose backlog is its issues", () => {
    commit();
    expect(beansAt(dir, "HEAD")).toBeNull();
  });

  it("reads the committed beans from the configured directory, not the working tree", () => {
    writeFileSync(join(dir, ".beans.yml"), "beans:\n  path: backlog\n");
    mkdirSync(join(dir, "backlog"));
    writeFileSync(join(dir, "backlog", "wf-1--x.md"), "---\n# wf-1\ntitle: merged\n---\n");
    commit();
    writeFileSync(join(dir, "backlog", "wf-2--y.md"), "---\n# wf-2\ntitle: uncommitted\n---\n");
    expect(beansAt(dir, "HEAD")?.map((b) => b.id)).toEqual(["wf-1"]);
  });
});

describe("salvageWorktree", () => {
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } as Record<string, string>;
  const o = (base: string) => ({ base, prefix: "agent/ml/", stamp: "s1", message: "wip: ml", env });
  let remote: string;
  let base: string;
  const remoteHas = (branch: string) => execFileSync("git", ["-C", remote, "rev-parse", branch], { encoding: "utf8" }).trim();

  beforeEach(() => {
    commit();
    base = git("rev-parse", "HEAD").toString().trim();
    remote = mkdtempSync(join(tmpdir(), "crew-remote-"));
    execFileSync("git", ["init", "-q", "--bare", remote]);
    git("remote", "add", "origin", remote);
  });
  afterEach(() => rmSync(remote, { recursive: true, force: true }));

  it("pushes nothing when nothing is past the base", () => {
    expect(salvageWorktree(dir, o(base))).toBeNull();
  });

  it("commits what is uncommitted and pushes it to the role's branch checked out", () => {
    git("switch", "-q", "-c", "agent/ml/fields");
    commit();
    writeFileSync(join(dir, "a.py"), "x\n");
    const pushed = salvageWorktree(dir, o(base));
    expect(pushed?.branch).toBe("agent/ml/fields");
    expect(remoteHas("agent/ml/fields")).toBe(pushed?.sha);
    expect(git("log", "-1", "--format=%s").toString().trim()).toBe("wip: ml");
  });

  it("pushes a detached head, or a branch the remote refuses, to a wip branch of the role's", () => {
    commit();
    expect(salvageWorktree(dir, o(base))?.branch).toBe("agent/ml/wip-s1");
    git("switch", "-q", "-c", "agent/ml/fields", base);
    commit();
    git("push", "-q", "origin", "HEAD:refs/heads/agent/ml/fields");
    git("reset", "-q", "--hard", base);
    writeFileSync(join(dir, "b.py"), "y\n");
    commit();
    expect(salvageWorktree(dir, { ...o(base), stamp: "s2" })?.branch).toBe("agent/ml/wip-s2");
  });
});

describe("sessionModel", () => {
  const reviewer = { kind: "reviewer" as const, prompt: "p", model: "fable", reReviewModel: "opus" };
  const pr = { number: 1, branch: "b" } as never;
  const review = (round: number, gates: string[] = []) =>
    ({ mode: "review", pr, author: "a", round, restarts: 0, head: "h", gates }) as const;

  it("uses reReviewModel only for an ungated review past round 1", () => {
    expect(sessionModel(reviewer, review(1))).toBe("fable");
    expect(sessionModel(reviewer, review(2))).toBe("opus");
    expect(sessionModel(reviewer, review(2, ["keys"]))).toBe("fable");
    expect(sessionModel(reviewer, { mode: "sweep" })).toBe("fable");
    expect(sessionModel({ ...reviewer, reReviewModel: undefined }, review(3))).toBe("fable");
  });
});

describe("keepTokenFresh", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "crew-token-"));
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes the token now, refreshes it on a timer, and keeps the last good one when a refresh fails", async () => {
    vi.useFakeTimers();
    const file = join(dir, "token");
    const tokens = ["t1", "boom", "t3"];
    const logs: string[] = [];
    const timer = await keepTokenFresh(file, async () => {
      const t = tokens.shift()!;
      if (t === "boom") throw new Error("GitHub said no");
      return t;
    }, (m) => logs.push(m));
    expect(readFileSync(file, "utf8")).toBe("t1\n");
    await vi.advanceTimersByTimeAsync(TOKEN_REFRESH_MS);
    expect(readFileSync(file, "utf8")).toBe("t1\n");
    expect(logs).toEqual(["warn: App token refresh failed, retrying: GitHub said no"]);
    await vi.advanceTimersByTimeAsync(TOKEN_REFRESH_MS);
    expect(readFileSync(file, "utf8")).toBe("t3\n");
    clearInterval(timer);
  });

  it("fails the run when the first token cannot be had", async () => {
    await expect(keepTokenFresh(join(dir, "token"), async () => "", () => {})).rejects.toThrow("printed nothing");
  });
});
