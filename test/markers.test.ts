import { describe, expect, it } from "vitest";
import { cycleCounts, parseMarkers, type ReviewPost } from "../src/markers.js";

const TAGS = ["crew-review", "agent-review"];

describe("parseMarkers", () => {
  it("parses a full marker", () => {
    expect(parseMarkers("<!-- crew-review verdict=approve sha=abc123 notes=2 next=restart -->\nLGTM", TAGS)).toEqual([
      { verdict: "approve", sha: "abc123", notes: 2, next: "restart" },
    ]);
  });

  it("defaults notes to 0 and leaves next unset", () => {
    expect(parseMarkers("<!-- crew-review verdict=changes sha=f00 -->", TAGS)).toEqual([
      { verdict: "changes", sha: "f00", notes: 0 },
    ]);
  });

  it("reads wayfinder's next=ben as next=human", () => {
    expect(parseMarkers("<!-- agent-review verdict=changes sha=f00 next=ben -->", TAGS)[0]?.next).toBe("human");
  });

  it("ignores other tags and malformed markers", () => {
    const body = [
      "<!-- other-review verdict=approve sha=abc -->",
      "<!-- crew-review verdict=maybe sha=abc -->",
      "<!-- crew-review verdict=approve sha=XYZ -->",
      "<!-- crew-review verdict=approve sha=abc -->",
    ].join("\n");
    expect(parseMarkers(body, TAGS)).toEqual([{ verdict: "approve", sha: "abc", notes: 0 }]);
  });

  it("finds nothing in a plain comment", () => {
    expect(parseMarkers("just a comment", TAGS)).toEqual([]);
  });
});

function post(at: string, marker: string): ReviewPost {
  return { submittedAt: at, body: `<!-- crew-review ${marker} -->\n…` };
}

describe("cycleCounts", () => {
  it("counts every marker when the PR was never handed back", () => {
    const posts = [post("2026-11-01T00:00:00Z", "verdict=changes sha=a"), post("2026-11-02T00:00:00Z", "verdict=changes sha=b")];
    expect(cycleCounts(posts, null, TAGS)).toEqual({ rounds: 2, restarts: 0 });
  });

  it("counts only markers strictly after the last hand-back", () => {
    const posts = [
      post("2026-11-01T00:00:00Z", "verdict=changes sha=a"),
      post("2026-11-02T00:00:00Z", "verdict=changes sha=b"),
      post("2026-11-04T00:00:00Z", "verdict=approve sha=c"),
    ];
    expect(cycleCounts(posts, "2026-11-02T00:00:00Z", TAGS)).toEqual({ rounds: 1, restarts: 0 });
  });

  it("resets rounds at a restart and counts the restart", () => {
    const posts = [
      post("2026-11-01T00:00:00Z", "verdict=changes sha=a"),
      post("2026-11-02T00:00:00Z", "verdict=changes sha=b"),
      post("2026-11-03T00:00:00Z", "verdict=changes sha=c next=restart"),
      post("2026-11-04T00:00:00Z", "verdict=changes sha=d"),
    ];
    expect(cycleCounts(posts, null, TAGS)).toEqual({ rounds: 1, restarts: 1 });
  });

  it("ignores posts without a marker", () => {
    expect(cycleCounts([{ submittedAt: "2026-11-01T00:00:00Z", body: "nit: typo" }], null, TAGS)).toEqual({
      rounds: 0,
      restarts: 0,
    });
  });
});
