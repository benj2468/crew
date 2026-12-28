/**
 * The impure half of a run: the {@link LoopPorts} that `loop.ts` drives,
 * backed by GitHub, git worktrees and Agent SDK sessions on this host.
 *
 * A run reads its prompts (and settings) from the control repo at `ref`,
 * never from a working tree, so an agent cannot change its own rules until a
 * human merges the change. Everything it does is logged under
 * `<state>/runs/<date>/<HHMMSS>-<cmd>/` in the layout the dashboard reads.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, createWriteStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { authors, promptFiles, type Config, type MergeMethod } from "./config.js";
import {
  botIdentity,
  configAccess,
  editPrLabels,
  fetchBoard,
  fetchSnapshot,
  fetchSnapshots,
  closePr,
  mergePr,
  approvePr,
  approverAccess,
  postComment,
  type GitHubAccess,
} from "./github.js";
import { beansSettings, listBeans, type Bean } from "./dashboard/beans.js";
import { GitRef } from "./dashboard/project.js";
import { githubHost } from "./host.js";
import type { LoopPorts } from "./loop.js";
import type { PrRef } from "./plan.js";
import { freeGbAt, pruneCaches } from "./prune.js";
import { linkShared } from "./shared.js";
import { contextBlock, parseResult, sessionSystemPrompt, taskMessage } from "./prompt.js";
import { endLine, findOnPath, ghWrapperScript, gitEnv, loopLogLine, runDirFor, sessionEnv, sessionStem, startLine, type SessionIdentity } from "./runtime.js";
import { durationMs, runSession } from "./session.js";
import type { RunResult, Task } from "./task.js";

/** Where and how a run happens. */
export interface RunOptions {
  config: Config;
  /** The control repo's checkout. Only its git objects are read, and worktrees are added from it. */
  root: string;
  /** The ref prompts are read at and worktrees start from, e.g. `origin/main`. */
  ref: string;
  /** crew's state for this project: runs, lock, gh config. */
  stateDir: string;
  /** Worktree path per role, with `{role}` substituted. */
  worktrees: string;
  /** The command, for the run dir and log tag. */
  cmd: string;
  role?: string;
  /** argv that prints a fresh App token (for the sessions' gh wrapper). Required when the config names an App. */
  tokenCommand?: string[];
}

/** How long a run waits out one GitHub rate limit before failing: nobody asks again for it until its next slot. */
export const RATE_LIMIT_WAIT_MS = 10 * 60_000;

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: 256 << 20,
    stdio: ["ignore", "pipe", "pipe"],
    env: gitEnv(process.env),
  });

/** A file's contents in `root` at `ref`. */
export function showAt(root: string, ref: string, path: string): string {
  try {
    return git(root, "show", `${ref}:${path}`);
  } catch {
    throw new Error(`${path} does not exist at ${ref}`);
  }
}

/** The beans committed in `root` at `ref`, or null if the project has no `.beans.yml` and so keeps its backlog in GitHub issues. */
export function beansAt(root: string, ref: string): Bean[] | null {
  const at = new GitRef(root, ref);
  const settings = at.readFile(".beans.yml");
  if (settings === null) return null;
  return listBeans(at.files("").map((f) => f.path), (p) => at.readFile(p), beansSettings(settings).dir);
}

/** A run in progress: the loop's ports, plus where it logs. */
export class Run implements LoopPorts {
  readonly runDir: string;
  readonly #tag: string;
  #baseSha = "";
  #access!: GitHubAccess;
  #identity: SessionIdentity = {};
  #scope = false;
  #settingsPath: string | undefined;
  /** Holds the `gh` whose token may push workflows, for the roles that may. */
  #workflowsBinDir: string | undefined;

  private constructor(readonly opts: RunOptions) {
    const now = new Date();
    this.runDir = join(opts.stateDir, "runs", runDirFor(now, opts.cmd, opts.role));
    this.#tag = `${opts.cmd}${opts.role ? ` ${opts.role}` : ""}`;
  }

