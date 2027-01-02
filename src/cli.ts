#!/usr/bin/env node
/**
 * The `crew` command line. Thin glue: every decision lives in the modules it
 * calls, which are tested; this file reads files, calls git and GitHub, and
 * prints.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { Octokit } from "@octokit/rest";
import { fetchGhData } from "./dashboard/ghdata.js";
import { GitHubPrClient } from "./dashboard/prclient.js";
import { GitRef } from "./dashboard/project.js";
import { WayfinderRunSource } from "./dashboard/runs.js";
import { createDashboard, createMultiDashboard, listen, parseListen, type DashboardOptions, type NamedProject } from "./dashboard/server.js";
import { APPROVER_PERMISSIONS, appManifest, defaultAppName, manifestFormHtml, manifestPostUrl, saveAppCredentials, type AppConversion, type AppOwner } from "./app.js";
import { checkProject } from "./check.js";
import { planService, runService } from "./daemon.js";
import { parseServiceConfig } from "./service.js";
import { cmdAppToken, cmdPoke, cmdRun, defaultRef, defaultStateDir, runConfig } from "./commands.js";
import { authorNames } from "./runner.js";
import { parseConfig, type Config, type RepoPath } from "./config.js";
import { appPermissions, permissionProblems } from "./appauth.js";
import { approverAccess, configAccess, fetchSnapshots, operatorAccess, operatorOctokit, type GitHubAccess } from "./github.js";
import { apiUrl } from "./host.js";
import { feedbackDue, formatPlan, planReview, planWork } from "./plan.js";
import { setupProject } from "./setup.js";
import { computeStatus, formatStatus } from "./status.js";

const USAGE = `usage: crew <command> [options]

commands:
  check    validate crew.yaml against the project's files
  setup    create the labels and each role's log issue on GitHub, as your gh login; only what is missing
  status   list open agent PRs with their loop state
  dry-run review | work <role> | poke
           what that pass would do next; reads GitHub, changes nothing
  work <role>  one authoring session for <role>, then the review pass if a PR is waiting
  review       the review pass: drive every waiting agent PR through review
  sweep        the reviewer's sweep over whatever the loop missed
  retro        the team's retro: an author fixes what the last days of runs show went wrong
  poke [--unit-prefix crew-<project>-]
           start <prefix><role>.service for each role a human is waiting on
  app token --slug <s> --repo <owner/name> [--workflows]
           print an App installation token (cached); what a run calls to keep its sessions' token fresh
  app create [--approver] [--name <n>] [--org <o>] [--port 3999] [--dir <d>]
           create crew's GitHub App (manifest flow); saves its key under --dir.
           --approver: the second, opt-in App that approves PRs (github.approver)
  app check
           the config's Apps are installed on every repo, with exactly crew's permissions
  serve [--port 4177 | --listen <host:port>] [--ref <ref>] [--runs <dir>] [--runs-layout wayfinder] [--open-prs]
           the dashboard, on 127.0.0.1 unless --listen says otherwise (design 02); reads config
           at the default branch. It has no login: listen elsewhere only on a network you trust.
           --allow-host <name>: also answer requests for this host name (a proxy's, such as
           tailscale serve's gantz.tailnet.ts.net); repeatable
           --open-prs: a proposal (config edit, backlog move) opens a real PR under your gh login;
           without it, proposals are only recorded
  serve --service [--config <service.yaml>] [--port 4177 | --listen <host:port>] [--open-prs]
           one dashboard for every project crew service runs, each under /p/<name>/, read from
           the service's own clones (which it keeps fetched) and its runs
  service [--config <service.yaml>] [--plan]
           run every listed project's team on the schedule in its crew.yaml (design 03);
           --plan prints each project's next runs and starts nothing.
           Default config: $XDG_CONFIG_HOME/crew/service.yaml

options:
  --root <dir>             the control repo's checkout (default: .)
  --config <file>          the config (default: <root>/.crew/crew.yaml, else <root>/crew.yaml)
  --checkout <alias=dir>   (check) a local checkout of another project repo; repeatable
  --ref <ref>              (work, review, sweep, poke) where config and prompts are read (default: origin/HEAD)
  --state <dir>            (work, review, sweep, poke) runs, lock and gh config (default: ~/.local/state/crew/<project>)
  --worktrees <path>       (work, review, sweep) per-role worktree, {role} substituted (default: <state>/worktrees/{role})

environment:
  GH_HOST                  the GitHub to use when it is not github.com, e.g. github.example.com`;

function loadConfig(root: string, configPath: string | undefined): Config {
  const path =
    configPath ?? [join(root, ".crew", "crew.yaml"), join(root, "crew.yaml")].find((p) => existsSync(p));
  if (!path || !existsSync(path)) fail(`no config found (looked for .crew/crew.yaml and crew.yaml in ${root})`);
  const r = parseConfig(readFileSync(path, "utf8"));
  if (!r.ok) fail(`${path} is invalid:\n${r.errors.map((e) => `  ${e}`).join("\n")}`);
  return r.config;
}

function trackedFiles(dir: string, repo: string): RepoPath[] {
  const out = execFileSync("git", ["-C", dir, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 256 << 20 });
  return out
    .split("\0")
    .filter(Boolean)
    .map((path) => ({ repo, path }));
}

function fail(msg: string): never {
  process.stderr.write(`crew: ${msg}\n`);
  process.exit(2);
}

function cmdCheck(root: string, config: Config, checkouts: string[]): number {
  const dirs = new Map<string, string>([[config.repos[0]!, root]]);
  for (const c of checkouts) {
    const [alias, dir] = c.split("=", 2);
    const repo = config.repos.find((r) => r.split("/")[1] === alias);
    if (!repo || !dir) fail(`--checkout ${c}: expected <alias>=<dir> naming one of ${config.repos.join(", ")}`);
    dirs.set(repo, resolve(dir));
  }
  const files = [...dirs].flatMap(([repo, dir]) => trackedFiles(dir, repo));
  const unchecked = config.repos.filter((r) => !dirs.has(r));
  const problems = checkProject(config, { files, unchecked, fileExists: (p) => existsSync(join(root, p)) });

  for (const p of problems) console.log(`${p.level}: ${p.message}`);
  for (const r of unchecked) console.log(`note: ${r} has no --checkout; its pathspecs were not checked`);
  const errors = problems.filter((p) => p.level === "error").length;
  console.log(errors ? `${errors} error(s)` : `ok: ${config.project}, ${files.length} files checked`);
  return errors ? 1 : 0;
}

/** GitHub access for `config`: as its App when it names one, else as the operator. */
async function access(config: Config): Promise<GitHubAccess> {
  return configAccess(config);
}

