/**
 * The commands that run the team: `work`, `review`, `sweep`, `poke`, and the
 * `app token` helper the sessions' gh calls. Glue over `runner.ts` and
 * `loop.ts`; the decisions are theirs.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { resolveAppDir, loadAppCredentials } from "./appauth.js";
import { parseConfig, type Config } from "./config.js";
import { configAccess, fetchSnapshots, mintInstallationToken, type GitHubAccess } from "./github.js";
import { githubHost } from "./host.js";
import { runReview, runSweep, runWork } from "./loop.js";
import { feedbackDue, planReview, reviewDue, type ReviewsStarted } from "./plan.js";
import { runRetro } from "./retro.js";
import { RATE_LIMIT_WAIT_MS, Run, showAt } from "./runner.js";
import { lockWaitSeconds, tokenFresh, type CachedToken } from "./runtime.js";

/** Exit status a lock wait that timed out returns (`flock -E`). */
const LOCK_BUSY = 75;

/** The control repo's default branch on origin, e.g. `origin/main`. */
export function defaultRef(root: string): string {
  try {
    return execFileSync("git", ["-C", root, "rev-parse", "--abbrev-ref", "origin/HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "origin/main";
  }
}

/**
 * The config a run obeys: read at `ref` like the prompts, so an agent cannot
 * change it. A `--config` outside the control repo is read from disk instead
 * (a dev mode, e.g. while the config still lives in crew's examples), and says so.
 */
export function runConfig(root: string, ref: string, configPath: string | undefined): { config: Config; source: string } {
  let text: string;
  let source: string;
  const rel = configPath === undefined ? undefined : relative(root, resolve(configPath));
  if (configPath !== undefined && (rel === undefined || rel.startsWith("..") || isAbsolute(rel))) {
    text = readFileSync(resolve(configPath), "utf8");
    source = `${resolve(configPath)} (from disk: not the control repo's)`;
  } else {
    const candidates = rel !== undefined ? [rel.split(sep).join("/")] : [".crew/crew.yaml", "crew.yaml"];
    const found = candidates.find((p) => {
      try {
        showAt(root, ref, p);
        return true;
      } catch {
        return false;
      }
    });
    if (!found) throw new Error(`no config at ${ref} (looked for ${candidates.join(", ")})`);
    text = showAt(root, ref, found);
    source = `${ref}:${found}`;
  }
  const r = parseConfig(text);
  if (!r.ok) throw new Error(`${source} is invalid:\n${r.errors.map((e) => `  ${e}`).join("\n")}`);
  return { config: r.config, source };
}

/** Where a project's state lives by default: `~/.local/state/crew/<project>`. */
export function defaultStateDir(project: string): string {
  return join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "crew", project);
}

/** How to run this same crew again: node, its loader flags (tsx), and the entry script. */
export function selfArgv(): string[] {
  return [process.execPath, ...process.execArgv, process.argv[1]!];
}

/**
 * Re-run this command under `flock` on the project's lock, once. A run takes
 * the lock for its whole length, so two never build or push at once, and a
 * run that finds it taken waits its turn (see `lockWaitSeconds`).
 *
 * @returns the exit status to finish with, or null when already holding the lock.
 */
export function underLock(stateDir: string, cmd: string): number | null {
  if (process.env.CREW_LOCKED === "1") return null;
  mkdirSync(stateDir, { recursive: true });
  const wait = lockWaitSeconds(cmd);
  const r = spawnSync("flock", ["-E", String(LOCK_BUSY), "-w", String(wait), join(stateDir, "lock"), ...selfArgv(), ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, CREW_LOCKED: "1" },
  });
  if (r.status === LOCK_BUSY) {
    process.stderr.write(`crew ${cmd}: another run still holds the lock after ${wait}s; skipping\n`);
    return 0;
  }
  return r.status ?? 1;
}

/** Options shared by the run commands. */
export interface RunCmdOptions {
  root: string;
  ref: string;
  config: Config;
  configSource: string;
  stateDir: string;
  worktrees: string;
}

/**
 * What follows what: a review pass runs whenever some PR is waiting for one,
 * and only then. After an agent's turn crew looks at once, so what the agent
 * opened or pushed goes to the reviewer without waiting for a slot. The pass
 * is a run of its own, so an agent's run holds only that agent's work.
 *
 * @param run does one run, returning its exit status.
 * @param waiting whether any PR has a review step to take.
 */
export type RunCmd = "work" | "review" | "sweep" | "retro";

export async function runThenReview(
  cmd: RunCmd,
  role: string | undefined,
  run: (cmd: RunCmd, role?: string) => Promise<number>,
  waiting: () => Promise<boolean>,
): Promise<number> {
  if (cmd === "review") return (await waiting()) ? run("review") : 0;
  const status = await run(cmd, role);
  if (cmd !== "work" || status !== 0) return status;
  return (await waiting()) ? run("review") : 0;
}

/** Whether any PR is waiting on a step of the review loop. */
async function reviewWaiting(config: Config): Promise<boolean> {
  const gh = await configAccess(config, { maxWaitMs: RATE_LIMIT_WAIT_MS });
  return planReview(config, await fetchSnapshots(gh, config)).length > 0;
}

