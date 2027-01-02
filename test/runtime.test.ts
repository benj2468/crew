import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseLoopLog } from "../src/dashboard/runs.js";
import {
  endLine,
  findOnPath,
  lockWaitSeconds,
  gitEnv,
  ghWrapperScript,
  loopLogLine,
  runDirFor,
  sessionEnv,
  sessionStem,
  startLine,
  tokenFresh,
  wrapCommand,
} from "../src/runtime.js";

describe("wrapCommand", () => {
  it("runs the session in a memory-capped scope, niced, inside the project's shell", () => {
    expect(
      wrapCommand({ scope: true, memoryMax: "4500M", enter: "nix develop {worktree} --command", worktree: "/w/ml" }, "/bin/claude", ["-p"]),
    ).toEqual({
      command: "systemd-run",
      args: [
        "--user", "--scope", "--quiet", "-p", "MemoryMax=4500M", "-p", "MemorySwapMax=0", "-p", "OOMPolicy=continue",
        "nice", "-n", "10",
        "nix", "develop", "/w/ml", "--command",
        "/bin/claude", "-p",
      ],
    });
  });

  it("puts a bin dir back at the front of PATH inside the shell, which may have its own gh", () => {
    const { command, args } = wrapCommand({ scope: false, enter: "nix develop {worktree} --command", worktree: "/w", binDir: "/run/bin" }, "claude", []);
    expect(command).toBe("nice");
    expect(args).toEqual([
      "-n", "10", "nix", "develop", "/w", "--command",
      "bash", "--norc", "--noprofile", "-c", 'PATH="$1:$PATH"; shift; exec "$@"', "_", "/run/bin", "claude",
    ]);
  });

  it("names the scope when asked, so the session can be stopped as a whole", () => {
    const { args } = wrapCommand({ scope: true, scopeUnit: "crew-session-1-2", worktree: "/w" }, "claude", []);
    expect(args.slice(0, 5)).toEqual(["--user", "--scope", "--quiet", "--unit", "crew-session-1-2"]);
  });

  it("without a scope, memory cap or shell, is just nice", () => {
    expect(wrapCommand({ scope: false, worktree: "/w" }, "claude", ["x"])).toEqual({ command: "nice", args: ["-n", "10", "claude", "x"] });
  });
});

describe("sessionEnv", () => {
  const base = { PATH: "/usr/bin", HOME: "/home/op", GH_TOKEN: "op-token", GITHUB_TOKEN: "t", VIRTUAL_ENV: "/v", CLAUDECODE: "1" };

  it("drops the operator's tokens, venv and nesting marker, and turns off claude.ai connectors", () => {
    const env = sessionEnv(base, {});
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.VIRTUAL_ENV).toBeUndefined();
    expect(env.CLAUDECODE).toBeUndefined();
    expect(env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe("false");
    expect(env.HOME).toBe("/home/op");
  });

  it("pushes over https through gh's credential helper", () => {
    const env = sessionEnv(base, {});
    expect(env.GIT_CONFIG_COUNT).toBe("2");
    expect(env.GIT_CONFIG_KEY_0).toBe("url.https://github.com/.insteadOf");
    expect(env.GIT_CONFIG_VALUE_0).toBe("git@github.com:");
    expect(env.GIT_CONFIG_VALUE_1).toBe("!gh auth git-credential");
  });

  it("follows GH_HOST to another GitHub, without the operator's tokens for it", () => {
    const env = sessionEnv({ ...base, GH_HOST: "ghe.acme.com", GH_ENTERPRISE_TOKEN: "op" }, {});
    expect(env.GH_HOST).toBe("ghe.acme.com");
    expect(env.GH_ENTERPRISE_TOKEN).toBeUndefined();
    expect(env.GIT_CONFIG_KEY_0).toBe("url.https://ghe.acme.com/.insteadOf");
    expect(env.GIT_CONFIG_VALUE_0).toBe("git@ghe.acme.com:");
    expect(env.GIT_CONFIG_KEY_1).toBe("credential.https://ghe.acme.com.helper");
  });

  it("acts as the App when given its identity: gh first on PATH, an empty gh config, commits as the bot", () => {
    const env = sessionEnv(base, {
      binDir: "/run/bin",
      ghConfigDir: "/state/gh",
      git: { name: "crew-x[bot]", email: "42+crew-x[bot]@users.noreply.github.com" },
      buildJobs: 2,
    });
    expect(env.PATH).toBe("/run/bin:/usr/bin");
    expect(env.GH_CONFIG_DIR).toBe("/state/gh");
    expect(env.GIT_AUTHOR_NAME).toBe("crew-x[bot]");
    expect(env.GIT_COMMITTER_EMAIL).toBe("42+crew-x[bot]@users.noreply.github.com");
    expect(env.CARGO_BUILD_JOBS).toBe("2");
  });

  it("lets a foreground command run as long as the session may, since background ones are refused", () => {
    expect(sessionEnv(base, { bashTimeoutMs: 90 * 60_000 }).BASH_MAX_TIMEOUT_MS).toBe("5400000");
    expect(sessionEnv(base, {}).BASH_MAX_TIMEOUT_MS).toBeUndefined();
  });
});

