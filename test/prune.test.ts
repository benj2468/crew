import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { expandDirGlob, pruneCaches, removeUnderLock } from "../src/prune.js";
import { baseDoc, cfg } from "./fixtures.js";

function tree(paths: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "crew-prune-"));
  for (const p of paths) {
    mkdirSync(join(root, p), { recursive: true });
    writeFileSync(join(root, p, "f"), "x");
  }
  return root;
}

describe("expandDirGlob", () => {
  it("matches * per path segment, directories only, sorted", () => {
    const root = tree(["target/debug/incremental", "target/release/incremental", "target/debug/deps", "bins/a/target/x/debug/incremental"]);
    writeFileSync(join(root, "target", "notadir"), "x");
    expect(expandDirGlob(root, "target/*/incremental")).toEqual([
      join(root, "target/debug/incremental"),
      join(root, "target/release/incremental"),
    ]);
    expect(expandDirGlob(root, "bins/*/target/*/*/incremental")).toEqual([join(root, "bins/a/target/x/debug/incremental")]);
    expect(expandDirGlob(root, "nothing/*")).toEqual([]);
  });

  it("never leaves the root", () => {
    const root = tree(["a"]);
    expect(() => expandDirGlob(root, "../*")).toThrow();
    expect(() => expandDirGlob(root, "/etc")).toThrow();
  });
});

describe("pruneCaches", () => {
  const doc = baseDoc();
  doc.env = { prune: { belowGb: 15, dirs: ["target/*/incremental"] } };
  const c = cfg(doc);

  it("removes the matching dirs in every role's worktree and lists them", () => {
    const root = tree(["wt-backend/target/debug/incremental", "wt-backend/target/debug/deps", "wt-principal/target/debug/incremental"]);
    const removed = pruneCaches(c, join(root, "wt-{role}"));
    expect(removed.sort()).toEqual([
      join(root, "wt-backend/target/debug/incremental"),
      join(root, "wt-principal/target/debug/incremental"),
    ]);
    expect(existsSync(join(root, "wt-backend/target/debug/deps"))).toBe(true);
    expect(existsSync(join(root, "wt-backend/target/debug/incremental"))).toBe(false);
  });

  it("prunes the shared build dirs once, not through each worktree's link", () => {
    const root = tree(["state/shared/target/debug/incremental", "state/shared/target/debug/deps", "wt-backend"]);
    const removed = pruneCaches(c, join(root, "wt-{role}"), join(root, "state/shared"));
    expect(removed).toEqual([join(root, "state/shared/target/debug/incremental")]);
    expect(existsSync(join(root, "state/shared/target/debug/deps"))).toBe(true);
  });

  it("prunes a ~/ glob once, in the home dir, never in a worktree", () => {
    const root = tree(["home/.cache/uv", "home/.cache/pip", "wt-backend/.cache/uv"]);
    const d = baseDoc();
    d.env = { prune: { belowGb: 15, dirs: ["~/.cache/uv"] } };
    expect(pruneCaches(cfg(d), join(root, "wt-{role}"), undefined, join(root, "home"))).toEqual([join(root, "home/.cache/uv")]);
    expect(existsSync(join(root, "home/.cache/pip"))).toBe(true);
    expect(existsSync(join(root, "wt-backend/.cache/uv"))).toBe(true);
    d.env = { prune: { belowGb: 15, dirs: ["~/../etc"] } };
    expect(() => pruneCaches(cfg(d), join(root, "wt-{role}"), undefined, join(root, "home"))).toThrow();
  });

  it("skips roles with no worktree yet, and does nothing without a prune config", () => {
    const root = tree(["wt-backend/target/debug/incremental"]);
    expect(pruneCaches(cfg(), join(root, "wt-{role}"))).toEqual([]);
    expect(existsSync(join(root, "wt-backend/target/debug/incremental"))).toBe(true);
    expect(pruneCaches(c, join(root, "nowhere-{role}"))).toEqual([]);
  });
});

describe("removeUnderLock", () => {
  it("leaves the dirs while a run holds the lock, and removes them once it is free", async () => {
    const root = tree(["target/debug", "src"]);
    const lock = join(root, "lock");
    const holder = spawn("flock", [lock, "sh", "-c", "echo held; read _"], { stdio: ["pipe", "pipe", "inherit"] });
    await once(holder.stdout, "data");
    expect(removeUnderLock(lock, [join(root, "target/debug")])).toBe(false);
    expect(existsSync(join(root, "target/debug/f"))).toBe(true);
    holder.stdin.end("\n");
    await once(holder, "exit");
    expect(removeUnderLock(lock, [join(root, "target/debug")])).toBe(true);
    expect(existsSync(join(root, "target/debug"))).toBe(false);
    expect(existsSync(join(root, "src/f"))).toBe(true);
  });
});
