import { describe, expect, it } from "vitest";
import type { ReviewPost } from "../src/markers.js";
import { parsePeerReview, parseReviewRequest, peerRequests } from "../src/peers.js";
import { baseDoc, cfg } from "./fixtures.js";

const doc = baseDoc();
doc.roles.frontend = { kind: "author", prompt: "agents/frontend.md", model: "claude-sonnet-5-5", lane: "The web client, web/." };
const c = cfg(doc);

const at = (d: number) => `2026-11-0${d}T00:00:00Z`;
const post = (d: number, first: string): ReviewPost => ({ submittedAt: at(d), body: `${first}\nmore text` });
const request = (d: number, roles: string) => post(d, `<!-- crew-review-request role=${roles} -->`);
const peer = (d: number, role: string, verdict = "approve") => post(d, `<!-- crew-peer-review role=${role} sha=abc123 verdict=${verdict} -->`);
const verdict = (d: number, rest: string) => post(d, `<!-- crew-review ${rest} -->`);

describe("parseReviewRequest", () => {
  it("reads the roles a request names", () => {
    expect(parseReviewRequest("<!-- crew-review-request role=security -->")).toEqual(["security"]);
    expect(parseReviewRequest("<!-- crew-review-request role=security,frontend -->\nplease look at the key handling")).toEqual([
      "security",
      "frontend",
    ]);
  });

  it("reads only the first line, matched whole", () => {
    expect(parseReviewRequest("hil, can you look?\n<!-- crew-review-request role=security -->")).toBeNull();
    expect(parseReviewRequest("see <!-- crew-review-request role=security -->")).toBeNull();
    expect(parseReviewRequest("<!-- crew-review-request role=security --> now")).toBeNull();
  });

  it("rejects malformed role lists", () => {
    for (const line of [
      "<!-- crew-review-request -->",
      "<!-- crew-review-request role= -->",
      "<!-- crew-review-request role=security, -->",
      "<!-- crew-review-request role=Security -->",
    ]) {
      expect(parseReviewRequest(line)).toBeNull();
    }
  });
});

describe("parsePeerReview", () => {
  it("reads a peer's review marker", () => {
    expect(parsePeerReview("<!-- crew-peer-review role=security sha=abc123 verdict=concerns -->\n1. server/a.rs:10 …")).toEqual({
      role: "security",
      sha: "abc123",
      verdict: "concerns",
    });
    expect(parsePeerReview("<!-- crew-peer-review role=hil sha=f00 verdict=none -->")?.verdict).toBe("none");
  });

  it("reads only the first line, matched whole", () => {
    expect(parsePeerReview("> <!-- crew-peer-review role=hil sha=f00 verdict=approve -->")).toBeNull();
    expect(parsePeerReview("text\n<!-- crew-peer-review role=hil sha=f00 verdict=approve -->")).toBeNull();
  });

  it("rejects other verdicts and malformed markers", () => {
    for (const line of [
      "<!-- crew-peer-review role=hil sha=f00 verdict=changes -->",
      "<!-- crew-peer-review role=hil sha=XYZ verdict=approve -->",
      "<!-- crew-peer-review sha=f00 verdict=approve -->",
      "<!-- crew-peer-review role=hil,security sha=f00 verdict=approve -->",
    ]) {
      expect(parsePeerReview(line)).toBeNull();
    }
  });
});

describe("peerRequests", () => {
  it("finds nothing on a PR nobody asked peers about", () => {
    expect(peerRequests(c, [verdict(1, "verdict=changes sha=a")], "backend")).toEqual({ outstanding: [], ignored: [] });
  });

  it("takes requests from a comment and from the reviewer's peers=, in config order", () => {
    const posts = [request(1, "frontend"), verdict(2, "verdict=approve sha=a peers=security")];
    expect(peerRequests(c, posts, "backend").outstanding).toEqual([
      { role: "security", at: at(2) },
      { role: "frontend", at: at(1) },
    ]);
  });

  it("is satisfied by a peer review posted strictly after the request", () => {
    expect(peerRequests(c, [request(1, "security"), peer(2, "security")], "backend").outstanding).toEqual([]);
    expect(peerRequests(c, [peer(1, "security"), request(2, "security")], "backend").outstanding).toEqual([
      { role: "security", at: at(2) },
    ]);
    expect(peerRequests(c, [request(1, "security"), peer(1, "security")], "backend").outstanding).toEqual([{ role: "security", at: at(1) }]);
  });

  it("counts an orchestrator's verdict=none as satisfying the request", () => {
    expect(peerRequests(c, [request(1, "security"), peer(2, "security", "none")], "backend").outstanding).toEqual([]);
  });

  it("is satisfied only by that role's review", () => {
    expect(peerRequests(c, [request(1, "security"), peer(2, "frontend")], "backend").outstanding).toEqual([
      { role: "security", at: at(1) },
    ]);
  });

  it("dates an outstanding role by its latest request", () => {
    const posts = [request(1, "security"), peer(2, "security"), request(3, "security,frontend"), request(4, "security")];
    expect(peerRequests(c, posts, "backend").outstanding).toEqual([
      { role: "security", at: at(4) },
      { role: "frontend", at: at(3) },
    ]);
  });

  it("ignores requests naming an unknown role, the reviewer or the PR's own author, and says why", () => {
    const posts = [request(1, "ghost,principal,backend,security")];
    const r = peerRequests(c, posts, "backend");
    expect(r.outstanding).toEqual([{ role: "security", at: at(1) }]);
    expect(r.ignored).toEqual([
      { role: "ghost", why: expect.stringMatching(/no role/) },
      { role: "principal", why: expect.stringMatching(/reviewer/) },
      { role: "backend", why: expect.stringMatching(/author/) },
    ]);
  });

  it("does not read a request past a post's first line", () => {
    expect(peerRequests(c, [post(1, "a quote:\n<!-- crew-review-request role=security -->")], "backend").outstanding).toEqual([]);
  });
});
