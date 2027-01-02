/**
 * The pure half of running sessions on a host: how a session's process is
 * wrapped, what environment it gets, how its run is logged, and how its `gh`
 * acts as the App. The impure half (spawning, files, git) is `runner.ts`.
 */
import { accessSync, constants, statSync } from "node:fs";
import { join } from "node:path";
import { githubHost, githubUrl, tokenVars } from "./host.js";

/** How to wrap a session's process. Each layer is guardrail 4 of design 01 (host limits). */
export interface WrapOptions {
  /** Run in a transient systemd user scope (needs a user manager, i.e. linger). */
  scope: boolean;
  /**
   * The scope's unit name. A scope is not part of the unit that started
   * crew, so stopping crew leaves it running; naming it lets crew stop the
   * whole session (`systemctl --user stop <name>`) when it is stopped itself.
   */
  scopeUnit?: string;
  /** The scope's `MemoryMax`, e.g. `4500M`, so one build cannot OOM the box. */
  memoryMax?: string;
  /** The project's shell prefix, with `{worktree}` substituted (wayfinder: `nix develop {worktree} --command`). */
  enter?: string;
  worktree: string;
  /** A dir to put first on PATH *inside* `enter`, which may prepend its own `gh`. */
  binDir?: string;
}

/** The full argv a session's process runs as: scope → nice → project shell → PATH fix → `command`. */
export function wrapCommand(opts: WrapOptions, command: string, args: readonly string[]): { command: string; args: string[] } {
  const argv: string[] = [];
  if (opts.scope) {
    argv.push("systemd-run", "--user", "--scope", "--quiet");
    if (opts.scopeUnit) argv.push("--unit", opts.scopeUnit);
    // OOMPolicy=continue: the kernel kills only the process over the cap (a
    // build, an experiment) and the session reads the failed call, rather
    // than systemd stopping the whole scope and the agent with it.
    if (opts.memoryMax) argv.push("-p", `MemoryMax=${opts.memoryMax}`, "-p", "MemorySwapMax=0", "-p", "OOMPolicy=continue");
  }
  argv.push("nice", "-n", "10");
  if (opts.enter) argv.push(...opts.enter.replaceAll("{worktree}", opts.worktree).split(/\s+/).filter(Boolean));
  // --norc --noprofile: spawned with a socket on stdin (as node and the SDK
  // spawn), bash takes itself for a remote shell and sources /etc/bashrc,
  // which on NixOS resets PATH and would drop everything `enter` put there.
  if (opts.binDir) argv.push("bash", "--norc", "--noprofile", "-c", 'PATH="$1:$PATH"; shift; exec "$@"', "_", opts.binDir);
  argv.push(command, ...args);
  return { command: argv[0]!, args: argv.slice(1) };
}

/**
 * How long a run waits for the project's lock before giving up. Every run
 * waits rather than dropping its slot, so a long run delays the others
 * instead of costing them an hour. A run that is still waiting when its timer
 * fires again is not started twice (systemd starts no unit that is already
 * starting), so each role holds at most one place in the queue, and a queued
 * run reads GitHub only once it holds the lock.
 */
export function lockWaitSeconds(_cmd: string): number {
  return 4 * 3600;
}

/**
 * The first executable named `name` on `path` (a PATH value), or null. Done
 * here rather than with `command -v`, because a bash spawned under systemd can
 * replace the PATH it was given with the login one (see {@link wrapCommand}).
 */
export function findOnPath(name: string, path: string | undefined): string | null {
  for (const dir of (path ?? "").split(":")) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // not here
    }
  }
  return null;
}

/** What a session's environment adds when it acts as the App, and the host limits it passes on. */
export interface SessionIdentity {
  /** Holds the App's `gh` wrapper; put first on PATH. */
  binDir?: string;
  /** An empty gh config dir, so gh cannot fall back to the operator's stored login. */
  ghConfigDir?: string;
  /** Commit identity (the App's bot account). */
  git?: { name: string; email: string };
  buildJobs?: number;
  /**
   * The longest a foreground Bash call may run (`BASH_MAX_TIMEOUT_MS`): the
   * session's own timeout, since background calls are refused.
   */
  bashTimeoutMs?: number;
}

/**
 * Git config, by environment, that takes GitHub over HTTPS with gh as the
 * credential helper: an `ssh` remote (`git@<host>:…`) then works on a host
 * or unit with no ssh, and pushes act as whoever gh acts as.
 */
const gitHttps = (base: Readonly<Record<string, string | undefined>>) => ({
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: `url.${githubUrl(base)}/.insteadOf`,
  GIT_CONFIG_VALUE_0: `git@${githubHost(base)}:`,
  GIT_CONFIG_KEY_1: `credential.${githubUrl(base)}.helper`,
  GIT_CONFIG_VALUE_1: "!gh auth git-credential",
});

