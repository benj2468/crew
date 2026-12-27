/**
 * `crew service`: one long-running process that runs every listed project's
 * team on the schedule in its crew.yaml. The impure half; the decisions are
 * `service.ts`'s.
 *
 * Each tick it fetches the control repos that are due a fetch and reads their
 * crew.yaml at the default branch again, so a merged change to the team or
 * its schedule takes effect within `fetchMinutes`. Then it starts every
 * schedule key that is due: a run as its own transient user unit (named, so
 * it is never started twice, and outliving the service, so a restart or an
 * upgrade never cuts a run short), and poke in the service itself. Runs keep
 * their own lock, so the service only decides when to start them.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { defaultRef, poke, runConfig, selfArgv } from "./commands.js";
import type { Config } from "./config.js";
import { configAccess, type GitHubAccess } from "./github.js";
import { githubUrl } from "./host.js";
import { cacheDirs, freeGbAt, removeUnderLock } from "./prune.js";
import { gitEnv } from "./runtime.js";
import { describeSchedule, dueKeys, jobEnv, jobFor, transientUnitArgv, type FiredAt, type ServiceConfig, type ServiceProject } from "./service.js";

type Log = (line: string) => void;

/** How a run is started; `running` means one under that name has not finished. */
interface Launcher {
  start(unit: string, description: string, timeout: string, args: string[]): "started" | "running" | "failed";
}

/** Runs as transient systemd user units: the usual case, on a host with linger. */
class UnitLauncher implements Launcher {
  constructor(readonly log: Log) {}
  start(unit: string, description: string, timeout: string, args: string[]) {
    if (spawnSync("systemctl", ["--user", "is-active", "--quiet", `${unit}.service`]).status === 0) return "running";
    const argv = transientUnitArgv({ unit, description, timeout, env: jobEnv(process.env), argv: [...selfArgv(), ...args] });
    const r = spawnSync(argv[0]!, argv.slice(1), { encoding: "utf8" });
    if (r.status === 0) return "started";
    const err = (r.stderr || r.error?.message || "").trim();
    if (/already loaded|fragment file/i.test(err)) {
      // A unit file of that name (say, the old timers module's) is in the way.
      const frag = spawnSync("systemctl", ["--user", "show", "-P", "FragmentPath", `${unit}.service`], { encoding: "utf8" }).stdout.trim();
      if (frag) {
        this.log(`could not start ${unit}: the unit file ${frag} has that name; remove it (the old timers) or set another unitPrefix`);
        return "failed";
      }
      // Lost a race with a run that started between the check and now.
      return "running";
    }
    this.log(`could not start ${unit}: ${err}`);
    return "failed";
  }
}

