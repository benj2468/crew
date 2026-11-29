import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GitRef } from "../../src/dashboard/project.js";

let dir: string;
const git = (...args: string[]) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
  });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "crew-ref-"));
  git("init", "-q", "-b", "main");
  mkdirSync(join(dir, "agents"));
  writeFileSync(join(dir, "crew.yaml"), "committed\n");
  writeFileSync(join(dir, "agents", "a.md"), "prompt\n");
  git("add", ".");
  git("commit", "-q", "-m", "first");
  // A working tree that differs from the ref, as an agent's edits would.
  writeFileSync(join(dir, "crew.yaml"), "uncommitted edit\n");
  writeFileSync(join(dir, "agents", "new.md"), "untracked\n");
  git("checkout", "-q", "-b", "feature");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("GitRef", () => {
  it("falls back to HEAD when there is no origin", () => {
    expect(GitRef.defaultRef(dir)).toBe("HEAD");
  });

  it("reads files at the ref, not the working tree", () => {
    const r = new GitRef(dir, "main");
    expect(r.readFile("crew.yaml")).toBe("committed\n");
    expect(r.readFile("agents/new.md")).toBeNull();
    expect(r.readFile("nope.md")).toBeNull();
  });

  it("lists the ref's tree", () => {
    expect(new GitRef(dir, "main").files("acme/app")).toEqual([
      { repo: "acme/app", path: "agents/a.md" },
      { repo: "acme/app", path: "crew.yaml" },
    ]);
  });

  it("describes the ref", () => {
    const info = new GitRef(dir, "main").info();
    expect(info).toMatchObject({ ref: "main", branch: "main", subject: "first" });
    expect(info.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(Number.isNaN(Date.parse(info.date))).toBe(false);
  });

  it("names the branch of a remote-tracking ref without its remote", () => {
    git("update-ref", "refs/remotes/origin/main", "main");
    expect(GitRef.defaultRef(dir)).toBe("origin/main");
    expect(new GitRef(dir, "origin/main").info().branch).toBe("main");
  });

  it("refuses paths that are not plain repo paths", () => {
    const r = new GitRef(dir, "main");
    expect(r.readFile("../x")).toBeNull();
    expect(r.readFile("/etc/passwd")).toBeNull();
    expect(r.readFile("main:crew.yaml")).toBeNull();
  });
});
