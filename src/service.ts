/**
 * The pure half of `crew service`: its config file, which schedule entries
 * are due, and the command and unit each one runs. The daemon that acts on
 * them is `daemon.ts`.
 *
 * The service is told only where each project's control repo is. Everything
 * about a team, its roles and its schedule included, is read from that repo's
 * crew.yaml at the default branch, so changing the team is a reviewed PR and
 * never a redeploy.
 */
import { join, posix } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { authors, SCHEDULED_COMMANDS, type Config } from "./config.js";
import { nextRun } from "./cron.js";

/** One project as the service runs it: every path resolved. */
export interface ServiceProject {
  /** Short name: the default state dir and unit prefix. The repo's name unless given. */
  name: string;
  /** The control repo, `owner/name`. */
  repo: string;
  /**
   * The service's own clone of the control repo, `<stateDir>/repo`, cloned
   * on first start. The roles' worktrees are added to it, never to anyone's
   * own checkout, so no branch an agent has out is locked in theirs.
   */
  checkout: string;
  /** Where config and prompts are read. Absent: the checkout's `origin/HEAD`. */
  ref?: string;
  /** The config's path in the repo. Absent: `.crew/crew.yaml`, else `crew.yaml`. */
  config?: string;
  /** Runs, the lock, poke's debounce files and the service's own schedule record. */
  stateDir: string;
  /** Each role's persistent worktree, `{role}` substituted. */
  worktrees: string;
  /** A schedule key `k` runs as the user unit `<unitPrefix><k>`. */
  unitPrefix: string;
  /** A run's `RuntimeMaxSec`. */
  timeout: string;
}

/** The service's configuration, resolved. */
export interface ServiceConfig {
  /** How often the schedule is checked. */
  pollSeconds: number;
  /** How often each control repo is fetched and its crew.yaml read again. */
  fetchMinutes: number;
  projects: ServiceProject[];
}

export type ServiceParseResult = { ok: true; config: ServiceConfig } | { ok: false; errors: string[] };

const name = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/, "a lowercase name");

const ProjectEntry = z.object({
  repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/, "the control repo as owner/name"),
  name: name.optional(),
  // Gone: a checkout of the operator's had the agents' worktrees added to it.
  checkout: z.never({ error: "gone: the service clones the repo into <stateDir>/repo and owns it, so remove checkout" }).optional(),
  ref: z.string().min(1).optional(),
  config: z
    .string()
    .refine((p) => !posix.isAbsolute(p) && !posix.normalize(p).startsWith(".."), "a path inside the control repo")
    .optional(),
  stateDir: z.string().min(1).optional(),
  worktrees: z.string().includes("{role}", { message: "worktrees must contain {role}" }).optional(),
  unitPrefix: z.string().regex(/^[A-Za-z0-9:_.@-]*$/, "characters a unit name may have").optional(),
  timeout: z.string().regex(/^\d+(s|m|min|h|d)$/, "a systemd time span like 8h or 90min").default("8h"),
});

const ServiceSchema = z.object({
  /** Projects' state defaults to `<stateDir>/<name>`. Default: `~/.local/state/crew`. */
  stateDir: z.string().min(1).optional(),
  pollSeconds: z.number().int().positive().default(30),
  fetchMinutes: z.number().positive().default(5),
  projects: z.array(ProjectEntry).min(1, "list at least one project"),
});

/** `~` and `~/…` against `home`; anything else as is. */
function expand(path: string, home: string): string {
  return path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

/**
 * Parse and resolve the service's config. Rejects two projects with the same
 * name, which would share a state dir and unit names.
 */
export function parseServiceConfig(text: string, home: string): ServiceParseResult {
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch (e) {
    return { ok: false, errors: [`not valid YAML: ${(e as Error).message}`] };
  }
  const parsed = ServiceSchema.safeParse(doc ?? {});
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)) };
  }
  const s = parsed.data;
  const root = expand(s.stateDir ?? "~/.local/state/crew", home);
  const errors: string[] = [];
  const seen = new Map<string, number>();
  const projects = s.projects.map((e, i): ServiceProject => {
    const n = e.name ?? e.repo.split("/")[1]!.toLowerCase();
    if (seen.has(n)) errors.push(`projects.${i}: "${n}" is already projects.${seen.get(n)}'s name; give one a name:`);
    seen.set(n, i);
    const stateDir = expand(e.stateDir ?? join(root, n), home);
    const p: ServiceProject = {
      name: n,
      repo: e.repo,
      checkout: join(stateDir, "repo"),
      stateDir,
      worktrees: expand(e.worktrees ?? join(stateDir, "worktrees", "{role}"), home),
      unitPrefix: e.unitPrefix ?? `crew-${n}-`,
      timeout: e.timeout,
    };
    if (e.ref !== undefined) p.ref = e.ref;
    if (e.config !== undefined) p.config = e.config;
    return p;
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, config: { pollSeconds: s.pollSeconds, fetchMinutes: s.fetchMinutes, projects } };
}

/** When each schedule key last fired (or was first seen), ISO-8601. */
export type FiredAt = Record<string, string>;

/**
 * The schedule keys due at `now`, and the record to keep. A key is due when
 * one of its slots has passed since it last fired, so a slot missed while
 * the host slept or the service was down runs once on return, however many
 * were missed (systemd's `Persistent=`). A key seen for the first time waits
 * for its next slot rather than firing at once.
 */
