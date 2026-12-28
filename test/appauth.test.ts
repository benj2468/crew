import { describe, expect, it } from "vitest";
import { appPermissions, installationsFor, loadAppCredentials, permissionProblems, resolveAppDir } from "../src/appauth.js";
import { APP_PERMISSIONS } from "../src/app.js";
import { baseDoc, cfg } from "./fixtures.js";

describe("config.github.app", () => {
  it("is absent by default", () => {
    expect(cfg().github.app).toBeUndefined();
  });

  it("accepts an App slug", () => {
    const doc = baseDoc();
    doc.github = { app: "crew-acme" };
    expect(cfg(doc).github.app).toBe("crew-acme");
  });
});

describe("resolveAppDir", () => {
  it("defaults to the user's config directory", () => {
    expect(resolveAppDir("crew-acme", {}, "/home/a")).toBe("/home/a/.config/crew/apps/crew-acme");
  });

  it("honours XDG_CONFIG_HOME", () => {
    expect(resolveAppDir("crew-acme", { XDG_CONFIG_HOME: "/cfg" }, "/home/a")).toBe("/cfg/crew/apps/crew-acme");
  });

  it("lets CREW_APP_DIR override everything (systemd LoadCredential)", () => {
    expect(resolveAppDir("crew-acme", { CREW_APP_DIR: "/run/creds/crew", XDG_CONFIG_HOME: "/cfg" }, "/home/a")).toBe(
      "/run/creds/crew",
    );
  });
});

describe("loadAppCredentials", () => {
  const PEM = "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\n";
  const files = (over: Record<string, string> = {}) => {
    const fs: Record<string, string> = {
      "/d/app.json": JSON.stringify({ id: 42, slug: "crew-acme" }),
      "/d/key.pem": PEM,
      ...over,
    };
    return (p: string) => {
      const f = fs[p];
      if (f === undefined) throw Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
      return f;
    };
  };

  it("loads the id, slug and key", () => {
    expect(loadAppCredentials("/d", "crew-acme", files())).toEqual({ id: 42, slug: "crew-acme", privateKey: PEM });
  });

  it("names the missing file", () => {
    const read = (p: string) => {
      if (p.endsWith("key.pem")) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return files()(p);
    };
    expect(() => loadAppCredentials("/d", "crew-acme", read)).toThrow(/\/d\/key\.pem/);
  });

  it("rejects a directory belonging to another App", () => {
    expect(() => loadAppCredentials("/d", "crew-other", files())).toThrow(/crew-acme.*crew-other|crew-other.*crew-acme/);
  });

  it("rejects malformed app.json and a non-PEM key", () => {
    expect(() => loadAppCredentials("/d", "crew-acme", files({ "/d/app.json": "{" }))).toThrow(/app\.json/);
    expect(() => loadAppCredentials("/d", "crew-acme", files({ "/d/key.pem": "hunter2" }))).toThrow(/key\.pem/);
  });

  it("never puts the key in an error message", () => {
    for (const [slug, over] of [
      ["crew-other", {}],
      ["crew-acme", { "/d/key.pem": "hunter2-secret" }],
    ] as const) {
      let msg = "";
      try {
        loadAppCredentials("/d", slug, files(over));
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).not.toBe("");
      expect(msg).not.toMatch(/abc|hunter2/);
    }
  });
});

describe("installationsFor", () => {
  it("maps every repo to its installation", async () => {
    const r = await installationsFor(["a/x", "b/y"], async (repo) => (repo === "a/x" ? 1 : 2));
    expect(r).toEqual({ ok: true, installations: new Map([["a/x", 1], ["b/y", 2]]) });
  });

  it("lists every repo the App is not installed on", async () => {
    const r = await installationsFor(["a/x", "a/y", "a/z"], async (repo) => (repo === "a/y" ? 7 : null));
    expect(r).toEqual({ ok: false, missing: ["a/x", "a/z"] });
  });
});

describe("permissionProblems", () => {
  it("accepts exactly crew's permissions", () => {
    expect(permissionProblems({ ...APP_PERMISSIONS })).toEqual([]);
  });

  it("errors on a permission crew never asked for", () => {
    const probs = permissionProblems({ ...APP_PERMISSIONS, workflows: "write" });
    expect(probs).toEqual([{ level: "error", message: expect.stringMatching(/workflows/) }]);
  });

  it("wants workflows only when a role may edit them", () => {
    const doc = baseDoc();
    expect(appPermissions(cfg(doc))).toEqual(APP_PERMISSIONS);
    doc.roles.backend.workflows = true;
    const want = appPermissions(cfg(doc));
    expect(permissionProblems({ ...APP_PERMISSIONS, workflows: "write" }, want)).toEqual([]);
    expect(permissionProblems({ ...APP_PERMISSIONS }, want)).toEqual([{ level: "error", message: expect.stringMatching(/lacks workflows/) }]);
  });

  it("errors on write where crew asked for read", () => {
    const probs = permissionProblems({ ...APP_PERMISSIONS, checks: "write" });
    expect(probs).toEqual([{ level: "error", message: expect.stringMatching(/checks.*write.*read/) }]);
  });

  it("errors on a missing permission", () => {
    const { issues: _, ...rest } = APP_PERMISSIONS;
    expect(permissionProblems(rest)).toEqual([{ level: "error", message: expect.stringMatching(/issues/) }]);
  });
});