/** Runs as children, for a host with no systemd user manager. They end with the service. */
class ChildLauncher implements Launcher {
  readonly #running = new Map<string, ChildProcess>();
  constructor(readonly log: Log) {}
  start(unit: string, _description: string, _timeout: string, args: string[]) {
    if (this.#running.has(unit)) return "running";
    const [cmd, ...rest] = [...selfArgv(), ...args];
    const child = spawn(cmd!, rest, { stdio: ["ignore", "inherit", "inherit"] });
    this.#running.set(unit, child);
    child.on("exit", (code) => {
      this.#running.delete(unit);
      this.log(`${unit} exited ${code}`);
    });
    return "started";
  }
}

function git(args: string[]): string {
  const r = spawnSync("git", args, { encoding: "utf8", env: gitEnv(process.env), maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${(r.stderr || r.error?.message || "").trim()}`);
  return r.stdout;
}

/** One project's state in the service: its config as last read, and when. */
class Project {
  config: Config | undefined;
  #source = "";
  #fetchedAt = 0;
  #gh: { config: Config; access: Promise<GitHubAccess> } | undefined;

  constructor(
    readonly p: ServiceProject,
    readonly log: Log,
  ) {}

  get firedPath(): string {
    return join(this.p.stateDir, "service-schedule.json");
  }

  /** Clone the control repo if the checkout is not there yet (tried again each fetch until it is). */
  ensureCheckout(): void {
    if (existsSync(join(this.p.checkout, ".git"))) return;
    mkdirSync(dirname(this.p.checkout), { recursive: true });
    this.log(`cloning ${this.p.repo} into ${this.p.checkout}`);
    git(["clone", "-q", `${githubUrl()}/${this.p.repo}.git`, this.p.checkout]);
  }

  /**
   * Read crew.yaml at the ref; with `fetch`, fetch first. A config that no
   * longer parses is logged and the last good one kept, so a bad merge
   * cannot stop a team that is running.
   */
  reload(fetch: boolean): void {
    if (fetch) {
      try {
        git(["-C", this.p.checkout, "fetch", "-q", "origin"]);
      } catch (e) {
        // Still read what is there: on a full disk the config says what to prune.
        this.log((e as Error).message);
      }
    }
    try {
      const ref = this.p.ref ?? defaultRef(this.p.checkout);
      const { config, source } = runConfig(this.p.checkout, ref, this.p.config && join(this.p.checkout, this.p.config));
      if (this.config && JSON.stringify(config) !== JSON.stringify(this.config)) this.log(`config changed at ${source}`);
      if (!this.config) this.log(`config from ${source}`);
      this.config = config;
      this.#source = source;
    } catch (e) {
      this.log(`${this.config ? `keeping the config from ${this.#source}: ` : ""}${(e as Error).message}`);
    }
  }

  /**
   * Clear the build caches when space is short and no run holds the lock. A
   * run does this too, but on a full disk the service cannot start one: its
   * own writes fail first.
   */
  prune(): void {
    const prune = this.config?.env.prune;
    if (!prune || !existsSync(this.p.stateDir)) return;
    const freeGb = freeGbAt(this.p.stateDir);
    if (freeGb >= prune.belowGb) return;
    const dirs = cacheDirs(this.config!, this.p.worktrees, join(this.p.stateDir, "shared"));
    if (!dirs.length || !removeUnderLock(join(this.p.stateDir, "lock"), dirs)) return;
    this.log(`only ${freeGb.toFixed(1)}G free (< ${prune.belowGb}G): cleared ${dirs.length} build cache(s), now ${freeGbAt(this.p.stateDir).toFixed(1)}G`);
  }

  async tick(now: Date, fetchMs: number, launcher: Launcher): Promise<void> {
    try {
      this.prune();
    } catch (e) {
      this.log((e as Error).message);
    }
    if (now.getTime() - this.#fetchedAt >= fetchMs) {
      this.#fetchedAt = now.getTime();
      try {
        this.ensureCheckout();
        this.reload(true);
      } catch (e) {
        this.log((e as Error).message);
      }
    }
    const config = this.config;
    if (!config) return;

    let fired: FiredAt = {};
    try {
      fired = JSON.parse(readFileSync(this.firedPath, "utf8")) as FiredAt;
    } catch {
      // first start, or an unreadable record: every key waits for its next slot
    }
    const r = dueKeys(config.schedule, fired, now);
    mkdirSync(this.p.stateDir, { recursive: true });
    writeFileSync(this.firedPath, JSON.stringify(r.fired, null, 2) + "\n");

    for (const key of r.due) {
      const job = jobFor(this.p, config, key);
      if (job.kind === "poke") await this.poke(config, launcher);
      else this.launch(launcher, job.unit, job.args, key);
    }
  }

  launch(launcher: Launcher, unit: string, args: string[], why: string): "started" | "running" | "failed" {
    const what = args[0] === "work" ? `work ${args[1]}` : args[0]!;
    const out = launcher.start(unit, `crew ${this.p.name}: ${what}`, this.p.timeout, args);
    if (out === "started") this.log(`${why}: started ${unit} (${what})`);
    if (out === "running") this.log(`${why}: ${unit} is still running or queued; not starting another`);
    return out;
  }

  async poke(config: Config, launcher: Launcher): Promise<void> {
    if (!this.#gh || this.#gh.config !== config) this.#gh = { config, access: configAccess(config) };
    try {
      await poke(config, this.p.stateDir, await this.#gh.access, (role, at) => {
        const job = jobFor(this.p, config, role);
        return job.kind === "run" && this.launch(launcher, job.unit, job.args, `poke (a human commented at ${at})`) !== "failed";
      }, () => {
        const job = jobFor(this.p, config, "review");
        return job.kind === "run" && this.launch(launcher, job.unit, job.args, "poke (a PR is waiting for review)") === "started";
      });
    } catch (e) {
      this.#gh = undefined;
      this.log(`poke: ${(e as Error).message}`);
    }
  }
}

/** Whether runs can be transient user units (a user manager is reachable). */
function hasUserManager(): boolean {
  return spawnSync("systemd-run", ["--user", "--scope", "--quiet", "true"], { stdio: "ignore" }).status === 0;
}

/** Run the service until it is stopped. */
export async function runService(svc: ServiceConfig, log: Log): Promise<never> {
  const launcher: Launcher = hasUserManager() ? new UnitLauncher(log) : new ChildLauncher(log);
  if (launcher instanceof ChildLauncher) log("no systemd user manager: runs are children of the service and end with it");
  const projects = svc.projects.map((p) => new Project(p, (line) => log(`[${p.name}] ${line}`)));
  log(`running ${projects.map((p) => p.p.name).join(", ")}; checking every ${svc.pollSeconds}s`);
  for (;;) {
    for (const pr of projects) {
      try {
        await pr.tick(new Date(), svc.fetchMinutes * 60_000, launcher);
      } catch (e) {
        pr.log(`tick failed: ${(e as Error).stack ?? e}`);
      }
    }
    await sleep(svc.pollSeconds * 1000);
  }
}

/** `crew service --plan`: each project's config and next runs. Fetches nothing and starts nothing. */
export function planService(svc: ServiceConfig, now: Date): number {
  let bad = 0;
  for (const p of svc.projects) {
    console.log(`${p.name} (${p.repo}): ${p.checkout}, state ${p.stateDir}`);
    if (!existsSync(join(p.checkout, ".git"))) {
      console.log("  not cloned yet: the service clones it on start");
      continue;
    }
    try {
      const ref = p.ref ?? defaultRef(p.checkout);
      const { config, source } = runConfig(p.checkout, ref, p.config && join(p.checkout, p.config));
      console.log(`  config from ${source}`);
      for (const line of describeSchedule(p, config, now)) console.log(line);
    } catch (e) {
      bad++;
      console.log(`  error: ${(e as Error).message}`);
    }
  }
  return bad ? 1 : 0;
}
