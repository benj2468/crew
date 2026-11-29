import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  APP_PERMISSIONS,
  appManifest,
  defaultAppName,
  manifestFormHtml,
  manifestPostUrl,
  saveAppCredentials,
  type AppConversion,
} from "../src/app.js";

const m = appManifest({ name: "crew-acme", url: "https://github.com/acme/crew", redirectUrl: "http://localhost:3999/cb" });

describe("appManifest", () => {
  it("grants exactly crew's permissions", () => {
    expect(m.default_permissions).toEqual(APP_PERMISSIONS);
  });

  it("never grants workflows or administration", () => {
    expect(m.default_permissions).not.toHaveProperty("workflows");
    expect(m.default_permissions).not.toHaveProperty("administration");
  });

  it("is private, with no active webhook and no events", () => {
    expect(m.public).toBe(false);
    expect(m.hook_attributes.active).toBe(false);
    expect(m.default_events).toEqual([]);
  });

  it("carries the name and URLs it was given", () => {
    expect(m).toMatchObject({ name: "crew-acme", url: "https://github.com/acme/crew", redirect_url: "http://localhost:3999/cb" });
  });
});

describe("defaultAppName", () => {
  // GitHub reserves App names that match an account (there is an @crew), so
  // plain "crew" is always refused: the default must be per-owner.
  it("names a user's App after the user", () => {
    expect(defaultAppName({ kind: "user" }, "alice")).toBe("crew-alice");
  });

  it("names an organization's App after the organization", () => {
    expect(defaultAppName({ kind: "org", login: "acme" }, "alice")).toBe("crew-acme");
  });

  it("refuses to fall back to the reserved bare name", () => {
    expect(() => defaultAppName({ kind: "user" }, "")).toThrow(/--name/);
  });
});

describe("manifestPostUrl", () => {
  it("posts to the user's settings", () => {
    expect(manifestPostUrl({ kind: "user" }, "s1")).toBe("https://github.com/settings/apps/new?state=s1");
  });

  it("posts to an organization's settings", () => {
    expect(manifestPostUrl({ kind: "org", login: "acme" }, "s1")).toBe(
      "https://github.com/organizations/acme/settings/apps/new?state=s1",
    );
  });

  it("encodes the state", () => {
    expect(manifestPostUrl({ kind: "user" }, "a b&c")).toBe("https://github.com/settings/apps/new?state=a%20b%26c");
  });
});

describe("manifestFormHtml", () => {
  it("posts the manifest to the given URL from a button", () => {
    const html = manifestFormHtml(m, "https://github.com/settings/apps/new?state=s1");
    expect(html).toContain('action="https://github.com/settings/apps/new?state=s1"');
    expect(html).toContain('method="post"');
    expect(html).toMatch(/<button[^>]*type="submit"/);
    expect(html).not.toMatch(/\.submit\(\)/);
  });

  it("escapes the manifest into the field", () => {
    const html = manifestFormHtml({ ...m, name: `x"><script>alert(1)</script>` }, "https://github.com/x");
    expect(html).not.toContain("<script>alert(1)</script>");
    const value = /name="manifest" value="([^"]*)"/.exec(html)?.[1];
    const decoded = value!.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
    expect(JSON.parse(decoded).name).toBe(`x"><script>alert(1)</script>`);
  });
});

describe("saveAppCredentials", () => {
  const app: AppConversion = {
    id: 42,
    slug: "crew-acme",
    client_id: "Iv1.abc",
    html_url: "https://github.com/apps/crew-acme",
    pem: "-----BEGIN RSA PRIVATE KEY-----\nx\n-----END RSA PRIVATE KEY-----\n",
    owner: { login: "acme" },
    client_secret: "SECRET-CLIENT",
    webhook_secret: "SECRET-HOOK",
  };

  it("writes the key owner-only and the info without secrets", () => {
    const dir = mkdtempSync(join(tmpdir(), "crew-app-"));
    const { keyPath, infoPath } = saveAppCredentials(dir, app);
    expect(keyPath).toBe(join(dir, "crew-acme", "key.pem"));
    expect(readFileSync(keyPath, "utf8")).toBe(app.pem);
    expect(statSync(keyPath).mode & 0o777).toBe(0o600);
    const info = readFileSync(infoPath, "utf8");
    expect(JSON.parse(info)).toEqual({
      id: 42,
      slug: "crew-acme",
      clientId: "Iv1.abc",
      owner: "acme",
      url: "https://github.com/apps/crew-acme",
    });
    expect(info).not.toMatch(/SECRET/);
  });

  it("refuses to overwrite an existing key", () => {
    const dir = mkdtempSync(join(tmpdir(), "crew-app-"));
    saveAppCredentials(dir, app);
    expect(() => saveAppCredentials(dir, { ...app, pem: "other" })).toThrow(/exists/);
    expect(readFileSync(join(dir, "crew-acme", "key.pem"), "utf8")).toBe(app.pem);
  });
});
