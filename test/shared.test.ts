import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { linkShared } from "../src/shared.js";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "crew-shared-"));
  const shared = join(root, "state", "shared");
  const wt = (role: string) => {
    const dir = join(root, `wt-${role}`);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  return { root, shared, wt };
}

const file = (path: string, text = "x") => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

describe("linkShared", () => {
  it("links a missing path to a new shared dir", () => {
    const { shared, wt } = setup();
    const w = wt("ml");
    expect(linkShared(w, shared, ["target"])).toEqual([{ path: "target", action: "linked" }]);
    expect(lstatSync(join(w, "target")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(w, "target"))).toBe(join(shared, "target"));
    expect(existsSync(join(shared, "target"))).toBe(true);
  });

  it("adopts the first real dir it finds, keeping its contents", () => {
    const { shared, wt } = setup();
    const w = wt("routing");
    file(join(w, "target/debug/deps/libbatman.rlib"), "built");
    expect(linkShared(w, shared, ["target"])).toEqual([{ path: "target", action: "adopted" }]);
    expect(readFileSync(join(shared, "target/debug/deps/libbatman.rlib"), "utf8")).toBe("built");
    expect(readFileSync(join(w, "target/debug/deps/libbatman.rlib"), "utf8")).toBe("built");
  });

  it("replaces a later worktree's own copy once the shared dir exists", () => {
    const { shared, wt } = setup();
    const a = wt("routing");
    const b = wt("security");
    file(join(a, "target/debug/deps/a.rlib"));
    file(join(b, "target/debug/deps/b.rlib"));
    linkShared(a, shared, ["target"]);
    expect(linkShared(b, shared, ["target"])).toEqual([{ path: "target", action: "replaced" }]);
    expect(existsSync(join(b, "target/debug/deps/a.rlib"))).toBe(true);
    expect(existsSync(join(shared, "target/debug/deps/b.rlib"))).toBe(false);
  });

  it("leaves a correct link alone, and repoints a wrong one", () => {
    const { root, shared, wt } = setup();
    const w = wt("ml");
    linkShared(w, shared, ["target"]);
    expect(linkShared(w, shared, ["target"])).toEqual([{ path: "target", action: "ok" }]);
    const v = wt("firmware");
    mkdirSync(join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), join(v, "target"));
    expect(linkShared(v, shared, ["target"])).toEqual([{ path: "target", action: "linked" }]);
    expect(readlinkSync(join(v, "target"))).toBe(join(shared, "target"));
    expect(existsSync(join(root, "elsewhere"))).toBe(true);
  });

  it("links nested paths, and refuses one that leaves the worktree", () => {
    const { shared, wt } = setup();
    const w = wt("ml");
    expect(linkShared(w, shared, ["sim/.cache"])).toEqual([{ path: "sim/.cache", action: "linked" }]);
    expect(lstatSync(join(w, "sim/.cache")).isSymbolicLink()).toBe(true);
    expect(() => linkShared(w, shared, ["../x"])).toThrow();
    expect(() => linkShared(w, shared, ["/etc"])).toThrow();
  });
});
