/**
 * The team's configuration: `crew.yaml` in the project's control repo.
 *
 * Parsing checks everything decidable from the file alone (shapes, defaults,
 * cross-references between sections). Whatever needs the repo's files (do the
 * prompts exist, does a gate match any file) is `check.ts`'s job.
 */
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { isCron } from "./cron.js";

/** Where a session's Claude usage comes from. See design 01, "Backends". */
export const BACKEND_KINDS = ["claude-login", "oauth-token", "api-key"] as const;

/** How the reviewer posts. See design 01, "Communication". */
export const REVIEW_STYLES = ["comments", "github-review"] as const;

/** How a PR is merged, as GitHub names it. */
export const MERGE_METHODS = ["merge", "squash", "rebase"] as const;
export type MergeMethod = (typeof MERGE_METHODS)[number];

/**
 * Commands that may appear in `schedule:` besides author role names. `review`,
 * `sweep`, `retro` and `poke` are run by the orchestrator, not tied to one role.
 */
export const SCHEDULED_COMMANDS = ["review", "sweep", "retro", "poke"] as const;

/** The parsed, defaulted configuration. */
export type Config = z.infer<typeof ConfigSchema>;

/** An author role: writes code inside its lane, which the reviewer judges. */
export type AuthorRole = Extract<Config["roles"][string], { kind: "author" }>;

/** A reviewer role: reviews every agent PR, writes no code. */
export type ReviewerRole = Extract<Config["roles"][string], { kind: "reviewer" }>;

/** A path inside one of the project's repos. */
export interface RepoPath {
  /** `owner/name`, one of `Config.repos`. */
  repo: string;
  /** Repo-relative, `/`-separated, no leading `./`. */
  path: string;
}

/** A parsed pathspec: a glob scoped to one repo. */
export interface Pathspec {
  /** `owner/name`. */
  repo: string;
  /** A picomatch glob over repo-relative paths. */
  glob: string;
}

/** The outcome of {@link parseConfig}: the config, or every problem found. */
export type ParseResult = { ok: true; config: Config } | { ok: false; errors: string[] };

const roleName = z.string().regex(/^[a-z][a-z0-9-]*$/, "role names are lowercase kebab-case");

const author = z.object({
  kind: z.literal("author"),
  /** Prompt file, relative to the control repo's root. */
  prompt: z.string(),
  model: z.string(),
  /** Per-session spend cap (`maxBudgetUsd`). */
  budgetUsd: z.number().positive().optional(),
  /** Human-readable name used in comments and logs, e.g. `security-engineer`. */
  title: z.string().optional(),
  /**
   * What the role owns, in prose: the code, the invariants, and where its
   * edges are. The reviewer reads every lane, judges whether a PR leaves its
   * author's, and asks the roles whose lanes it touches for a peer review.
   */
  lane: z.string({ error: "a lane is a description of what the role owns, in prose" }).trim().min(1, "a lane cannot be empty"),
  /**
   * Backlog tags (beans' `tags`, e.g. `area::auth`) whose beans this role
   * owns, for the dashboard's backlog board. A bean tagged `agent::<role>`
   * is that role's without being listed here.
   */
  beanTags: z.array(z.string().min(1)).optional(),
  /**
   * A Claude Code settings file this role's sessions get instead of
   * `env.settings`, read the same way. For a role whose lane is files the
   * others are denied.
   */
  settings: z.string().optional(),
  /**
   * Let this role push changes to `.github/workflows/`. The App then needs
   * `workflows: write`, and every other role's sessions get a token without
   * it. A pushed workflow runs in the role's PR before any human reads it,
   * with whatever secrets the repo gives pull requests.
   */
  workflows: z.boolean().optional(),
  /**
   * Every PR of this role waits for a human once the reviewer approves it,
   * whatever it touches, and the approver App never approves one, not even
   * after a human hands it back.
   */
  humanApproval: z.boolean().optional(),
});