/**
 * `crew app check`: the App is installed on every project repo, its live
 * permissions are exactly crew's, and its posts are trusted (`agentLogins`).
 */
async function cmdAppCheck(config: Config): Promise<number> {
  if (!config.github.app) fail("the config names no github.app");
  const gh = await access(config);
  const problems = permissionProblems(gh.app!.permissions, appPermissions(config));
  if (!config.agentLogins.includes(gh.login)) {
    problems.push({ level: "warning", message: `agentLogins does not list ${gh.login}, so the App's review markers will be ignored` });
  }
  if (config.github.approver) {
    const approver = await approverAccess(config);
    const found = permissionProblems(approver.app!.permissions, APPROVER_PERMISSIONS);
    problems.push(...found.map((p) => ({ ...p, message: `${approver.login}: ${p.message}` })));
  }
  for (const p of problems) console.log(`${p.level}: ${p.message}`);
  const errors = problems.filter((p) => p.level === "error").length;
  console.log(errors ? `${errors} error(s)` : `ok: ${gh.login} is installed on ${config.repos.join(", ")} with crew's permissions`);
  return errors ? 1 : 0;
}

async function cmdStatus(config: Config): Promise<number> {
  const snaps = await fetchSnapshots(await access(config), config);
  console.log(formatStatus(config, computeStatus(config, snaps)));
  return 0;
}

/**
 * `crew dry-run`: the decisions a `review`, `work <role>` or `poke` pass would
 * make now, printed instead of acted on. Each PR advances by at most one
 * session, as wayfinder's `DRY_RUN=1 run-loop.sh` does.
 */
async function cmdDryRun(config: Config, args: string[]): Promise<number> {
  const [mode, role] = args;
  if (mode !== "review" && mode !== "work" && mode !== "poke") fail(`usage: crew dry-run review | work <role> | poke`);
  if (mode === "work" && config.roles[role ?? ""]?.kind !== "author") {
    const names = Object.entries(config.roles).filter(([, r]) => r.kind === "author").map(([n]) => n);
    fail(`crew dry-run work <role>: one of ${names.join(", ")}`);
  }
  const snaps = await fetchSnapshots(await access(config), config);
  if (mode === "poke") {
    const due = feedbackDue(config, snaps);
    if (due.length === 0) console.log("no role has a human's comment to answer");
    console.log(planReview(config, snaps).length ? "a review pass has PRs waiting" : "no PR is waiting for a review pass");
    for (const d of due) console.log(`${config.roles[d.role]?.title ?? d.role}: a human has the last word (newest ${d.at})`);
    return 0;
  }
  console.log(formatPlan(config, mode === "work" ? planWork(config, snaps, role!) : planReview(config, snaps)));
  return 0;
}