export function dueKeys(schedule: Readonly<Record<string, string>>, fired: Readonly<FiredAt>, now: Date): { due: string[]; fired: FiredAt } {
  const due: string[] = [];
  const out: FiredAt = {};
  const stamp = now.toISOString();
  for (const [key, expr] of Object.entries(schedule)) {
    const last = Date.parse(fired[key] ?? "");
    if (Number.isNaN(last)) {
      out[key] = stamp;
      continue;
    }
    const next = nextRun(expr, new Date(last));
    if (next !== null && next.getTime() <= now.getTime()) {
      due.push(key);
      out[key] = stamp;
    } else {
      out[key] = fired[key]!;
    }
  }
  return { due, fired: out };
}

/** What a schedule key does: a run in its own unit, or poke, which the service does itself. */
export type Job = { kind: "run"; unit: string; args: string[] } | { kind: "poke" };

/** The `crew` arguments every run of `p` takes. */
export function runFlags(p: ServiceProject): string[] {
  return [
    "--root", p.checkout,
    "--state", p.stateDir,
    "--worktrees", p.worktrees,
    ...(p.ref !== undefined ? ["--ref", p.ref] : []),
    ...(p.config !== undefined ? ["--config", join(p.checkout, p.config)] : []),
  ];
}

/**
 * The job for schedule key `key` (or for a role poke starts). An author runs
 * `crew work <role>`; `review` and `sweep` run themselves.
 *
 * @throws for a key that is neither an author role nor a scheduled command.
 */
export function jobFor(p: ServiceProject, config: Config, key: string): Job {
  if (key === "poke") return { kind: "poke" };
  const unit = `${p.unitPrefix}${key}`;
  if (authors(config).some(([n]) => n === key)) return { kind: "run", unit, args: ["work", key, ...runFlags(p)] };
  if ((SCHEDULED_COMMANDS as readonly string[]).includes(key)) return { kind: "run", unit, args: [key, ...runFlags(p)] };
  throw new Error(`${p.name}: schedule key "${key}" is not an author role or one of ${SCHEDULED_COMMANDS.join(", ")}`);
}

/**
 * The `systemd-run` argv that starts a run as a transient user service. A
 * named unit is how a run is not started twice (systemd refuses a second unit
 * of the same name while the first is loaded), and it outlives the service,
 * so restarting or upgrading the service never kills a run partway.
 */
export function transientUnitArgv(o: {
  unit: string;
  description: string;
  timeout: string;
  env: Readonly<Record<string, string>>;
  argv: readonly string[];
}): string[] {
  return [
    "systemd-run", "--user", "--unit", o.unit, "--collect", "--quiet",
    "--description", o.description,
    "-p", `RuntimeMaxSec=${o.timeout}`,
    ...Object.entries(o.env).flatMap(([k, v]) => ["--setenv", `${k}=${v}`]),
    "--", ...o.argv,
  ];
}

const PASSED_ON = /^(PATH|HOME|USER|LANG|LC_[A-Z]+|TZ|TZDIR|SSL_CERT_FILE|NIX_SSL_CERT_FILE|NIX_PATH|NIX_LD|NIX_LD_LIBRARY_PATH|DBUS_SESSION_BUS_ADDRESS|XDG_[A-Z_]+|CREW_[A-Z_]+|GH_HOST|NODE_EXTRA_CA_CERTS)$/;

/**
 * The environment a run is started with: what it needs to find its tools,
 * Claude Code, GitHub and the App key, and to start its own scopes. A transient unit
 * would otherwise get the user manager's bare environment. Nothing else is
 * passed, the operator's GitHub tokens least of all.
 */
export function jobEnv(base: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && PASSED_ON.test(k)) out[k] = v;
  return out;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * `crew service --plan`'s lines for one project: each schedule key's next
 * run and what it does, soonest first. Times are local; a run not today
 * shows its date.
 */
export function describeSchedule(p: ServiceProject, config: Config, now: Date): string[] {
  const keys = Object.keys(config.schedule);
  if (keys.length === 0) return ["  nothing scheduled: crew.yaml has no schedule:"];
  const width = Math.max(...keys.map((k) => k.length));
  const sameDay = (d: Date) => d.toDateString() === now.toDateString();
  return keys
    .map((key) => ({ key, next: nextRun(config.schedule[key]!, now) }))
    .sort((a, b) => (a.next?.getTime() ?? Infinity) - (b.next?.getTime() ?? Infinity))
    .map(({ key, next }) => {
      const hhmm = next && `${pad2(next.getHours())}:${pad2(next.getMinutes())}`;
      const date = next && `${next.getFullYear()}-${pad2(next.getMonth() + 1)}-${pad2(next.getDate())}`;
      const time = next === null ? "never" : sameDay(next) ? hhmm : `${date} ${hhmm}`;
      const job = jobFor(p, config, key);
      const what =
        job.kind === "poke"
          ? "poke: start a role when a human is waiting on it, and a review pass when a PR is"
          : `${job.args.slice(0, job.args[0] === "work" ? 2 : 1).join(" ")}  (${job.unit})`;
      return `  ${time}  ${key.padEnd(width)}  ${what}`;
    });
}