describe("lockWaitSeconds", () => {
  it("queues every run behind the one holding the lock, rather than dropping its slot", () => {
    for (const cmd of ["work", "review", "sweep"]) expect(lockWaitSeconds(cmd)).toBe(4 * 3600);
  });
});

describe("findOnPath", () => {
  it("finds the first executable of that name on PATH, without a shell", () => {
    const root = mkdtempSync(join(tmpdir(), "crew-path-"));
    for (const d of ["a", "b", "c"]) mkdirSync(join(root, d));
    writeFileSync(join(root, "a", "gh"), "not executable", { mode: 0o644 });
    writeFileSync(join(root, "b", "gh"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(join(root, "c", "gh"), "#!/bin/sh\n", { mode: 0o755 });
    const PATH = ["", join(root, "missing"), join(root, "a"), join(root, "b"), join(root, "c")].join(":");
    expect(findOnPath("gh", PATH)).toBe(join(root, "b", "gh"));
    expect(findOnPath("nope", PATH)).toBeNull();
    expect(findOnPath("gh", undefined)).toBeNull();
  });
});

describe("gitEnv", () => {
  it("lets the orchestrator's own git reach an ssh remote over https, keeping the rest of the environment", () => {
    const env = gitEnv({ PATH: "/bin", HOME: "/h", GIT_CONFIG_COUNT: "9" });
    expect(env.PATH).toBe("/bin");
    expect(env.HOME).toBe("/h");
    expect(env.GIT_CONFIG_COUNT).toBe("2");
    expect(env.GIT_CONFIG_KEY_0).toBe("url.https://github.com/.insteadOf");
    expect(env.GIT_CONFIG_VALUE_0).toBe("git@github.com:");
    expect(env.GIT_CONFIG_VALUE_1).toBe("!gh auth git-credential");
  });
});

describe("run logs", () => {
  const at = new Date(2026, 10, 29, 8, 5, 9);

  it("names run dirs and session files in wayfinder's layout, in local time", () => {
    expect(runDirFor(at, "work", "ml")).toBe("2026-11-29/080509-work-ml");
    expect(runDirFor(at, "review")).toBe("2026-11-29/080509-review");
    expect(sessionStem(at, "principal-engineer")).toBe("080509-principal-engineer");
  });

  it("writes start and end lines the dashboard parses", () => {
    const log = [
      loopLogLine(at, "work ml", startLine("ml-engineer", "sonnet", "Mode: work")),
      loopLogLine(at, "work ml", endLine("ml-engineer", 0, 1.234, "RESULT: opened #7")),
      loopLogLine(at, "work ml", endLine("principal-engineer", 1, null, null)),
    ].join("\n");
    const parsed = parseLoopLog(log);
    expect(parsed.sessions).toHaveLength(1);
    expect(parsed.sessions[0]).toMatchObject({ agent: "ml-engineer", model: "sonnet", task: "Mode: work", exit: 0, costUsd: 1.234 });
    expect(loopLogLine(at, "work ml", endLine("principal-engineer", 1, null, null))).toMatch(/api-equiv=\$\? <no RESULT line>$/);
  });
});

describe("App tokens", () => {
  it("reuses a cached token with more than ten minutes left", () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    expect(tokenFresh({ token: "t", expiresAt: "2026-11-29T00:30:00Z" }, now)).toBe(true);
    expect(tokenFresh({ token: "t", expiresAt: "2026-11-29T00:09:00Z" }, now)).toBe(false);
    expect(tokenFresh(null, now)).toBe(false);
  });

  it("wraps gh so every call reads the token the run keeps fresh, and fails rather than falling back", () => {
    const script = ghWrapperScript({ tokenFile: "/r w/token", gh: "/nix/gh", ghConfigDir: "/s/gh", host: "github.com" });
    expect(script.startsWith("#!/usr/bin/env bash\n")).toBe(true);
    expect(script).toContain(`GH_TOKEN=$(<'/r w/token') && [ -n "$GH_TOKEN" ] || exit 1`);
    expect(script).toContain("export GH_TOKEN GH_CONFIG_DIR='/s/gh'");
    expect(script).toContain(`exec '/nix/gh' "$@"`);
    expect(script).not.toContain("app token");
  });

  it("gives gh a server's token in the variable gh reads for servers, and fixes the host before asking for it", () => {
    const script = ghWrapperScript({ tokenFile: "/t", gh: "/gh", ghConfigDir: "/s", host: "ghe.acme.com" });
    expect(script).toContain(`export GH_HOST='ghe.acme.com'\nGH_ENTERPRISE_TOKEN=$(<'/t') && [ -n "$GH_ENTERPRISE_TOKEN" ] || exit 1\nexport GH_ENTERPRISE_TOKEN `);
  });
});