/** The environment for crew's own git calls: `base` plus {@link gitHttps}. */
export function gitEnv(base: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined) env[k] = v;
  return Object.assign(env, gitHttps(base));
}

/**
 * A session's environment, from the operator's. Drops what must not leak in:
 * the operator's GitHub tokens, an activated venv, and Claude Code's own
 * nesting marker. Turns the operator's claude.ai connectors off (the session
 * also gets an empty, strict MCP config). Pushes go over HTTPS through gh's
 * credential helper, so they act as whoever gh acts as.
 */
export function sessionEnv(base: Readonly<Record<string, string | undefined>>, id: SessionIdentity): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined) env[k] = v;
  for (const k of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "VIRTUAL_ENV", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"]) delete env[k];
  env.ENABLE_CLAUDEAI_MCP_SERVERS = "false";
  Object.assign(env, gitHttps(base));
  if (id.binDir) env.PATH = env.PATH ? `${id.binDir}:${env.PATH}` : id.binDir;
  if (id.ghConfigDir) env.GH_CONFIG_DIR = id.ghConfigDir;
  if (id.git) {
    env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = id.git.name;
    env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = id.git.email;
  }
  if (id.buildJobs !== undefined) env.CARGO_BUILD_JOBS = String(id.buildJobs);
  if (id.bashTimeoutMs !== undefined) env.BASH_MAX_TIMEOUT_MS = String(id.bashTimeoutMs);
  return env;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const hhmmss = (d: Date) => `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

/** A run's directory under the runs root: `<YYYY-MM-DD>/<HHMMSS>-<cmd>[-<role>]`, local time (wayfinder's layout, which the dashboard reads). */
export function runDirFor(at: Date, cmd: string, role?: string): string {
  const date = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  return `${date}/${hhmmss(at)}-${cmd}${role ? `-${role}` : ""}`;
}

/** A session's file stem in its run dir: `<HHMMSS>-<agent>`, then `.task`, `.jsonl`, `.stderr`. */
export function sessionStem(at: Date, agent: string): string {
  return `${hhmmss(at)}-${agent}`;
}

/** One `loop.log` line: `<ISO> [<tag>] <message>`. */
export function loopLogLine(at: Date, tag: string, message: string): string {
  return `${at.toISOString()} [${tag}] ${message}`;
}

/** The line that opens a session in `loop.log`. */
export function startLine(agent: string, model: string, taskFirstLine: string): string {
  return `→ ${agent} (${model}): ${taskFirstLine}`;
}

/** The line that closes a session in `loop.log`: exit status, API-equivalent cost (`?` if unknown) and its RESULT line. */
export function endLine(agent: string, exit: number, costUsd: number | null, result: string | null): string {
  const cost = costUsd === null ? "?" : String(Math.round(costUsd * 1e4) / 1e4);
  return `← ${agent} exit=${exit} api-equiv=$${cost} ${result ?? "<no RESULT line>"}`;
}

/** A cached installation token. */
export interface CachedToken {
  token: string;
  /** ISO-8601. */
  expiresAt: string;
}

/** Whether a cached token has more than ten minutes left, so a gh call started now finishes with it. */
export function tokenFresh(cache: CachedToken | null, nowMs: number): boolean {
  return cache !== null && Date.parse(cache.expiresAt) - nowMs > 10 * 60_000;
}

const sq = (s: string) => `'${s.replaceAll("'", `'"'"'`)}'`;

/**
 * A `gh` that acts as the App: each call reads the token crew's runner keeps
 * fresh in `tokenFile` and runs the real `gh` with it and an empty config dir.
 * The session never needs the App's key, only a repo-scoped token that
 * expires within the hour. If the file is missing or empty, it fails rather
 * than falling back to the operator's login. The host is fixed first, so a
 * session that sets GH_HOST cannot have the App's credentials sent elsewhere.
 */
export function ghWrapperScript(opts: { tokenFile: string; gh: string; ghConfigDir: string; host: string }): string {
  const [tokenVar] = tokenVars(opts.host);
  return [
    "#!/usr/bin/env bash",
    `export GH_HOST=${sq(opts.host)}`,
    `${tokenVar}=$(<${sq(opts.tokenFile)}) && [ -n "$${tokenVar}" ] || exit 1`,
    `export ${tokenVar} GH_CONFIG_DIR=${sq(opts.ghConfigDir)}`,
    `exec ${sq(opts.gh)} "$@"`,
    "",
  ].join("\n");
}