/**
 * Create crew's GitHub App through the manifest flow. Serves the manifest form
 * on localhost only (reach it over an SSH tunnel from a remote browser), then
 * receives GitHub's redirect, checks its state, exchanges the code and saves
 * the credentials. The code is single-use and the server stops after it.
 */
async function cmdAppCreate(opts: { name?: string; org?: string; port: string; dir: string; approver?: boolean }): Promise<number> {
  const port = Number(opts.port);
  const owner: AppOwner = opts.org ? { kind: "org", login: opts.org } : { kind: "user" };
  const name =
    opts.name ??
    defaultAppName(owner, owner.kind === "org" ? "" : (await operatorOctokit().rest.users.getAuthenticated()).data.login) +
      (opts.approver ? "-approver" : "");
  const state = randomBytes(16).toString("hex");
  const base = `http://localhost:${port}`;
  const manifest = appManifest({ name, url: "https://github.com/benj2468/crew", redirectUrl: `${base}/callback`, ...(opts.approver && { approver: true }) });
  const form = manifestFormHtml(manifest, manifestPostUrl(owner, state));

  return new Promise((done) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", base);
      if (url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(form);
        return;
      }
      if (url.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const code = url.searchParams.get("code");
      if (!code || url.searchParams.get("state") !== state) {
        res.writeHead(400, { "content-type": "text/plain" }).end("state mismatch or missing code; not exchanging it");
        return;
      }
      try {
        const { data } = await new Octokit({ baseUrl: apiUrl() }).rest.apps.createFromManifest({ code });
        const { keyPath, infoPath } = saveAppCredentials(opts.dir, data as unknown as AppConversion);
        const install = `${data.html_url}/installations/new`;
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(
          `<!doctype html><meta charset="utf-8"><title>crew App created</title><body style="font:16px system-ui;max-width:40rem;margin:3rem auto">` +
            `<h1>Created <code>${data.slug}</code></h1><p>Credentials saved on the server. Next, install it on a repo: ` +
            `choose <b>Only select repositories</b>.</p><p><a href="${install}">${install}</a></p></body>`,
        );
        console.log(`created App ${data.slug} (id ${data.id})`);
        console.log(`  key:  ${keyPath}`);
        console.log(`  info: ${infoPath}`);
        console.log(`install it, one repo at a time: ${install}`);
        server.close();
        done(0);
      } catch (e) {
        res.writeHead(500, { "content-type": "text/plain" }).end(`exchange failed: ${(e as Error).message}`);
        process.stderr.write(`crew: exchange failed: ${(e as Error).message}\n`);
        server.close();
        done(1);
      }
    });
    server.listen(port, "127.0.0.1", () => {
      console.log(`serving the manifest form on ${base}/ (localhost only)`);
      console.log(`from a remote browser, tunnel first: ssh -N -L ${port}:localhost:${port} <this host>`);
      console.log("waiting for GitHub's redirect…");
    });
  });
}

/** A `fetchGh` for one project: one App login per config, not one per page load; tokens refresh themselves. */
function ghFetcher(): DashboardOptions["fetchGh"] {
  let gh: { config: Config; access: Promise<GitHubAccess> } | undefined;
  return async (config, now) => {
    if (!gh || gh.config !== config) gh = { config, access: access(config) };
    try {
      return await fetchGhData(await gh.access, config, now);
    } catch (e) {
      gh = undefined;
      throw e;
    }
  };
}

/** Where `crew serve` listens: `--listen host:port`, else `--port` on 127.0.0.1. */
function serveAddress(listenSpec: string | undefined, portSpec: string | undefined): { host: string; port: number } {
  if (listenSpec !== undefined && portSpec !== undefined) fail("give --listen or --port, not both");
  if (listenSpec !== undefined) return parseListen(listenSpec) ?? fail(`--listen ${listenSpec}: not host:port`);
  const port = Number(portSpec ?? "4177");
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`--port ${portSpec}: not a port`);
  return { host: "127.0.0.1", port };
}

const isLoopback = (host: string) => /^(127\.\d+\.\d+\.\d+|::1|localhost)$/i.test(host);

