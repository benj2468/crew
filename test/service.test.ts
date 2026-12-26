import { describe, expect, it } from "vitest";
import { describeSchedule, dueKeys, jobEnv, jobFor, parseServiceConfig, transientUnitArgv, type ServiceProject } from "../src/service.js";
import { baseDoc, cfg } from "./fixtures.js";

const HOME = "/home/alice";
const at = (h: number, mi: number, s = 0) => new Date(2026, 11, 19, h, mi, s);

function parsed(text: string) {
  const r = parseServiceConfig(text, HOME);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.config;
}

describe("parseServiceConfig", () => {
  it("needs only each control repo; every path has a default under the state dir", () => {
    const s = parsed("projects:\n  - repo: acme/app\n");
    expect(s.pollSeconds).toBe(30);
    expect(s.fetchMinutes).toBe(5);
    expect(s.projects).toEqual<ServiceProject[]>([
      {
        name: "app",
        repo: "acme/app",
        checkout: "/home/alice/.local/state/crew/app/repo",
        stateDir: "/home/alice/.local/state/crew/app",
        worktrees: "/home/alice/.local/state/crew/app/worktrees/{role}",
        unitPrefix: "crew-app-",
        timeout: "8h",
      },
    ]);
  });

  it("keeps a project's existing state and unit names, with ~ expanded, and clones into that state", () => {
    const s = parsed(
      [
        "stateDir: /var/lib/crew",
        "projects:",
        "  - repo: benj2468/wayfinder",
        "    stateDir: ~/.local/state/wayfinder-agents",
        "    unitPrefix: wayfinder-agents-",
        "    ref: origin/main",
        "    config: .crew/crew.yaml",
        "    timeout: 6h",
      ].join("\n"),
    );
    expect(s.projects[0]).toEqual<ServiceProject>({
      name: "wayfinder",
      repo: "benj2468/wayfinder",
      checkout: "/home/alice/.local/state/wayfinder-agents/repo",
      stateDir: "/home/alice/.local/state/wayfinder-agents",
      worktrees: "/home/alice/.local/state/wayfinder-agents/worktrees/{role}",
      unitPrefix: "wayfinder-agents-",
      ref: "origin/main",
      config: ".crew/crew.yaml",
      timeout: "6h",
    });
  });

  it("refuses a checkout of the operator's: the service owns its clone, so no worktree lands in someone's repo", () => {
    const r = parseServiceConfig("projects:\n  - repo: acme/app\n    checkout: ~/src/app\n", HOME);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors.join("\n")).toMatch(/projects\.0\.checkout: .*clones/);
  });

  it("still lets the worktrees live elsewhere, say a bigger disk", () => {
    const s = parsed("projects:\n  - repo: acme/app\n    worktrees: /big/crew/{role}\n");
    expect(s.projects[0]!.worktrees).toBe("/big/crew/{role}");
    expect(s.projects[0]!.checkout).toBe("/home/alice/.local/state/crew/app/repo");
  });

  it("puts each project's default state under the service's state dir", () => {
    const s = parsed("stateDir: /var/lib/crew\nprojects:\n  - repo: acme/app\n");
    expect(s.projects[0]!.stateDir).toBe("/var/lib/crew/app");
    expect(s.projects[0]!.checkout).toBe("/var/lib/crew/app/repo");
  });

  it("tells two projects apart by name, which must then be unique", () => {
    const two = "projects:\n  - repo: acme/app\n  - repo: other/app\n";
    const r = parseServiceConfig(two, HOME);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors.join("\n")).toMatch(/projects\.1.*"app".*name/);
    const named = parsed("projects:\n  - repo: acme/app\n  - repo: other/app\n    name: other-app\n");
    expect(named.projects.map((p) => p.unitPrefix)).toEqual(["crew-app-", "crew-other-app-"]);
  });

  it("rejects a config path outside the repo, a bad repo and a bad timeout", () => {
    const r = parseServiceConfig("projects:\n  - repo: nope\n    config: ../x.yaml\n    timeout: soon\n", HOME);
    expect(r.ok).toBe(false);
    const errs = !r.ok ? r.errors.join("\n") : "";
    expect(errs).toMatch(/projects\.0\.repo/);
    expect(errs).toMatch(/projects\.0\.config/);
    expect(errs).toMatch(/projects\.0\.timeout/);
  });

  it("needs at least one project, and says so for empty or broken YAML", () => {
    expect(parseServiceConfig("projects: []\n", HOME).ok).toBe(false);
    expect(parseServiceConfig("", HOME).ok).toBe(false);
    expect(parseServiceConfig("projects: [", HOME).ok).toBe(false);
  });
});

