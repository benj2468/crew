/**
 * `crew serve`: the dashboard's HTTP glue.
 *
 * Every decision lives in the tested modules beside this one; this file
 * routes requests, loads the project at its ref, caches GitHub reads, and
 * applies the request checks. It binds 127.0.0.1 only and never writes the
 * control repo. Its one GitHub write is a proposal's pull request, and only
 * when started with a {@link DashboardOptions.prClient}; otherwise proposals
 * go to a {@link RecordingPrClient}.
 */
import { randomInt } from "node:crypto";
import { readFileSync, statfsSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { checkProject, type Problem } from "../check.js";
import { parseConfig, promptFiles, type Config } from "../config.js";
import { checkPost, checkRequest, newCsrfToken } from "./csrf.js";
import { parseRoleForm, roleEditFrom, type RoleEdit } from "./edit.js";
import type { GhData } from "./ghdata.js";
import { homePage, rolePage } from "./home.js";
import { raw, type SafeHtml } from "./html.js";
import { lanesView } from "./lanesview.js";
import { agentCards, buildAttention, buildFeed, configNotes, roleReport, type DiskSpace, type OverviewInput } from "./overview.js";

/**
 * Free space on the filesystem holding `path` (the control repo's checkout,
 * beside which the agents' worktrees live). `bavail`, not `bfree`: what an
 * unprivileged process can actually use. Undefined if it cannot be read.
 */
function diskSpace(path: string): DiskSpace | undefined {
  try {
    const s = statfsSync(path);
    return { path, freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize };
  } catch {
    return undefined;
  }
}
import {
  configPage,
  editorPage,
  lanesPage,
  proposalPage,
  proposalsPage,
  beansPage,
  prsPage,
  runPage,
  runsPage,
  transcriptPage,
  type RecordedProposal,
} from "./pages.js";
import { previewEdit, type ProjectSnapshot } from "./preview.js";
import { GitRef, type RefInfo } from "./project.js";
import { BEAN_PRIORITIES, BEAN_STATUSES, BEAN_TYPES, beanOwners, beansProposal, beansSettings, listBeans, planBeanChanges } from "./beans.js";
import { BOARD_JS } from "./boardjs.js";
import { RecordingPrClient, submitProposal, type PrClient, type Proposal, type Submitted } from "./proposal.js";
import type { RunSource } from "./runs.js";
import { agentToRole, roleStats } from "./stats.js";
import { STYLE } from "./style.js";
import { parseTranscript } from "./transcript.js";
import { errorBody, layout, type Chrome, type GhState } from "./ui.js";
import { visit } from "./visit.js";

/** How `crew serve` was asked to run. */
export interface DashboardOptions {
  /** The control repo's checkout. */
  root: string;
  /** The ref config and prompts are read at, e.g. `origin/main`. */
  ref: string;
  /** Dev mode: a config file outside the control repo. */
  externalConfig?: string;
  /** Otherwise, the config's path in the control repo, if `--config` named one inside it. */
  configPath?: string;
  runs: RunSource;
  /** Reads GitHub for the overview. Injected so the server never constructs credentials itself. */
  fetchGh: (config: Config, now: Date) => Promise<GhData>;
  /**
   * The client a proposal is sent through (`crew serve --open-prs`), which
   * opens a real pull request. Absent, proposals are only recorded.
   */
  prClient?: () => PrClient;
  /** For request lines; never given bodies, headers or credentials. */
  log: (line: string) => void;
}

/** Bytes a POST body may have. */
export const MAX_BODY = 1 << 20;
/** GitHub data younger than this is served without a re-read. */
export const GH_TTL_MS = 45_000;
/** How long a page waits for GitHub before answering from the cache. */
export const GH_WAIT_MS = 6_000;
/** The home page reloads itself this often, in seconds. */
const HOME_REFRESH_S = 60;
const WEEK_MS = 7 * 86_400_000;
/** What a new bean's random id is made of, as beans makes them. */
const ID_CHARS = "0123456789abcdefghijklmnopqrstuvwxyz";

type Loaded =
  | { ok: true; info: RefInfo; snap: ProjectSnapshot; problems: Problem[] }
  | { ok: false; info: RefInfo; errors: string[] };

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Create (not start) the dashboard server. */
export function createDashboard(opts: DashboardOptions): Server {
  const csrf = newCsrfToken();
  const git = new GitRef(opts.root, opts.ref);
  const proposals: RecordedProposal[] = [];
  let cache: { key: string; loaded: Loaded } | undefined;
  let gh: { key: string; state: GhState; inflight?: Promise<void> } | undefined;

  const load = (): Loaded => {
    const info = git.info();
    const externalText = opts.externalConfig ? readFileSync(opts.externalConfig, "utf8") : "";
    const key = `${info.sha}\0${externalText}`;
    if (cache?.key === key) return cache.loaded;
    cache = { key, loaded: loadAt(info, externalText) };
    return cache.loaded;
  };

  const loadAt = (info: RefInfo, externalText: string): Loaded => {
    let configText: string | null;
    let configPath: string | null;
    if (opts.externalConfig) {
      configText = externalText;
      configPath = null;
    } else {
      const candidates = opts.configPath ? [opts.configPath] : [".crew/crew.yaml", "crew.yaml"];
      configPath = candidates.find((p) => git.readFile(p) !== null) ?? null;
      configText = configPath === null ? null : git.readFile(configPath);
    }
    if (configText === null) return { ok: false, info, errors: [`no config at ${info.ref} (looked for .crew/crew.yaml and crew.yaml)`] };
    const parsed = parseConfig(configText);
    if (!parsed.ok) return { ok: false, info, errors: parsed.errors };
    const config = parsed.config;
    const files = git.files(config.repos[0]!);
    const texts = new Map<string, string | null>();
    const readFile = (p: string) => {
      if (!texts.has(p)) texts.set(p, git.readFile(p));
      return texts.get(p)!;
    };
    const unchecked = config.repos.slice(1);
    const snap: ProjectSnapshot = { repo: config.repos[0]!, base: info.branch, configText, config, configPath, files, unchecked, readFile };
    const problems = checkProject(config, { files, unchecked, fileExists: (p) => readFile(p) !== null });
    return { ok: true, info, snap, problems };
  };

  /**
   * GitHub data for this request. Re-reads when older than {@link GH_TTL_MS},
   * waits up to {@link GH_WAIT_MS} for the read, and otherwise answers with
   * what it has (the page says how old); the read carries on for the next load.
   */
  const ghState = async (config: Config, key: string, force = false): Promise<GhState> => {
    if (gh?.key !== key) gh = { key, state: gh?.state ?? {} };
    const g = gh;
    const age = g.state.data ? Date.now() - Date.parse(g.state.data.fetchedAt) : Infinity;
    if ((age > GH_TTL_MS || force) && !g.inflight) {
      g.inflight = opts
        .fetchGh(config, new Date())
        .then(
          (data) => {
            g.state = { data };
          },
          (e: unknown) => {
            g.state = { ...g.state, error: e instanceof Error ? e.message : String(e) };
          },
        )
        .finally(() => {
          delete g.inflight;
        });
    }
    if (g.inflight) await Promise.race([g.inflight, new Promise((r) => setTimeout(r, GH_WAIT_MS).unref())]);
    if (g.inflight && !g.state.data && !g.state.error) return { error: `no answer within ${GH_WAIT_MS / 1000} s` };
    return g.state;
  };

  const headers = (type: string) => ({
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    // Scripts only from this server (the backlog board's), never inline: text an
    // agent or a stranger wrote that slipped past escaping still cannot run.
    "content-security-policy":
      "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  });

  const send = (res: ServerResponse, code: number, body: string, type = "text/html; charset=utf-8", extra: Record<string, string> = {}) => {
    res.writeHead(code, { ...headers(type), ...extra });
    res.end(body);
  };

  const readBody = (req: IncomingMessage) =>
    new Promise<URLSearchParams>((resolve, reject) => {
      const type = (req.headers["content-type"] ?? "").split(";")[0]!.trim();
      if (type !== "application/x-www-form-urlencoded") return reject(new HttpError(415, "forms only"));
      let size = 0;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(new HttpError(413, "body too large"));
          req.destroy();
        } else chunks.push(c);
      });
      req.on("end", () => resolve(new URLSearchParams(Buffer.concat(chunks).toString("utf8"))));
      req.on("error", reject);
    });

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method ?? "GET";

    const hostCheck = checkRequest(req.headers);
    if (!hostCheck.ok) return send(res, 421, hostCheck.reason, "text/plain; charset=utf-8");

    if (path === "/static/style.css" && method === "GET") return send(res, 200, STYLE, "text/css; charset=utf-8");
    if (path === "/static/board.js" && method === "GET") return send(res, 200, BOARD_JS, "text/javascript; charset=utf-8");
    if (method !== "GET" && method !== "POST") throw new HttpError(405, "method not allowed");

    let form: URLSearchParams | undefined;
    if (method === "POST") {
      form = await readBody(req);
      const c = checkPost(req.headers, form.get("_csrf"), csrf);
      if (!c.ok) throw new HttpError(403, c.reason);
    }

    const l = load();
    const now = new Date();
    const chromeFor = (state: GhState, refresh?: number, wide?: boolean): Chrome => {
      const c: Chrome = { project: l.ok ? l.snap.config.project : "?", ref: l.info, csrf, now, gh: state };
      if (opts.externalConfig) c.externalConfig = opts.externalConfig;
      if (refresh) c.refreshSeconds = refresh;
      if (wide) c.wide = true;
      return c;
    };
    const page = (
      title: string,
      active: string,
      body: SafeHtml | string,
      state: GhState = {},
      o: { code?: number; refresh?: number; cookie?: string; wide?: boolean } = {},
    ) => {
      const extra: Record<string, string> = o.cookie ? { "set-cookie": o.cookie } : {};
      send(res, o.code ?? 200, layout(chromeFor(state, o.refresh, o.wide), title, active, typeof body === "string" ? raw(body) : body).value, "text/html; charset=utf-8", extra);
    };

    if (!l.ok) return page("Config invalid", "", errorBody(`The config at ${l.info.ref} does not parse:`, l.errors), {}, { code: 500 });
    const { snap } = l;
    const config = snap.config;
    const key = l.info.sha;
    let m: RegExpExecArray | null;

    const overview = async (force = false): Promise<{ input: OverviewInput; state: GhState }> => {
      const [runs, state] = await Promise.all([opts.runs.listRuns(), ghState(config, key, force)]);
      const input: OverviewInput = { config, now, runs, problems: l.problems };
      if (state.data) input.gh = state.data;
      const disk = diskSpace(opts.root);
      if (disk) input.disk = disk;
      return { input, state };
    };

    if (path === "/" && method === "GET") {
      const { input, state } = await overview(url.searchParams.get("refresh") === "1");
      const v = visit(req.headers.cookie, now);
      const since = v.since ?? new Date(now.getTime() - 86_400_000);
      const body = homePage({
        config,
        now,
        attention: buildAttention(input),
        cards: agentCards(input),
        feed: buildFeed(input, since),
        since: v.since,
        notes: configNotes(l.problems),
        gh: state,
      });
      return page("Home", "/", body, state, { refresh: HOME_REFRESH_S, cookie: v.setCookie });
    }
    if (path === "/config" && method === "GET") {
      return page("Config", "/config", configPage({ config, notes: configNotes(l.problems) }));
    }
    if (path === "/lanes" && method === "GET") return page("Lanes", "/lanes", lanesPage(config, lanesView(config, snap.files)));
    if (path === "/prs" && method === "GET") {
      const state = await ghState(config, key, url.searchParams.get("refresh") === "1");
      return page("Pull requests", "/prs", prsPage(config, state, now), state);
    }
    if (path === "/runs" && method === "GET") {
      const all = await opts.runs.listRuns();
      const role = url.searchParams.get("role") || undefined;
      const result = url.searchParams.get("result") || undefined;
      const roleOf = (a: string) => agentToRole(config, a);
      const runs = all.filter(
        (r) => (!role && !result) || r.sessions.some((s) => (!role || roleOf(s.agent) === role) && (!result || s.result.kind === result)),
      );
      const costByDay = new Map([...roleStats(config, all)].map(([r, s]) => [r, s.costByDay]));
      const filter: { role?: string; result?: string } = {};
      if (role) filter.role = role;
      if (result) filter.result = result;
      return page("Runs", "/runs", runsPage({ config, now, runs, roleOf, filter, costByDay, total: all.length }));
    }
    if ((m = /^\/runs\/(\d{4}-\d{2}-\d{2}\/[^/]+)$/.exec(path)) && method === "GET") {
      const run = await opts.runs.getRun(m[1]!);
      if (!run) throw new HttpError(404, "no such run");
      return page(`Run ${run.id}`, "/runs", runPage(config, run, (a) => agentToRole(config, a), now));
    }
    if ((m = /^\/runs\/(\d{4}-\d{2}-\d{2}\/[^/]+)\/([^/]+)$/.exec(path)) && method === "GET") {
      const text = await opts.runs.readTranscript(m[1]!, m[2]!);
      if (text === null) throw new HttpError(404, "no such transcript, or it is too large to show");
      return page(`Transcript ${m[2]}`, "/runs", transcriptPage(m[1]!, m[2]!, parseTranscript(text)));
    }
    /** Submit `proposal` (to GitHub with `--open-prs`, else to a recorder) and keep it. */
    const submit = async (proposal: Proposal): Promise<RecordedProposal> => {
      const client = opts.prClient?.() ?? new RecordingPrClient();
      const sent = !(client instanceof RecordingPrClient);
      let submitted: Submitted;
      try {
        submitted = await submitProposal(client, config, proposal);
      } catch (e) {
        throw new HttpError(502, `the pull request was not opened: ${e instanceof Error ? e.message : String(e)}`);
      }
      const r: RecordedProposal = { n: proposals.length + 1, proposal, calls: sent ? [] : (client as RecordingPrClient).calls, submitted, sent };
      proposals.push(r);
      if (sent) opts.log(`opened ${submitted.url}`);
      return r;
    };
    /** {@link submit}, then send the browser to the proposal. */
    const propose = async (proposal: Proposal): Promise<void> => {
      const r = await submit(proposal);
      res.writeHead(303, { location: `/proposals/${r.n}` }).end();
    };
    const json = (code: number, value: unknown) => send(res, code, JSON.stringify(value), "application/json; charset=utf-8");

    const backlog = () => {
      const settings = beansSettings(snap.readFile(".beans.yml"));
      return { settings, beans: listBeans(snap.files.map((f) => f.path), snap.readFile, settings.dir) };
    };
    if (path === "/beans" && method === "GET") {
      return page("Backlog", "/beans", beansPage({ dir: backlog().settings.dir, ref: l.info.ref, sends: opts.prClient !== undefined }), {}, { wide: true });
    }
    if (path === "/beans.json" && method === "GET") {
      const { beans } = backlog();
      const roles = Object.entries(config.roles).map(([name, r]) => ({
        name,
        title: r.title ?? name,
        kind: r.kind,
        beanTags: r.kind === "author" ? (r.beanTags ?? []) : [],
      }));
      return json(200, {
        project: config.project,
        ref: l.info.ref,
        sha: l.info.sha,
        csrf,
        sends: opts.prClient !== undefined,
        statuses: BEAN_STATUSES,
        priorities: BEAN_PRIORITIES,
        types: BEAN_TYPES,
        roles,
        beans: beans.map((b) => ({ ...b, owners: beanOwners(config, b) })),
      });
    }
    if (path === "/beans/propose" && method === "POST") {
      let edits: unknown;
      try {
        edits = JSON.parse(form!.get("changes") ?? "");
      } catch {
        return json(400, { ok: false, errors: ["the changes are not JSON"] });
      }
      const { settings, beans } = backlog();
      const plan = planBeanChanges({ settings, beans, readFile: snap.readFile, edits, now, randomChar: () => ID_CHARS[randomInt(ID_CHARS.length)]! });
      if (!plan.ok) return json(400, { ok: false, errors: plan.errors });
      let r: RecordedProposal;
      try {
        r = await submit(beansProposal({ repo: snap.repo, base: snap.base, beans, planned: plan.beans, now }));
      } catch (e) {
        return json(e instanceof HttpError ? e.status : 500, { ok: false, errors: [e instanceof Error ? e.message : String(e)] });
      }
      return json(200, { ok: true, sent: r.sent, proposal: `/proposals/${r.n}`, url: r.submitted.url, number: r.submitted.number, title: r.proposal.title });
    }

    if (path === "/proposals" && method === "GET") return page("Proposals", "", proposalsPage(proposals, now));
    if ((m = /^\/proposals\/(\d+)$/.exec(path)) && method === "GET") {
      const r = proposals[Number(m[1]) - 1];
      if (!r) throw new HttpError(404, "no such proposal");
      return page(r.proposal.title, "", proposalPage(r));
    }

    const isNew = path === "/roles/new";
    const editMatch = /^\/roles\/([a-z][a-z0-9-]*)\/edit$/.exec(path);
    if (isNew || editMatch) {
      const name = editMatch?.[1];
      if (name !== undefined && !(name in config.roles)) throw new HttpError(404, `no role ${name}`);
      const title = isNew ? "Add a role" : `Edit ${name}`;
      if (method === "GET") {
        const edit = name !== undefined ? roleEditFrom(config, name, snap.readFile(config.roles[name]!.prompt) ?? "") : blankEdit(config);
        return page(title, "", editorPage({ config, edit, isNew, csrf }));
      }
      const parsed = parseRoleForm(form!);
      if (!parsed.ok) return page(title, "", editorPage({ config, edit: looseEdit(form!), isNew, csrf, formErrors: parsed.errors }), {}, { code: 400 });
      const edit = parsed.edit;
      if (name !== undefined && edit.name !== name) throw new HttpError(400, "the form names a different role");
      const preview = previewEdit(snap, edit, isNew, now);
      if (form!.get("action") === "propose" && preview.ok && !preview.blocking) {
        return propose(preview.proposal);
      }
      return page(title, "", editorPage({ config, edit, isNew, csrf, preview }));
    }

    if ((m = /^\/roles\/([a-z][a-z0-9-]*)$/.exec(path)) && method === "GET") {
      const name = m[1]!;
      if (!config.roles[name]) throw new HttpError(404, `no role ${name}`);
      const { input, state } = await overview();
      const card = agentCards(input).find((c) => c.role === name)!;
      const { summary, insights } = roleReport(input, name);
      const weekAgo = now.getTime() - WEEK_MS;
      const recent = roleStats(config, input.runs, { statuses: state.data?.statuses ?? [] })
        .get(name)!
        .recent.filter((x) => Date.parse(x.session.startedAt) >= weekAgo);
      const prompt = promptFiles(config, name).map((p) => ({ ...p, text: snap.readFile(p.path) }));
      const prs = (state.data?.statuses ?? []).filter((r) => r.role === name);
      return page(name, "", rolePage({ config, name, now, card, summary, insights, prompt, prs, recent }), state);
    }

    throw new HttpError(404, "not found");
  };

  return createServer((req, res) => {
    const started = Date.now();
    res.on("finish", () => opts.log(`${req.method} ${(req.url ?? "").split("?")[0]} ${res.statusCode} ${Date.now() - started}ms`));
    handle(req, res).catch((e: unknown) => {
      const code = e instanceof HttpError ? e.status : 500;
      const message = e instanceof Error ? e.message : String(e);
      if (code === 500) opts.log(`error: ${message}`);
      if (res.headersSent) return res.destroy();
      send(res, code, `${code}: ${message}`, "text/plain; charset=utf-8");
    });
  });
}

/** Start the dashboard on 127.0.0.1:`port`. Resolves once it is listening. */
export function serveDashboard(opts: DashboardOptions, port: number): Promise<Server> {
  const server = createDashboard(opts);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

function blankEdit(config: Config): RoleEdit {
  const dir = Object.values(config.roles)[0]?.prompt.split("/").slice(0, -1).join("/");
  return {
    name: "",
    kind: "author",
    model: "sonnet",
    prompt: dir ? `${dir}/<name>.md` : "<name>.md",
    lane: "",
    promptText: "# Role: <name>\n\n## Rules\n",
  };
}

/** The form's raw values, to re-render it after a validation error. */
function looseEdit(form: URLSearchParams): RoleEdit {
  const get = (k: string) => form.get(k) ?? "";
  const e: RoleEdit = {
    name: get("name"),
    kind: get("kind") === "reviewer" ? "reviewer" : "author",
    model: get("model"),
    prompt: get("prompt"),
    promptText: get("promptText").replace(/\r\n?/g, "\n"),
    lane: get("lane").replace(/\r\n?/g, "\n"),
  };
  if (get("title")) e.title = get("title");
  if (get("schedule")) e.schedule = get("schedule");
  return e;
}