const reviewer = z.object({
  kind: z.literal("reviewer"),
  prompt: z.string(),
  model: z.string(),
  /**
   * The model for a review after a PR's first round, when it touches no gate:
   * checking that requested changes were made needs less than the first read.
   * Default: `model`.
   */
  reReviewModel: z.string().optional(),
  budgetUsd: z.number().positive().optional(),
  title: z.string().optional(),
});

/** The schema for `crew.yaml`, with every default applied. */
export const ConfigSchema = z.object({
  project: z.string().min(1),
  /** `owner/name`. The first entry is the control repo. */
  repos: z.array(z.string().regex(/^[^/\s]+\/[^/\s]+$/, "repos are owner/name")).min(1),
  /** GitHub logins whose word outranks every agent's. */
  humans: z.array(z.string().min(1)).min(1),
  /**
   * Logins the agents post as (the GitHub App's `name[bot]`). With `humans`,
   * the only authors whose review markers count; anyone else's are ignored.
   */
  agentLogins: z.array(z.string().min(1)).default([]),
  /**
   * What every agent post starts with. Only matters while agents post as a
   * human's account: it is then the one difference between the human's word
   * and an agent's (see `trust.ts`).
   */
  agentSignature: z.string().min(1).default("🤖"),
  /**
   * How crew talks to GitHub. With `app`, as that GitHub App (its slug, e.g.
   * `crew-benj2468`); without it, as the operator's own `gh` login.
   */
  github: z
    .object({
      app: z.string().regex(/^[a-z0-9-]+$/, "an App slug").optional(),
      /**
       * Opt-in: a second App that submits an approving GitHub review once the
       * reviewer has approved a PR's head and nothing sends it to a human.
       */
      approver: z.string().regex(/^[a-z0-9-]+$/, "an App slug").optional(),
    })
    .default({}),
  backend: z.object({ kind: z.enum(BACKEND_KINDS).default("claude-login") }).default({ kind: "claude-login" }),
  review: z.object({ style: z.enum(REVIEW_STYLES).default("comments") }).default({ style: "comments" }),
  /**
   * Let crew merge the PRs its reviewer approved, this way, once GitHub calls
   * them mergeable (checks green, the branch's rules met). Left out, only
   * humans merge. A gate, `lane=out` or a change to the team's own rules
   * still waits for a human.
   */
  merge: z.enum(MERGE_METHODS).optional(),
  /** Branch prefix that attributes a PR to a role; must contain `{role}`. */
  branchPrefix: z.string().includes("{role}", { message: "branchPrefix must contain {role}" }).default("crew/{role}/"),
  labels: z
    .object({
      needsReview: z.string().default("crew::needs-review"),
      changes: z.string().default("crew::changes"),
      approved: z.string().default("crew::approved"),
      needsHuman: z.string().default("crew::needs-human"),
      log: z.string().default("crew::log"),
      /** The label that marks a PR as a role's; must contain `{role}`. */
      role: z.string().includes("{role}", { message: "labels.role must contain {role}" }).default("crew::{role}"),
    })
    .default({
      needsReview: "crew::needs-review",
      changes: "crew::changes",
      approved: "crew::approved",
      needsHuman: "crew::needs-human",
      log: "crew::log",
      role: "crew::{role}",
    }),
  /** HTML-comment tags a review marker may use (`<!-- <tag> verdict=… -->`). */
  markerTags: z.array(z.string().regex(/^[a-z][a-z0-9-]*$/)).min(1).default(["crew-review"]),
  /**
   * Prompt files every session reads before its role's own prompt, relative
   * to the control repo's root: `preamble` for every role, `authorPreamble`
   * for authors only (wayfinder: `rules.md`, then `author.md`).
   */
  prompts: z.object({ preamble: z.string().optional(), authorPreamble: z.string().optional() }).default({}),
  roles: z.record(roleName, z.discriminatedUnion("kind", [author, reviewer])),
  /** Path sets that send an approved PR to a human whoever wrote it. */
  gates: z
    .array(
      z.object({
        name: z.string().min(1),
        paths: z.array(z.string()).min(1),
        /** Extra instruction for the reviewer of a PR that trips this gate. */
        note: z.string().optional(),
      }),
    )
    .default([]),
  limits: z
    .object({
      wipPerRole: z.number().int().positive().default(2),
      roundsPerCycle: z.number().int().positive().default(3),
      restartsPerCycle: z.number().int().nonnegative().default(1),
      runTimeout: z.string().regex(/^\d+[smh]$/, "a duration like 90m").default("90m"),
    })
    .default({ wipPerRole: 2, roundsPerCycle: 3, restartsPerCycle: 1, runTimeout: "90m" }),
  /**
   * Five-field cron expressions in the host's time zone, keyed by author role
   * or one of {@link SCHEDULED_COMMANDS}. `crew service` runs them.
   */
  schedule: z.record(z.string(), z.string()).default({}),
  /**
   * The team's retro (`crew retro`, usually weekly in `schedule:`): an author
   * role reads what the last `days` of runs show went wrong and fixes the
   * cause in the role prompts or this file, or files what only crew can fix.
   * Pick the role whose lane owns them (wayfinder: infra).
   */
  retro: z.object({ role: roleName, days: z.number().int().positive().default(7) }).optional(),
  env: z
    .object({
      /** Command prefix every session runs under; `{worktree}` is substituted. */
      enter: z.string().optional(),
      memoryMax: z.string().optional(),
      /**
       * A Claude Code settings file, relative to the control repo's root and
       * read at the default branch, layered over the project's own settings
       * for every session (wayfinder: its agents' permission deny list).
       */
      settings: z.string().optional(),
      buildJobs: z.number().int().positive().optional(),
      /**
       * Free space (GB) below which a run refuses to start. The dashboard warns
       * below twice this. Defaults to 6, wayfinder's MIN_FREE_GB.
       */
      minFreeGb: z.number().positive().optional(),
      /**
       * Build caches to clear from every role's worktree when free space is
       * below `belowGb`: before each session, and by the service between
       * runs. `dirs` are worktree-relative globs, `*` matching within one path
       * segment (wayfinder: `target/*\/incremental`). Pick caches that cost one
       * slower build to lose, never compiled dependencies.
       */
      prune: z.object({ belowGb: z.number().positive(), dirs: z.array(z.string().min(1)).min(1) }).optional(),
      /**
       * Worktree-relative paths every role's worktree shares, each a symlink
       * to `<state>/shared/<path>` (wayfinder: `target`, so dependencies are
       * compiled and stored once rather than once per role). Safe because runs
       * hold one lock. Each must be gitignored as a file name (`target`, not
       * `target/`), or the `git clean` between sessions deletes the link.
       */
      sharedDirs: z.array(z.string().min(1)).default([]),
    })
    .default({ sharedDirs: [] }),
});

