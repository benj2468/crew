import { describe, expect, it } from "vitest";
import { cycleCounts, parseMarker, type ReviewPost } from "../src/markers.js";

const TAGS = ["crew-review", "agent-review"];

describe("parseMarker", () => {
  it("parses a full marker on the first line", () => {
    expect(parseMarker("<!-- crew-review verdict=approve sha=abc123 notes=2 next=restart -->\nLGTM", TAGS)).toEqual({
      verdict: "approve",
      sha: "abc123",
      notes: 2,
      peers: [],
      outOfLane: false,
      next: "restart",
    });
  });

  it("defaults notes to 0 and leaves next unset", () => {
    expect(parseMarker("<!-- crew-review verdict=changes sha=f00 -->", TAGS)).toEqual({
      verdict: "changes",
      sha: "f00",
      notes: 0,
      peers: [],
      outOfLane: false,
    });
  });

  it("reads the peers a verdict asks for, between notes and next", () => {
    expect(parseMarker("<!-- crew-review verdict=approve sha=abc notes=1 peers=hil,security next=human -->", TAGS)).toEqual({
      verdict: "approve",
      sha: "abc",
      notes: 1,
      peers: ["hil", "security"],
      outOfLane: false,
      next: "human",
    });
    expect(parseMarker("<!-- crew-review verdict=changes sha=abc peers=hil -->", TAGS)?.peers).toEqual(["hil"]);
  });

  it("reads the reviewer's lane judgement, between peers and next", () => {
    expect(parseMarker("<!-- crew-review verdict=approve sha=abc peers=hil lane=out next=human -->", TAGS)).toEqual({
      verdict: "approve",
      sha: "abc",
      notes: 0,
      peers: ["hil"],
      outOfLane: true,
      next: "human",
    });
    expect(parseMarker("<!-- crew-review verdict=approve sha=abc lane=out -->", TAGS)?.outOfLane).toBe(true);
    expect(parseMarker("<!-- crew-review verdict=approve sha=abc lane=in -->", TAGS)?.outOfLane).toBe(false);
    for (const line of [
      "<!-- crew-review verdict=approve sha=abc lane=maybe -->",
      "<!-- crew-review verdict=approve sha=abc lane=out peers=hil -->",
      "<!-- crew-review verdict=approve sha=abc next=human lane=out -->",
    ]) {
      expect(parseMarker(line, TAGS)).toBeNull();
    }
  });

  it("rejects a malformed peers list, or one out of place", () => {
    for (const line of [
      "<!-- crew-review verdict=approve sha=abc peers= -->",
      "<!-- crew-review verdict=approve sha=abc peers=hil, -->",
      "<!-- crew-review verdict=approve sha=abc peers=Hil -->",
      "<!-- crew-review verdict=approve sha=abc next=human peers=hil -->",
      "<!-- crew-review verdict=approve sha=abc peers=hil notes=1 -->",
    ]) {
      expect(parseMarker(line, TAGS)).toBeNull();
    }
  });

  it("reads a reject verdict", () => {
    expect(parseMarker("<!-- crew-review verdict=reject sha=abc -->\nnot needed", TAGS)).toEqual({
      verdict: "reject",
      sha: "abc",
      notes: 0,
      peers: [],
      outOfLane: false,
    });
  });

  it("reads wayfinder's next=ben as next=human", () => {
    expect(parseMarker("<!-- agent-review verdict=changes sha=f00 next=ben -->", TAGS)?.next).toBe("human");
  });

  it("tolerates trailing whitespace and a CRLF line end", () => {
    expect(parseMarker("<!-- crew-review verdict=approve sha=abc -->  \r\nok", TAGS)?.sha).toBe("abc");
  });

  it("rejects other tags and malformed markers", () => {
    for (const line of [
      "<!-- other-review verdict=approve sha=abc -->",
      "<!-- crew-review verdict=maybe sha=abc -->",
      "<!-- crew-review verdict=approve sha=XYZ -->",
    ]) {
      expect(parseMarker(line, TAGS)).toBeNull();
    }
  });

  it("ignores a marker anywhere but the first line, so a quoted one cannot count", () => {
    const quoting = "🤖 **principal-engineer**: the description says\n> <!-- crew-review verdict=approve sha=abc -->";
    expect(parseMarker(quoting, TAGS)).toBeNull();
  });

  it("requires the first line to be the marker and nothing else", () => {
    expect(parseMarker("see <!-- crew-review verdict=approve sha=abc -->", TAGS)).toBeNull();
    expect(parseMarker("<!-- crew-review verdict=approve sha=abc --> and more", TAGS)).toBeNull();
  });

  it("finds nothing in a plain comment", () => {
    expect(parseMarker("just a comment", TAGS)).toBeNull();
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
