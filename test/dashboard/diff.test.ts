import { describe, expect, it } from "vitest";
import { diffLines, unifiedDiff } from "../../src/dashboard/diff.js";

describe("diffLines", () => {
  it("marks every line equal for equal texts", () => {
    expect(diffLines("a\nb\n", "a\nb\n")).toEqual([
      { op: " ", text: "a" },
      { op: " ", text: "b" },
    ]);
  });

  it("finds a changed line in the middle", () => {
    expect(diffLines("a\nb\nc\n", "a\nB\nc\n")).toEqual([
      { op: " ", text: "a" },
      { op: "-", text: "b" },
      { op: "+", text: "B" },
      { op: " ", text: "c" },
    ]);
  });

  it("handles insertions and deletions at the ends", () => {
    expect(diffLines("b\n", "a\nb\nc\n").map((l) => l.op + l.text)).toEqual(["+a", " b", "+c"]);
    expect(diffLines("a\nb\nc\n", "b\n").map((l) => l.op + l.text)).toEqual(["-a", " b", "-c"]);
  });

  it("treats empty text as no lines", () => {
    expect(diffLines("", "x\n")).toEqual([{ op: "+", text: "x" }]);
  });
});

describe("unifiedDiff", () => {
  it("is empty for equal texts", () => {
    expect(unifiedDiff("f", "a\n", "a\n")).toBe("");
  });

  it("writes headers and one hunk with context", () => {
    const before = ["1", "2", "3", "4", "5", "6", "7", "8"].join("\n") + "\n";
    const after = before.replace("5\n", "five\n");
    expect(unifiedDiff("p.md", before, after, 2)).toBe(
      ["--- a/p.md", "+++ b/p.md", "@@ -3,5 +3,5 @@", " 3", " 4", "-5", "+five", " 6", " 7", ""].join("\n"),
    );
  });

  it("splits distant changes into separate hunks", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `l${i + 1}`);
    const before = lines.join("\n") + "\n";
    const after = before.replace("l2\n", "L2\n").replace("l28\n", "L28\n");
    const d = unifiedDiff("x", before, after, 1);
    expect(d.match(/^@@/gm)).toHaveLength(2);
    expect(d).toContain("@@ -1,3 +1,3 @@");
    expect(d).toContain("@@ -27,3 +27,3 @@");
  });

  it("diffs a new file against /dev/null", () => {
    expect(unifiedDiff("n.md", null, "a\nb\n")).toBe(["--- /dev/null", "+++ b/n.md", "@@ -0,0 +1,2 @@", "+a", "+b", ""].join("\n"));
  });
});