/** Say where the dashboard is, and how to reach it. */
function announce(host: string, port: number, openPrs: boolean): void {
  const shown = host.includes(":") ? `[${host}]` : host;
  if (isLoopback(host)) {
    console.log(`crew dashboard on http://${shown}:${port}/ (loopback only)`);
    console.log(`from another machine: ssh -N -L ${port}:127.0.0.1:${port} <this host>, then open http://localhost:${port}/`);
  } else {
    console.log(`crew dashboard on http://${shown}:${port}/`);
    console.log(`WARNING: the dashboard has no login; anyone who can reach ${shown}:${port} can read it${openPrs ? " and open pull requests as your gh login" : ""}`);
  }
  console.log(openPrs ? "proposals open real pull requests, as your gh login" : "proposals are recorded, not sent (--open-prs sends them)");
}

/** Read GitHub as the operator for proposals, once, so a missing login fails at startup. */
function prClientFor(openPrs: boolean): DashboardOptions["prClient"] {
  if (!openPrs) return undefined;
  const octokit = operatorOctokit();
  return () => new GitHubPrClient((route, params) => octokit.request(route, params));
}

/**
 * `crew serve`: the dashboard (design 02), on 127.0.0.1 unless `--listen`
 * says otherwise. Config and prompts are read at the control repo's default
 * branch; a `--config` outside the repo is dev mode. Never writes the repo;
 * writes GitHub only with `--open-prs`, and then only a proposal's branch and
 * pull request, as the operator's own login (design 02), never as the agents'
 * App.
 *
 * With `--service`, every project in the service's config (`--config`, as
 * for `crew service`), each under `/p/<name>/`: read from the service's own
 * clone, which the service fetches, and the service's runs.
 */
async function cmdServe(opts: {
  root: string;
  port?: string;
  listen?: string;
  runs: string;
  layout: string;
  config?: string;
  ref?: string;
  openPrs: boolean;
  service: boolean;
  allowHosts: readonly string[];
}): Promise<number> {
  const { host, port } = serveAddress(opts.listen, opts.port);
  const extra = [...(isLoopback(host) ? [] : [host]), ...opts.allowHosts];
  const hosts = extra.length ? extra : undefined;
  const prClient = prClientFor(opts.openPrs);
  const log = (line: string) => process.stderr.write(`crew serve: ${line}\n`);

  if (opts.service) {
    const path = serviceConfigPath(opts.config);
    const r = parseServiceConfig(readFileSync(path, "utf8"), homedir());
    if (!r.ok) fail(`${path} is invalid:\n${r.errors.map((e) => `  ${e}`).join("\n")}`);
    const projects: NamedProject[] = r.config.projects.map((p) => {
      const options: NamedProject["options"] = { root: p.checkout, runs: new WayfinderRunSource(join(p.stateDir, "runs")), fetchGh: ghFetcher() };
      if (p.ref) options.ref = p.ref;
      if (p.config) options.configPath = p.config;
      if (prClient) options.prClient = prClient;
      return { name: p.name, options };
    });
    await listen(createMultiDashboard(projects, hosts ? { hosts, log } : { log }), port, host);
    announce(host, port, opts.openPrs);
    console.log(`projects from ${path}: ${projects.map((p) => p.name).join(", ")}`);
    return new Promise(() => {});
  }

  if (opts.layout !== "wayfinder") fail(`--runs-layout ${opts.layout}: only "wayfinder" exists so far`);
  const ref = opts.ref ?? GitRef.defaultRef(opts.root);
  const dash: DashboardOptions = { root: opts.root, ref, runs: new WayfinderRunSource(resolve(opts.runs)), fetchGh: ghFetcher(), log };
  if (hosts) dash.hosts = hosts;
  if (prClient) dash.prClient = prClient;
  if (opts.config !== undefined) {
    const abs = resolve(opts.config);
    const rel = relative(opts.root, abs);
    // A config inside the control repo is read at the ref like everything else, never from the working tree.
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) dash.configPath = rel.split(sep).join("/");
    else dash.externalConfig = abs;
  }
  await listen(createDashboard(dash), port, host);
  announce(host, port, opts.openPrs);
  console.log(`reading ${ref} of ${opts.root}`);
  if (dash.externalConfig) console.log(`dev mode: config from ${dash.externalConfig}`);
  return new Promise(() => {});
}

