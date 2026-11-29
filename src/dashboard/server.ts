/**
 * `crew serve`: the dashboard's HTTP glue.
 *
 * Every decision lives in the tested modules beside this one; this file
 * routes requests, loads the project at its ref, caches GitHub reads, and
 * applies the request checks. It binds 127.0.0.1 only, and it has no code
 * path that writes to the control repo or to GitHub: proposals go to a
 * {@link RecordingPrClient}.
 */
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { checkProject, type Problem } from "../check.js";
import { parseConfig, type Config } from "../config.js";
import type { PrStatus } from "../status.js";
import { checkPost, checkRequest, newCsrfToken } from "./csrf.js";
import { parseRoleForm, roleEditFrom, type RoleEdit } from "./edit.js";
import { raw, type SafeHtml } from "./html.js";
import { ownershipView } from "./lanesview.js";
import {
  editorPage,
  errorBody,
  lanesPage,
  layout,
  proposalPage,
  proposalsPage,
  prsPage,
  rolePage,
  runPage,
  runsPage,
  teamPage,
  transcriptPage,
  type Chrome,
  type RecordedProposal,
  type StatusState,
} from "./pages.js";
import { previewEdit, type ProjectSnapshot } from "./preview.js";
import { GitRef, type RefInfo } from "./project.js";
import { RecordingPrClient, submitProposal } from "./proposal.js";
import type { RunSource } from "./runs.js";
import { agentToRole, roleStats } from "./stats.js";
import { STYLE } from "./style.js";
import { parseTranscript } from "./transcript.js";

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
  /** Reads the PR pipeline from GitHub. Injected so the server never constructs credentials itself. */
  fetchStatus: (config: Config) => Promise<PrStatus[]>;
  /** For request lines; never given bodies, headers or credentials. */
  log: (line: string) => void;
}

/** Bytes a POST body may have. */
export const MAX_BODY = 1 << 20;
/** How long PR state is served before a re-read. */
export const STATUS_TTL_MS = 60_000;
/** The window the team and role pages summarise. */
const DAYS = 7;

