import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { manifestPostUrl } from "../src/app.js";
import { prUrl } from "../src/dashboard/ui.js";
import { mintInstallationToken } from "../src/github.js";
import { apiUrl, githubUrl, tokenVars } from "../src/host.js";
import { cfg } from "./fixtures.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the GitHub host", () => {
  it("is github.com unless GH_HOST says otherwise", () => {
    expect(githubUrl({})).toBe("https://github.com");
    expect(githubUrl({ GH_HOST: "ghe.acme.com" })).toBe("https://ghe.acme.com");
  });

  it("has its API and its token variables where that kind of host keeps them", () => {
    expect(apiUrl("github.com")).toBe("https://api.github.com");
    expect(apiUrl("acme.ghe.com")).toBe("https://api.acme.ghe.com");
    expect(apiUrl("github.acme.com")).toBe("https://github.acme.com/api/v3");
    expect(tokenVars("acme.ghe.com")[0]).toBe("GH_TOKEN");
    expect(tokenVars("github.acme.com")[0]).toBe("GH_ENTERPRISE_TOKEN");
  });

  it("is where links and App creation go", () => {
    vi.stubEnv("GH_HOST", "ghe.acme.com");
    expect(prUrl(cfg(), 5)).toBe("https://ghe.acme.com/acme/app/pull/5");
    expect(manifestPostUrl({ kind: "user" }, "s")).toBe("https://ghe.acme.com/settings/apps/new?state=s");
  });

  it("is the only host an App token is asked of", async () => {
    vi.stubEnv("GH_HOST", "ghe.acme.com");
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      const body = url.endsWith("/installation") ? { id: 9 } : { token: "t", expires_at: "2026-12-01T00:00:00Z", permissions: {} };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    expect((await mintInstallationToken({ id: 1, slug: "crew-acme", privateKey }, "acme/app")).token).toBe("t");
    expect(asked).toEqual([
      "https://ghe.acme.com/api/v3/repos/acme/app/installation",
      "https://ghe.acme.com/api/v3/app/installations/9/access_tokens",
    ]);
  });
});