/** `crew service`'s config: `--config`, else `$XDG_CONFIG_HOME/crew/service.yaml`. Fails if it is missing. */
function serviceConfigPath(configPath: string | undefined): string {
  const path = resolve(configPath ?? join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "crew", "service.yaml"));
  if (!existsSync(path)) fail(`no service config at ${path}`);
  return path;
}

/** `crew service`: run the listed projects' teams, or with `--plan`, show what it would run. */
async function cmdService(configPath: string | undefined, plan: boolean): Promise<number> {
  const path = serviceConfigPath(configPath);
  const r = parseServiceConfig(readFileSync(path, "utf8"), homedir());
  if (!r.ok) fail(`${path} is invalid:\n${r.errors.map((e) => `  ${e}`).join("\n")}`);
  if (plan) return planService(r.config, new Date());
  return runService(r.config, (line) => process.stderr.write(`crew service: ${line}\n`));
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      root: { type: "string", default: "." },
      config: { type: "string" },
      checkout: { type: "string", multiple: true, default: [] },
      name: { type: "string" },
      org: { type: "string" },
      approver: { type: "boolean" },
      port: { type: "string" },
      dir: { type: "string", default: join(homedir(), ".config", "crew", "apps") },
      ref: { type: "string" },
      state: { type: "string" },
      worktrees: { type: "string" },
      slug: { type: "string" },
      workflows: { type: "boolean", default: false },
      repo: { type: "string" },
      "unit-prefix": { type: "string" },
      runs: { type: "string", default: join(homedir(), ".local", "state", "wayfinder-agents", "runs") },
      "runs-layout": { type: "string", default: "wayfinder" },
      plan: { type: "boolean", default: false },
      "open-prs": { type: "boolean", default: false },
      service: { type: "boolean", default: false },
      listen: { type: "string" },
      "allow-host": { type: "string", multiple: true, default: [] },
      help: { type: "boolean", short: "h" },
    },
  });
  const [cmd] = positionals;
  if (values.help || !cmd) {
    console.log(USAGE);
    return cmd || values.help ? 0 : 2;
  }
  if (cmd === "service") return cmdService(values.config, values.plan);
  if (cmd === "app" && positionals[1] === "create") return cmdAppCreate({ ...values, port: values.port ?? "3999" });
  if (cmd === "app" && positionals[1] === "token") {
    if (!values.slug || !values.repo) fail("usage: crew app token --slug <s> --repo <owner/name>");
    return cmdAppToken(values.slug, values.repo, values.workflows);
  }
  if (cmd === "work" || cmd === "review" || cmd === "sweep" || cmd === "retro" || cmd === "poke") {
    const root = resolve(values.root);
    const ref = values.ref ?? defaultRef(root);
    const { config, source } = runConfig(root, ref, values.config);
    const stateDir = resolve(values.state ?? defaultStateDir(config.project));
    const o = {
      root,
      ref,
      config,
      configSource: source,
      stateDir,
      worktrees: values.worktrees ?? join(stateDir, "worktrees", "{role}"),
    };
    if (cmd === "poke") return cmdPoke(o, values["unit-prefix"] ?? `crew-${config.project}-`);
    if (cmd === "work") {
      const role = positionals[1];
      if (config.roles[role ?? ""]?.kind !== "author") fail(`usage: crew work <${authorNames(config).join("|")}>`);
      return cmdRun(o, "work", role);
    }
    return cmdRun(o, cmd);
  }
  const root = resolve(values.root);
  if (cmd === "serve") {
    return cmdServe({
      root,
      runs: values.runs,
      layout: values["runs-layout"],
      openPrs: values["open-prs"],
      service: values.service,
      ...(values.port !== undefined && { port: values.port }),
      ...(values.listen !== undefined && { listen: values.listen }),
      allowHosts: values["allow-host"],
      ...(values.config !== undefined && { config: values.config }),
      ...(values.ref !== undefined && { ref: values.ref }),
    });
  }
  const config = loadConfig(root, values.config);
  if (cmd === "app") {
    if (positionals[1] !== "check") fail(`unknown app command "${positionals[1] ?? ""}"\n${USAGE}`);
    return cmdAppCheck(config);
  }
  switch (cmd) {
    case "check":
      return cmdCheck(root, config, values.checkout);
    case "setup":
      await setupProject(await operatorAccess(), config, console.log);
      return 0;
    case "status":
      return cmdStatus(config);
    case "dry-run":
      return cmdDryRun(config, positionals.slice(1));
    default:
      fail(`unknown command "${cmd}"\n${USAGE}`);
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => fail(e instanceof Error ? e.message : String(e)),
);
