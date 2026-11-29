#!/usr/bin/env node
/**
 * The `crew` command line. Thin glue: every decision lives in the modules it
 * calls, which are tested; this file reads files, calls git and GitHub, and
 * prints.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkProject } from "./check.js";
import { parseConfig, type Config, type RepoPath } from "./config.js";
import { fetchSnapshots, operatorOctokit } from "./github.js";
import { computeStatus, formatStatus } from "./status.js";

const USAGE = `usage: crew <command> [options]

commands:
  check    validate crew.yaml against the project's files
  status   list open agent PRs with their loop state

options:
  --root <dir>             the control repo's checkout (default: .)
  --config <file>          the config (default: <root>/.crew/crew.yaml, else <root>/crew.yaml)
  --checkout <alias=dir>   (check) a local checkout of another project repo; repeatable`;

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

async function cmdStatus(config: Config): Promise<number> {
  const snaps = await fetchSnapshots(operatorOctokit(), config);
  console.log(formatStatus(config, computeStatus(config, snaps)));
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      root: { type: "string", default: "." },
      config: { type: "string" },
      checkout: { type: "string", multiple: true, default: [] },
      help: { type: "boolean", short: "h" },
    },
  });
  const [cmd] = positionals;
  if (values.help || !cmd) {
    console.log(USAGE);
    return cmd || values.help ? 0 : 2;
  }
  const root = resolve(values.root);
  const config = loadConfig(root, values.config);
  switch (cmd) {
    case "check":
      return cmdCheck(root, config, values.checkout);
    case "status":
      return cmdStatus(config);
    default:
      fail(`unknown command "${cmd}"\n${USAGE}`);
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => fail(e instanceof Error ? e.message : String(e)),
);
