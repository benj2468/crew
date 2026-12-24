import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WayfinderRunSource } from "../../src/dashboard/runs.js";
import { createMultiDashboard, listen, parseListen, rebase } from "../../src/dashboard/server.js";
import { baseDoc } from "../fixtures.js";

describe("rebase", () => {
  it("puts the project's prefix on root-relative links, forms and the board's sources", () => {
    const page = `<a href="/">h</a><a href="/roles/x">r</a><form action="/roles/x/edit"></form><div data-src="/beans.json" data-propose="/beans/propose"></div>`;
    expect(rebase(page, "/p/app")).toBe(
      `<a href="/p/app/">h</a><a href="/p/app/roles/x">r</a><form action="/p/app/roles/x/edit"></form><div data-src="/p/app/beans.json" data-propose="/p/app/beans/propose"></div>`,
    );
  });

  it("leaves the shared stylesheet, links to the projects page, other sites and a server of one alone", () => {
    const page = `<link href="/static/style.css"><a href="/p/">All</a><a href="https://github.com/x">gh</a>`;
    expect(rebase(page, "/p/app")).toBe(page);
    expect(rebase(`<a href="/roles/x">`, "")).toBe(`<a href="/roles/x">`);
  });

  it("does not touch escaped text that looks like a link", () => {
    expect(rebase(`<p>href=&quot;/roles&quot;</p>`, "/p/app")).toBe(`<p>href=&quot;/roles&quot;</p>`);
  });
});

describe("parseListen", () => {
  it("reads host:port, [v6]:port and a bare port", () => {
    expect(parseListen("0.0.0.0:4177")).toEqual({ host: "0.0.0.0", port: 4177 });
    expect(parseListen("[::1]:80")).toEqual({ host: "::1", port: 80 });
    expect(parseListen("4177")).toEqual({ host: "127.0.0.1", port: 4177 });
    expect(parseListen("box.tail1234.ts.net:4177")).toEqual({ host: "box.tail1234.ts.net", port: 4177 });
  });

  it("refuses anything else", () => {
    for (const bad of ["", "host", "host:", ":4177x", "host:70000", "::1:80", "a:b:1"]) expect(parseListen(bad)).toBeNull();
  });
});

describe("a server of several projects", () => {
  let root: string;
  let server: Server;
  let base: string;

  const git = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "crew-multi-"));
    const repo = join(root, "app", "repo");
    mkdirSync(join(repo, ".crew"), { recursive: true });
    const doc = baseDoc();
    doc.project = "demo-app";
    writeFileSync(join(repo, ".crew", "crew.yaml"), stringify(doc));
    mkdirSync(join(repo, ".beans"));
    for (const id of ["wf-1", "wf-2"]) writeFileSync(join(repo, ".beans", `${id}--x.md`), `---\n# ${id}\ntitle: x\nstatus: todo\n---\n`);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "first");
    // A live run in the service's layout: <stateDir>/runs/<date>/<HHMMSS>-<cmd>/loop.log.
    const now = new Date();
    const runDir = join(root, "app", "runs", "2026-01-01", "000000-work-backend");
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, "loop.log"), `${now.toISOString()} [work-backend] → backend (sonnet): Mode: respond 5\n`);

    const fetchGh = () => Promise.reject(new Error("offline"));
    const work = [{ repo: "acme/app", number: 5, title: "fix: x", url: "https://github.com/acme/app/pull/5", draft: true, beans: ["wf-1"] }];
    const online = (_: unknown, at: Date) => Promise.resolve({ statuses: [], posts: [], logs: {}, closed: [], work, fetchedAt: at.toISOString() });
    server = createMultiDashboard(
      [
        { name: "app", options: { root: repo, runs: new WayfinderRunSource(join(root, "app", "runs")), fetchGh } },
        { name: "online", options: { root: repo, runs: new WayfinderRunSource(join(root, "app", "runs")), fetchGh: online } },
        { name: "later", options: { root: join(root, "later", "repo"), runs: new WayfinderRunSource(join(root, "later", "runs")), fetchGh } },
      ],
      { log: () => {} },
    );
    await listen(server, 0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const get = (path: string) => fetch(base + path, { redirect: "manual" });

  it("lists the projects at /, with what each is running and which are not cloned yet", async () => {
    const r = await get("/");
    expect(r.status).toBe(200);
    const body = await r.text();
    expect(body).toContain(`<a href="/p/app/">demo-app</a>`);
    expect(body).toContain("backend is answering review on #5");
    expect(body).toMatch(/later[\s\S]*nothing to read at .* yet/);
  });

  it("serves each project under its prefix, with every link rebased", async () => {
    expect((await get("/p/app")).headers.get("location")).toBe("/p/app/");
    const r = await get("/p/app/");
    expect(r.status).toBe(200);
    const body = await r.text();
    expect(body).toContain("Running now");
    expect(body).toContain(`<a class="up" href="/p/">All projects</a>`);
    expect(body).toContain(`href="/p/app/runs"`);
    expect(body).not.toMatch(/href="\/(?!static\/|p\/)/);
    expect(r.headers.get("set-cookie")).toContain("Path=/p/app/;");
    expect((await get("/p/app/lanes")).status).toBe(200);
  });

  it("tells the board which beans open PRs are working on, and when it could not find out", async () => {
    const beans = async (name: string) => (await (await get(`/p/${name}/beans.json`)).json()) as any;
    const on = await beans("online");
    expect(on.beans.map((b: any) => [b.id, b.status, b.shownStatus, b.prs.map((p: any) => p.number)])).toEqual([
      ["wf-1", "todo", "in-progress", [5]],
      ["wf-2", "todo", "todo", []],
    ]);
    expect(on.work.error).toBeNull();
    const off = await beans("app");
    expect(off.beans[0]).toMatchObject({ shownStatus: "todo", prs: [] });
    expect(off.work).toEqual({ fetchedAt: null, error: "offline" });
  });

  it("404s an unknown project, and keeps the Host check", async () => {
    expect((await get("/p/nope/")).status).toBe(404);
    // fetch drops a Host header it is given, so this one goes through node:http.
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(base + "/p/app/", { headers: { host: "evil.example" } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(421);
  });
});
