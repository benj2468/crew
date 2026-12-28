import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { beansAt } from "../src/runner.js";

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
