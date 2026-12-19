import { describe, expect, it } from "vitest";
import { checkPost, checkRequest, isAllowedHost, isLocalHost, newCsrfToken } from "../../src/dashboard/csrf.js";

const SECRET = "a".repeat(64);

describe("isLocalHost", () => {
  it("accepts loopback names on any port", () => {
    for (const h of ["localhost", "localhost:4177", "127.0.0.1:8080", "[::1]:4177", "LOCALHOST:1"]) {
      expect(isLocalHost(h), h).toBe(true);
    }
  });

  it("refuses anything else, including rebinding tricks", () => {
    for (const h of [undefined, "", "evil.com", "localhost.evil.com", "127.0.0.1.nip.io", "127.0.0.2", "evil.com:4177"]) {
      expect(isLocalHost(h), String(h)).toBe(false);
    }
  });
});

describe("newCsrfToken", () => {
  it("is 64 hex characters and differs per call", () => {
    const a = newCsrfToken();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(newCsrfToken()).not.toBe(a);
  });
});

describe("checkRequest", () => {
  it("accepts a loopback host and refuses a foreign one", () => {
    expect(checkRequest({ host: "localhost:4177" })).toEqual({ ok: true });
    expect(checkRequest({ host: "attacker.example" })).toMatchObject({ ok: false });
  });
});

describe("checkPost", () => {
  const ok = { host: "localhost:4177", origin: "http://localhost:4177", "sec-fetch-site": "same-origin" };

  it("accepts a same-origin post with the token", () => {
    expect(checkPost(ok, SECRET, SECRET)).toEqual({ ok: true });
  });

  it("accepts a post without Origin or Sec-Fetch-Site (older clients) when the token matches", () => {
    expect(checkPost({ host: "127.0.0.1:4177" }, SECRET, SECRET)).toEqual({ ok: true });
  });

  it("refuses a missing or wrong token", () => {
    expect(checkPost(ok, null, SECRET)).toMatchObject({ ok: false });
    expect(checkPost(ok, "", SECRET)).toMatchObject({ ok: false });
    expect(checkPost(ok, "b".repeat(64), SECRET)).toMatchObject({ ok: false });
    expect(checkPost(ok, "short", SECRET)).toMatchObject({ ok: false });
  });

  it("refuses a foreign or null Origin even with the token", () => {
    expect(checkPost({ ...ok, origin: "https://evil.example" }, SECRET, SECRET)).toMatchObject({ ok: false });
    expect(checkPost({ ...ok, origin: "null" }, SECRET, SECRET)).toMatchObject({ ok: false });
  });

  it("refuses a cross-site fetch", () => {
    expect(checkPost({ ...ok, "sec-fetch-site": "cross-site" }, SECRET, SECRET)).toMatchObject({ ok: false });
    expect(checkPost({ ...ok, "sec-fetch-site": "same-site" }, SECRET, SECRET)).toMatchObject({ ok: false });
  });

  it("refuses a foreign Host", () => {
    expect(checkPost({ ...ok, host: "evil.example" }, SECRET, SECRET)).toMatchObject({ ok: false });
  });
});

describe("a server listening on another address", () => {
  const hosts = ["100.64.0.7", "box.tail1234.ts.net", "[fd00::7]"];

  it("accepts that host on any port, as well as loopback", () => {
    expect(isAllowedHost("100.64.0.7:4177", hosts)).toBe(true);
    expect(isAllowedHost("BOX.tail1234.ts.net", hosts)).toBe(true);
    expect(isAllowedHost("[fd00::7]:4177", hosts)).toBe(true);
    expect(isAllowedHost("localhost:4177", hosts)).toBe(true);
    expect(checkRequest({ host: "100.64.0.7:4177" }, hosts)).toEqual({ ok: true });
  });

  it("still refuses any other host, and other origins on a post", () => {
    expect(isAllowedHost("evil.example", hosts)).toBe(false);
    expect(isAllowedHost("100.64.0.7.evil.example", hosts)).toBe(false);
    expect(isAllowedHost(undefined, hosts)).toBe(false);
    expect(checkRequest({ host: "100.64.0.7" })).toMatchObject({ ok: false });
    expect(checkPost({ host: "100.64.0.7:4177", origin: "http://evil.example" }, SECRET, SECRET, hosts)).toMatchObject({ ok: false });
    expect(checkPost({ host: "100.64.0.7:4177", origin: "http://100.64.0.7:4177" }, SECRET, SECRET, hosts)).toEqual({ ok: true });
  });
});