  /**
   * Fetch, check the host and GitHub are fit to run on, and set up the
   * sessions' identity.
   *
   * @throws when disk is short, GitHub is unreachable, or a role has no log issue.
   */
  static async start(opts: RunOptions): Promise<Run> {
    const run = new Run(opts);
    const { config, root, ref, stateDir } = opts;
    mkdirSync(run.runDir, { recursive: true });
    git(root, "fetch", "-q", "origin");
    run.#baseSha = git(root, "rev-parse", `${ref}^{commit}`).trim();

    run.#ensureDisk();

    try {
      execFileSync("systemd-run", ["--user", "--scope", "--quiet", "true"], { stdio: "ignore" });
      run.#scope = true;
    } catch {
      run.log("warn: no systemd user manager (enable linger); running without a memory cap");
    }

    run.#access = await configAccess(config, {
      maxWaitMs: RATE_LIMIT_WAIT_MS,
      onWait: (ms) => run.log(`GitHub rate limit: waiting ${Math.ceil(ms / 1000)} s`),
    });
    if (config.github.app) {
      if (!opts.tokenCommand) throw new Error("the config names an App, but no token command was given");
      const tokenCommand = opts.tokenCommand;
      const binDir = join(run.runDir, "bin");
      run.#workflowsBinDir = join(run.runDir, "bin-workflows");
      const ghConfigDir = join(stateDir, "gh-config");
      mkdirSync(ghConfigDir, { recursive: true });
      const gh = findOnPath("gh", process.env.PATH);
      if (!gh) throw new Error("gh is not on PATH; sessions need it to act as the App");
      const wrap = (dir: string, extra: string[]) => {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "gh"), ghWrapperScript({ tokenCommand: [...tokenCommand, ...extra], gh, ghConfigDir, host: githubHost() }), { mode: 0o755 });
      };
      wrap(binDir, []);
      wrap(run.#workflowsBinDir, ["--workflows"]);
      run.#identity = { binDir, ghConfigDir, git: await botIdentity(run.#access, config.repos[0]!, config.github.app) };
    }
    if (config.env.buildJobs !== undefined) run.#identity.buildJobs = config.env.buildJobs;
    run.#identity.bashTimeoutMs = durationMs(config.limits.runTimeout);

    if (config.env.settings) {
      run.#settingsPath = join(run.runDir, "settings.json");
      writeFileSync(run.#settingsPath, showAt(root, ref, config.env.settings));
    }

    const board = await fetchBoard(run.#access, config);
    const missing = Object.keys(config.roles).filter((r) => board.logIssues[r] === undefined);
    if (missing.length) {
      throw new Error(`no open log issue for ${missing.map((r) => config.roles[r]!.title ?? r).join(", ")} (an issue labelled ${config.labels.log}, titled "Agent log: <title>"); create it with \`crew setup\``);
    }
    run.log(`agents from ${ref} (${run.#baseSha}), as ${run.#access.login}, logs in ${run.runDir}`);
    return run;
  }

  log(line: string): void {
    const text = loopLogLine(new Date(), this.#tag, line);
    appendFileSync(join(this.runDir, "loop.log"), text + "\n");
    process.stderr.write(text + "\n");
  }

  snapshots() {
    return fetchSnapshots(this.#access, this.opts.config);
  }

  snapshot(pr: PrRef) {
    return fetchSnapshot(this.#access, this.opts.config, pr);
  }

  editLabels(pr: PrRef, add: string[], remove: string[]) {
    return editPrLabels(this.#access, pr, add, remove);
  }

  comment(pr: PrRef, body: string) {
    return postComment(this.#access, pr, body);
  }

  close(pr: PrRef) {
    return closePr(this.#access, pr);
  }

  merge(pr: PrRef, sha: string, method: MergeMethod) {
    return mergePr(this.#access, pr, sha, method);
  }

  async approve(pr: PrRef, sha: string, body: string) {
    await approvePr(await approverAccess(this.opts.config), pr, sha, body);
  }

  sleep(ms: number) {
    return new Promise<void>((r) => setTimeout(r, ms));
  }

  /**
   * Clear the build caches when free space is below `env.prune.belowGb`. Called
   * only between sessions, under the run's lock, so nothing is building.
   *
   * @throws when less than `env.minFreeGb` is free even so.
   */
  #ensureDisk(): void {
    const { config, stateDir, worktrees } = this.opts;
    const wtParent = dirname(worktrees.replaceAll("{role}", "x"));
    mkdirSync(wtParent, { recursive: true });
    let freeGb = freeGbAt(wtParent);
    const prune = config.env.prune;
    if (prune && freeGb < prune.belowGb) {
      const removed = pruneCaches(config, worktrees, join(stateDir, "shared"));
      freeGb = freeGbAt(wtParent);
      this.log(`only had < ${prune.belowGb}G free: cleared ${removed.length} build cache(s), now ${freeGb.toFixed(1)}G`);
    }
    const minFree = config.env.minFreeGb ?? 6;
    if (freeGb < minFree) throw new Error(`only ${freeGb.toFixed(1)}G free under ${wtParent} (< ${minFree}G); free space first`);
  }

  /** Reset a role's worktree to the base, keeping untracked-ignored caches (target/, .venv). */
  #worktree(role: string): string {
    const wt = this.opts.worktrees.replaceAll("{role}", role);
    if (!existsSync(wt)) {
      git(this.opts.root, "worktree", "add", "-q", "--detach", wt, this.#baseSha);
    } else {
      git(wt, "reset", "-q", "--hard");
      git(wt, "clean", "-qfd");
      git(wt, "checkout", "-q", "--detach", this.#baseSha);
    }
    for (const { path, action } of linkShared(wt, join(this.opts.stateDir, "shared"), this.opts.config.env.sharedDirs)) {
      if (action !== "ok") this.log(`${role}: ${path} ${action} as the shared ${path}`);
    }
    return wt;
  }

  async session(task: Task): Promise<RunResult | null> {
    const { config, root, ref } = this.opts;
    const role =
      task.mode === "review" || task.mode === "sweep"
        ? Object.entries(config.roles).find(([, r]) => r.kind === "reviewer")![0]
        : task.mode === "work" || task.mode === "peer-review"
          ? task.role
          : task.author;
    const r = config.roles[role]!;
    const title = r.title ?? role;
    // Again before each session: a review run can last hours and fill the disk itself.
    this.#ensureDisk();
    const wt = this.#worktree(role);

    const board = await fetchBoard(this.#access, config);
    const today = new Date().toISOString().slice(0, 10);
    const message = taskMessage(config, task, contextBlock(config, { role, board, beans: beansAt(root, this.#baseSha), baseRef: ref, baseSha: this.#baseSha, today }));
    const system = sessionSystemPrompt(promptFiles(config, role).map((f) => showAt(root, ref, f.path)));

    const stem = join(this.runDir, sessionStem(new Date(), title));
    writeFileSync(`${stem}.task`, message + "\n");
    this.log(startLine(title, r.model, message.split("\n", 1)[0]!));

    const readOnly = task.mode === "peer-review";
    const identity = { ...this.#identity };
    if (r.kind === "author" && r.workflows && !readOnly && this.#workflowsBinDir) identity.binDir = this.#workflowsBinDir;
    let settingsPath = this.#settingsPath;
    if (r.kind === "author" && r.settings) {
      settingsPath = join(this.runDir, `settings-${role}.json`);
      writeFileSync(settingsPath, showAt(root, ref, r.settings));
    }

    const home = homedir();
    const outcome = await runSession({
      cwd: wt,
      systemPrompt: system,
      prompt: message,
      model: r.model,
      ...(r.budgetUsd !== undefined && { budgetUsd: r.budgetUsd }),
      timeoutMs: durationMs(config.limits.runTimeout),
      env: sessionEnv(process.env, identity),
      wrap: {
        scope: this.#scope,
        worktree: wt,
        ...(config.env.memoryMax && { memoryMax: config.env.memoryMax }),
        ...(config.env.enter && { enter: config.env.enter }),
        ...(identity.binDir && { binDir: identity.binDir }),
      },
      ...(settingsPath && { settingsPath }),
      ...(process.env.CREW_CLAUDE_PATH && { executable: process.env.CREW_CLAUDE_PATH }),
      ...(process.env.CREW_CLAUDE_PLUGINS && { plugins: process.env.CREW_CLAUDE_PLUGINS.split(":") }),
      policy: {
        config,
        role,
        worktree: wt,
        tmpDirs: [...new Set([tmpdir(), "/tmp"])],
        secretPaths: [
          join(home, ".config", "crew"),
          join(home, ".config", "gh"),
          join(home, ".ssh"),
          join(home, ".cache", "crew"),
          join(this.opts.stateDir, "gh-config"),
        ],
        home,
        readOnly,
      },
      transcript: createWriteStream(`${stem}.jsonl`),
      stderr: createWriteStream(`${stem}.stderr`),
    });

    if (outcome.mcpServers.length) this.log(`WARN: ${title} session loaded MCP servers despite strictMcpConfig: ${outcome.mcpServers.join(", ")}`);
    if (outcome.error) this.log(`${title} session failed: ${outcome.error}`);
    if (outcome.denials) this.log(`${title}: the tool policy refused ${outcome.denials} call(s)`);
    const { allowed, denied } = outcome.prompts;
    if (allowed || denied) this.log(`${title}: crew answered ${allowed + denied} permission prompt(s): ${allowed} allowed, ${denied} denied`);
    const resultLine = (outcome.finalText ?? "").split("\n").filter((l) => l.startsWith("RESULT:")).at(-1) ?? null;
    this.log(endLine(title, outcome.exit, outcome.costUsd, resultLine));
    return parseResult(outcome.finalText ?? "");
  }
}

/** The author roles, for usage messages. */
export function authorNames(config: Config): string[] {
  return authors(config).map(([n]) => n);
}