describe("dueKeys", () => {
  const schedule = { backend: "20 * * * *", sweep: "30 23 * * *", poke: "*/3 * * * *" };

  it("does not fire an entry the first time it is seen: it waits for its next slot", () => {
    const r = dueKeys(schedule, {}, at(8, 21));
    expect(r.due).toEqual([]);
    expect(r.fired).toEqual({ backend: at(8, 21).toISOString(), sweep: at(8, 21).toISOString(), poke: at(8, 21).toISOString() });
  });

  it("fires an entry once its slot has passed, then not again until the next slot", () => {
    const seen = { backend: at(8, 19, 50).toISOString(), sweep: at(8, 19, 50).toISOString(), poke: at(8, 19, 50).toISOString() };
    const first = dueKeys(schedule, seen, at(8, 20, 15));
    expect(first.due).toEqual(["backend"]);
    expect(dueKeys(schedule, first.fired, at(8, 20, 45)).due).toEqual([]);
    expect(dueKeys(schedule, first.fired, at(8, 21, 5)).due).toEqual(["poke"]);
  });

  it("fires a missed entry once on waking, however many slots it slept through", () => {
    const slept = { backend: at(1, 0).toISOString(), sweep: at(1, 0).toISOString(), poke: at(1, 0).toISOString() };
    const r = dueKeys(schedule, slept, at(8, 5));
    expect(r.due).toEqual(["backend", "poke"]);
    expect(dueKeys(schedule, r.fired, at(8, 5, 30)).due).toEqual([]);
  });

  it("forgets an entry the schedule no longer has", () => {
    const r = dueKeys({ backend: "20 * * * *" }, { backend: at(8, 0).toISOString(), hil: at(8, 0).toISOString() }, at(8, 10));
    expect(Object.keys(r.fired)).toEqual(["backend"]);
  });

  it("starts over from now when the stored time is unreadable", () => {
    const r = dueKeys({ backend: "20 * * * *" }, { backend: "yesterday-ish" }, at(8, 30));
    expect(r.due).toEqual([]);
    expect(r.fired.backend).toBe(at(8, 30).toISOString());
  });
});

describe("jobFor", () => {
  const doc = baseDoc();
  doc.schedule = { backend: "0 * * * *", review: "*/30 * * * *", sweep: "30 23 * * *", poke: "*/3 * * * *" };
  const c = cfg(doc);
  const p = parsed("projects:\n  - repo: acme/app\n    ref: origin/main\n    config: .crew/crew.yaml\n").projects[0]!;
  const flags = [
    "--root", "/home/alice/.local/state/crew/app/repo",
    "--state", "/home/alice/.local/state/crew/app",
    "--worktrees", "/home/alice/.local/state/crew/app/worktrees/{role}",
    "--ref", "origin/main",
    "--config", "/home/alice/.local/state/crew/app/repo/.crew/crew.yaml",
  ];

  it("runs an author's key as `crew work <role>` in its own unit", () => {
    expect(jobFor(p, c, "backend")).toEqual({ kind: "run", unit: "crew-app-backend", args: ["work", "backend", ...flags] });
  });

  it("runs review and sweep as themselves", () => {
    expect(jobFor(p, c, "review")).toEqual({ kind: "run", unit: "crew-app-review", args: ["review", ...flags] });
    expect(jobFor(p, c, "sweep")).toEqual({ kind: "run", unit: "crew-app-sweep", args: ["sweep", ...flags] });
  });

  it("does poke in the service itself", () => {
    expect(jobFor(p, c, "poke")).toEqual({ kind: "poke" });
  });

  it("passes no --ref or --config when the project leaves them to crew", () => {
    const bare = parsed("projects:\n  - repo: acme/app\n").projects[0]!;
    const job = jobFor(bare, c, "backend");
    expect(job.kind === "run" && job.args).toEqual(["work", "backend", ...flags.slice(0, 6)]);
  });

  it("refuses a key that is neither an author nor a command", () => {
    expect(() => jobFor(p, c, "principal")).toThrow(/principal/);
  });
});

describe("transientUnitArgv", () => {
  it("starts the run as a named, self-collecting user unit with its timeout and environment", () => {
    expect(
      transientUnitArgv({
        unit: "crew-app-backend",
        description: "crew app: work backend",
        timeout: "8h",
        env: { PATH: "/bin", HOME: "/home/alice" },
        argv: ["/nix/store/x/bin/node", "/nix/store/x/cli.js", "work", "backend"],
      }),
    ).toEqual([
      "systemd-run", "--user", "--unit", "crew-app-backend", "--collect", "--quiet",
      "--description", "crew app: work backend",
      "-p", "RuntimeMaxSec=8h",
      "--setenv", "PATH=/bin", "--setenv", "HOME=/home/alice",
      "--", "/nix/store/x/bin/node", "/nix/store/x/cli.js", "work", "backend",
    ]);
  });
});

describe("jobEnv", () => {
  it("passes on what a run needs and nothing else", () => {
    expect(
      jobEnv({
        PATH: "/bin",
        HOME: "/home/alice",
        CREW_CLAUDE_PATH: "/c",
        CREW_APP_DIR: "/apps",
        XDG_RUNTIME_DIR: "/run/user/1000",
        NIX_LD: "/ld",
        GH_HOST: "ghe.acme.com",
        GH_TOKEN: "secret",
        INVOCATION_ID: "abc",
        UNSET: undefined,
      }),
    ).toEqual({
      PATH: "/bin",
      HOME: "/home/alice",
      CREW_CLAUDE_PATH: "/c",
      CREW_APP_DIR: "/apps",
      XDG_RUNTIME_DIR: "/run/user/1000",
      NIX_LD: "/ld",
      GH_HOST: "ghe.acme.com",
    });
  });
});

describe("describeSchedule", () => {
  it("lists each key's next run and what it does, soonest first", () => {
    const doc = baseDoc();
    doc.schedule = { backend: "20 * * * *", sweep: "30 23 * * *", poke: "*/3 * * * *" };
    const p = parsed("projects:\n  - repo: acme/app\n").projects[0]!;
    expect(describeSchedule(p, cfg(doc), at(8, 19))).toEqual([
      "  08:20  backend  work backend  (crew-app-backend)",
      "  08:21  poke     poke: start a role when a human is waiting on it, and a review pass when a PR is",
      "  23:30  sweep    sweep  (crew-app-sweep)",
    ]);
  });

  it("says when nothing is scheduled", () => {
    const p = parsed("projects:\n  - repo: acme/app\n").projects[0]!;
    expect(describeSchedule(p, cfg(), at(8, 19))).toEqual(["  nothing scheduled: crew.yaml has no schedule:"]);
  });
});