/**
 * `crew work <role>`, `crew review`, `crew sweep`, under the lock, which is
 * held through the review pass that follows a turn.
 */
export async function cmdRun(o: RunCmdOptions, cmd: RunCmd, role?: string): Promise<number> {
  const locked = underLock(o.stateDir, cmd);
  if (locked !== null) return locked;
  const tokenCommand = o.config.github.app
    ? [...selfArgv(), "app", "token", "--slug", o.config.github.app, "--repo", o.config.repos[0]!]
    : undefined;
  return runThenReview(cmd, role, (c, r) => oneRun(o, tokenCommand, c, r), () => reviewWaiting(o.config));
}

async function oneRun(o: RunCmdOptions, tokenCommand: string[] | undefined, cmd: RunCmd, role?: string): Promise<number> {
  const run = await Run.start({
    config: o.config,
    root: o.root,
    ref: o.ref,
    stateDir: o.stateDir,
    worktrees: o.worktrees,
    cmd,
    ...(role && { role }),
    ...(tokenCommand && { tokenCommand }),
  });
  run.log(`config from ${o.configSource}`);
  try {
    if (cmd === "work") await runWork(o.config, run, role!);
    else if (cmd === "review") await runReview(o.config, run);
    else if (cmd === "retro") await runRetro(o.config, run, o.stateDir);
    else await runSweep(o.config, run);
  } catch (e) {
    run.log(`FATAL: ${(e as Error).stack ?? e}`);
    return 1;
  }
  run.log("done");
  return 0;
}

/**
 * `crew poke`: start a role's unit now if a human has left the last word on
 * one of its PRs since the role was last started for them. Starts no session
 * itself: the unit is the scheduled run, lock and all, so while another run
 * holds the lock the started unit waits its turn, and a unit already waiting
 * is not started twice.
 */
export async function cmdPoke(o: RunCmdOptions, unitPrefix: string): Promise<number> {
  await poke(o.config, o.stateDir, await configAccess(o.config), (role, at) => {
    const unit = `${unitPrefix}${role}.service`;
    process.stderr.write(`crew poke: a human commented on a ${role} PR at ${at}; starting ${unit}\n`);
    const r = spawnSync("systemctl", ["--user", "start", "--no-block", unit], { stdio: "inherit" });
    if (r.status !== 0) process.stderr.write(`crew poke: could not start ${unit}\n`);
    return r.status === 0;
  });
  return 0;
}

/**
 * Poke's decision, for `crew poke` and `crew service`: call `start` for each
 * role a human has left the last word for since it was last started for
 * them. A start that reports failure is tried again on the next poke.
 *
 * With `startReview`, also start a review pass when a PR is waiting for one:
 * what happens outside an agent's turn (a human pushes, hands a PR back or
 * asks for a peer review, or a pass died) has no turn's end to trigger it. It
 * returns whether a pass was started: one already going read the PRs before
 * this, so it does not count.
 */
export async function poke(
  config: Config,
  stateDir: string,
  gh: GitHubAccess,
  start: (role: string, at: string) => boolean | Promise<boolean>,
  startReview?: () => boolean,
): Promise<void> {
  mkdirSync(stateDir, { recursive: true });
  const snaps = await fetchSnapshots(gh, config);
  if (startReview) {
    const path = join(stateDir, "poke-review.json");
    let started: ReviewsStarted = {};
    try {
      started = JSON.parse(readFileSync(path, "utf8")) as ReviewsStarted;
    } catch {
      // the first poke, or an unreadable record: every waiting step is due
    }
    const r = reviewDue(config, snaps, started, new Date());
    if (r.due && startReview()) writeFileSync(path, JSON.stringify(r.started, null, 2) + "\n");
  }
  for (const { role, at } of feedbackDue(config, snaps)) {
    const seenPath = join(stateDir, `poke-${role}`);
    const seen = existsSync(seenPath) ? readFileSync(seenPath, "utf8").trim() : "";
    if (seen && Date.parse(at) <= Date.parse(seen)) continue;
    if (await start(role, at)) writeFileSync(seenPath, at + "\n");
  }
}

/**
 * `crew app token --slug <s> --repo <owner/name> [--workflows]`: print an installation
 * token, from a cache while it has ten minutes left. What a run calls, outside
 * its sessions, to keep the token file their gh wrapper reads fresh.
 */
export async function cmdAppToken(slug: string, repo: string, workflows = false): Promise<number> {
  const dir = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "crew");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `token-${githubHost()}-${slug}-${repo.replace("/", "_")}${workflows ? "-workflows" : ""}.json`);
  let cache: CachedToken | null = null;
  try {
    cache = JSON.parse(readFileSync(path, "utf8")) as CachedToken;
  } catch {
    cache = null;
  }
  if (!tokenFresh(cache, Date.now())) {
    const creds = loadAppCredentials(resolveAppDir(slug, process.env, homedir()), slug, (p) => readFileSync(p, "utf8"));
    cache = await mintInstallationToken(creds, repo, workflows);
    writeFileSync(path, JSON.stringify(cache), { mode: 0o600 });
    chmodSync(path, 0o600);
  }
  process.stdout.write(cache!.token + "\n");
  return 0;
}