type Loaded =
  | { ok: true; info: RefInfo; snap: ProjectSnapshot; problems: Problem[]; owned: Map<string, number> }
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
  let status: { key: string; state: StatusState; inflight?: Promise<void> } | undefined;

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
    const owned = new Map(ownershipView(config, files).lanes.map((l) => [l.role, l.files.length]));
    return { ok: true, info, snap, problems, owned };
  };

  /** Current PR state; starts a background refresh when stale. `wait` waits for it. */
  const prState = async (config: Config, key: string, opt: { wait: boolean; force: boolean }): Promise<StatusState> => {
    if (status?.key !== key) status = { key, state: { loading: false } };
    const s = status;
    const stale = !s.state.fetchedAt || Date.now() - Date.parse(s.state.fetchedAt) > STATUS_TTL_MS || opt.force;
    if (stale && !s.inflight) {
      s.state = { ...s.state, loading: true };
      s.inflight = opts
        .fetchStatus(config)
        .then(
          (rows) => {
            s.state = { rows, fetchedAt: localIso(new Date()), loading: false };
          },
          (e: unknown) => {
            const { rows, fetchedAt } = s.state;
            s.state = { loading: false, error: e instanceof Error ? e.message : String(e) };
            if (rows) s.state.rows = rows;
            if (fetchedAt) s.state.fetchedAt = fetchedAt;
          },
        )
        .finally(() => {
          delete s.inflight;
        });
    }
    if (opt.wait && s.inflight) await s.inflight;
    return s.state;
  };

  const send = (res: ServerResponse, code: number, body: string, type = "text/html; charset=utf-8") => {
    res.writeHead(code, {
      "content-type": type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
      "content-security-policy":
        "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    });
    res.end(body);
  };

  const page = (res: ServerResponse, l: Loaded, title: string, active: string, body: SafeHtml | string, code = 200) => {
    const chrome: Chrome = { project: l.ok ? l.snap.config.project : "?", ref: l.info, csrf };
    if (opts.externalConfig) chrome.externalConfig = opts.externalConfig;
    send(res, code, layout(chrome, title, active, typeof body === "string" ? raw(body) : body).value);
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
    if (method !== "GET" && method !== "POST") throw new HttpError(405, "method not allowed");

    let form: URLSearchParams | undefined;
    if (method === "POST") {
      form = await readBody(req);
      const c = checkPost(req.headers, form.get("_csrf"), csrf);
      if (!c.ok) throw new HttpError(403, c.reason);
    }

    const l = load();
    if (!l.ok) return page(res, l, "Config invalid", "", errorBody(`The config at ${l.info.ref} does not parse:`, l.errors), 500);
    const { snap } = l;
    const config = snap.config;
    const key = l.info.sha;
    const since = new Date(Date.now() - DAYS * 86_400_000).toISOString();
    let m: RegExpExecArray | null;

    if (path === "/" && method === "GET") {
      const [runs, st] = await Promise.all([opts.runs.listRuns(), prState(config, key, { wait: false, force: false })]);
      const stats = roleStats(config, runs, { since, statuses: st.rows ?? [] });
      return page(res, l, "Team", "/", teamPage({ config, problems: l.problems, owned: l.owned, stats, status: st, days: DAYS }));
    }
    if (path === "/lanes" && method === "GET") {
      return page(res, l, "Lanes", "/lanes", lanesPage(config, ownershipView(config, snap.files)));
    }
    if (path === "/prs" && method === "GET") {
      const st = await prState(config, key, { wait: true, force: url.searchParams.get("refresh") === "1" });
      return page(res, l, "PR pipeline", "/prs", prsPage(config, st));
    }
    if (path === "/runs" && method === "GET") {
      const all = await opts.runs.listRuns();
      const role = url.searchParams.get("role") || undefined;
      const result = url.searchParams.get("result") || undefined;
      const roleOf = (a: string) => agentToRole(config, a);
      const runs = all.filter(
        (r) => (!role && !result) || r.sessions.some((s) => (!role || roleOf(s.agent) === role) && (!result || s.result.kind === result)),
      );
      const stats = roleStats(config, all);
      const costByDay = new Map([...stats].map(([r, s]) => [r, s.costByDay]));
      const filter: { role?: string; result?: string } = {};
      if (role) filter.role = role;
      if (result) filter.result = result;
      return page(res, l, "Runs", "/runs", runsPage({ config, runs, roleOf, filter, costByDay, total: all.length }));
    }
    if ((m = /^\/runs\/(\d{4}-\d{2}-\d{2}\/[^/]+)$/.exec(path)) && method === "GET") {
      const run = await opts.runs.getRun(m[1]!);
      if (!run) throw new HttpError(404, "no such run");
      return page(res, l, `Run ${run.id}`, "/runs", runPage(run, (a) => agentToRole(config, a)));
    }
    if ((m = /^\/runs\/(\d{4}-\d{2}-\d{2}\/[^/]+)\/([^/]+)$/.exec(path)) && method === "GET") {
      const text = await opts.runs.readTranscript(m[1]!, m[2]!);
      if (text === null) throw new HttpError(404, "no such transcript, or it is too large to show");
      return page(res, l, `Transcript ${m[2]}`, "/runs", transcriptPage(m[1]!, m[2]!, parseTranscript(text)));
    }
    if (path === "/proposals" && method === "GET") return page(res, l, "Proposals", "/proposals", proposalsPage(proposals));
    if ((m = /^\/proposals\/(\d+)$/.exec(path)) && method === "GET") {
      const r = proposals[Number(m[1]) - 1];
      if (!r) throw new HttpError(404, "no such proposal");
      return page(res, l, `Proposal ${r.n}: ${r.proposal.title}`, "/proposals", proposalPage(r));
    }

    const isNew = path === "/roles/new";
    const editMatch = /^\/roles\/([a-z][a-z0-9-]*)\/edit$/.exec(path);
    if (isNew || editMatch) {
      const name = editMatch?.[1];
      if (name !== undefined && !(name in config.roles)) throw new HttpError(404, `no role ${name}`);
      const title = isNew ? "New role" : `Edit ${name}`;
      if (method === "GET") {
        const edit = name !== undefined ? roleEditFrom(config, name, snap.readFile(config.roles[name]!.prompt) ?? "") : blankEdit(config);
        return page(res, l, title, "/", editorPage({ config, edit, isNew, csrf }));
      }
      const parsed = parseRoleForm(form!);
      if (!parsed.ok) return page(res, l, title, "/", editorPage({ config, edit: looseEdit(form!), isNew, csrf, formErrors: parsed.errors }), 400);
      const edit = parsed.edit;
      if (name !== undefined && edit.name !== name) throw new HttpError(400, "the form names a different role");
      const preview = previewEdit(snap, edit, isNew, new Date());
      if (form!.get("action") === "propose" && preview.ok && !preview.blocking) {
        const client = new RecordingPrClient();
        const submitted = await submitProposal(client, config, preview.proposal);
        proposals.push({ n: proposals.length + 1, proposal: preview.proposal, calls: client.calls, submitted });
        res.writeHead(303, { location: `/proposals/${proposals.length}` }).end();
        return;
      }
      return page(res, l, title, "/", editorPage({ config, edit, isNew, csrf, preview }));
    }

    if ((m = /^\/roles\/([a-z][a-z0-9-]*)$/.exec(path)) && method === "GET") {
      const name = m[1]!;
      const role = config.roles[name];
      if (!role) throw new HttpError(404, `no role ${name}`);
      const [runs, st] = await Promise.all([opts.runs.listRuns(), prState(config, key, { wait: false, force: false })]);
      const stats = roleStats(config, runs, { since, statuses: st.rows ?? [] }).get(name);
      const prs = (st.rows ?? []).filter((r) => r.role === name);
      return page(res, l, `Role: ${name}`, "/", rolePage({ config, name, prompt: snap.readFile(role.prompt), stats, prs, status: st, days: DAYS }));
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
      send(res, code, `${code}: ${message}`.replace(/[<>&]/g, ""), "text/plain; charset=utf-8");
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

/** `d` as ISO-8601 in the host's time zone, matching the run logs' timestamps. */
function localIso(d: Date): string {
  const off = -d.getTimezoneOffset();
  const pad = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, "0");
  const local = new Date(d.getTime() + off * 60_000).toISOString().slice(0, 19);
  return `${local}${off >= 0 ? "+" : "-"}${pad(off / 60)}:${pad(off % 60)}`;
}

function blankEdit(config: Config): RoleEdit {
  const dir = Object.values(config.roles)[0]?.prompt.split("/").slice(0, -1).join("/");
  return {
    name: "",
    kind: "author",
    model: "sonnet",
    prompt: dir ? `${dir}/<name>.md` : "<name>.md",
    lane: { include: [], exclude: [] },
    promptText: "# Role: <name>\n\n## Lane\n\n## Rules\n",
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
    lane: { include: get("include").split(/\r?\n/).filter(Boolean), exclude: get("exclude").split(/\r?\n/).filter(Boolean) },
  };
  if (get("title")) e.title = get("title");
  if (get("schedule")) e.schedule = get("schedule");
  return e;
}