/**
 * Parse and validate `crew.yaml` text.
 *
 * Beyond the schema, rejects: no reviewer role; a `schedule` key that is
 * neither an author role nor a scheduled command, or whose cron `crew
 * service` cannot read; and any gate pathspec naming a repo alias that
 * `repos` does not declare.
 */
export function parseConfig(text: string): ParseResult {
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch (e) {
    return { ok: false, errors: [`not valid YAML: ${(e as Error).message}`] };
  }
  const parsed = ConfigSchema.safeParse(doc);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)),
    };
  }
  const config = parsed.data;
  const errors = crossReferenceErrors(config);
  return errors.length ? { ok: false, errors } : { ok: true, config };
}

function crossReferenceErrors(config: Config): string[] {
  const errors: string[] = [];
  const roles = Object.entries(config.roles);
  if (!roles.some(([, r]) => r.kind === "reviewer")) {
    errors.push("roles: at least one reviewer role is required");
  }
  const { app, approver } = config.github;
  if (approver && (!app || approver === app)) {
    errors.push("github.approver: needs github.app, and must be a different App: GitHub refuses an author's own approval");
  }
  if (approver && [...config.agentLogins, ...config.humans].includes(`${approver}[bot]`)) {
    errors.push("github.approver: keep its bot login out of agentLogins and humans");
  }
  const authorNames = new Set(roles.filter(([, r]) => r.kind === "author").map(([n]) => n));
  for (const [key, expr] of Object.entries(config.schedule)) {
    if (!authorNames.has(key) && !(SCHEDULED_COMMANDS as readonly string[]).includes(key)) {
      errors.push(`schedule.${key}: not an author role or one of ${SCHEDULED_COMMANDS.join(", ")}`);
    } else if (!isCron(expr)) {
      errors.push(`schedule.${key}: "${expr}" is not a five-field cron expression crew can run`);
    }
  }
  if (config.retro && !authorNames.has(config.retro.role)) errors.push(`retro.role: ${config.retro.role} is not an author role`);
  if (config.schedule.retro && !config.retro) errors.push("schedule.retro: needs a retro: section naming the role that runs it");
  for (const [where, spec] of pathspecsOf(config)) {
    try {
      parsePathspec(spec, config.repos);
    } catch (e) {
      errors.push(`${where}: ${(e as Error).message}`);
    }
  }
  return errors;
}

/** Every pathspec in the config, with where it appears (for messages). */
export function pathspecsOf(config: Config): [where: string, spec: string][] {
  const out: [string, string][] = [];
  config.gates.forEach((g, gi) => g.paths.forEach((s, i) => out.push([`gates.${gi}.paths.${i}`, s])));
  return out;
}

/**
 * Parse a pathspec: `alias:glob`, where `alias` is the name half of one of
 * `repos` (`wayfinder` for `benj2468/wayfinder`), or a bare `glob`, which is
 * scoped to the control repo (`repos[0]`).
 *
 * @throws if the alias names no declared repo.
 */
export function parsePathspec(spec: string, repos: readonly string[]): Pathspec {
  const m = /^([A-Za-z0-9._-]+):(.+)$/.exec(spec);
  if (!m) return { repo: repos[0]!, glob: spec };
  const [, alias, glob] = m as unknown as [string, string, string];
  const repo = repos.find((r) => r.split("/")[1] === alias);
  if (!repo) throw new Error(`unknown repo alias "${alias}" in pathspec "${spec}"`);
  return { repo, glob };
}

/** The author roles, in declaration order. */
export function authors(config: Config): [string, AuthorRole][] {
  return Object.entries(config.roles).filter((e): e is [string, AuthorRole] => e[1].kind === "author");
}

/** One file of a role's effective prompt. */
export interface PromptFile {
  /** Which part of the prompt it is: shared preamble, the authors' preamble, or the role's own file. */
  part: "preamble" | "authorPreamble" | "role";
  /** Relative to the control repo's root. */
  path: string;
}

/**
 * The files a role's session prompt is made of, in the order they are
 * concatenated: `prompts.preamble`, then `prompts.authorPreamble` for an
 * author, then the role's own prompt.
 *
 * @throws if `role` is not in the config.
 */
export function promptFiles(config: Config, role: string): PromptFile[] {
  const r = config.roles[role];
  if (!r) throw new Error(`there is no role ${role}`);
  const out: PromptFile[] = [];
  if (config.prompts.preamble) out.push({ part: "preamble", path: config.prompts.preamble });
  if (r.kind === "author" && config.prompts.authorPreamble) out.push({ part: "authorPreamble", path: config.prompts.authorPreamble });
  out.push({ part: "role", path: r.prompt });
  return out;
}

/** The branch prefix for one role, e.g. `crew/security/`. */
export function branchPrefixFor(config: Config, role: string): string {
  return config.branchPrefix.replaceAll("{role}", role);
}

/** The label that marks a PR as `role`'s, e.g. `crew::security`. */
export function roleLabelFor(config: Config, role: string): string {
  return config.labels.role.replaceAll("{role}", role);
}
