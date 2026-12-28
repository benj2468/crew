/**
 * Creating crew's GitHub App through the App Manifest flow.
 *
 * GitHub has no API that creates an App outright: a logged-in human must
 * confirm a manifest in the browser, after which GitHub redirects back with a
 * one-hour code that is exchanged for the App's id and private key. This
 * module holds the pure parts of that flow (the manifest, the form that posts
 * it, where the credentials are saved); the CLI runs the local server.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { githubUrl } from "./host.js";

/**
 * The repository permissions crew's App gets: read and write code, PRs and
 * issues, read CI results. Deliberately absent: `workflows` (no agent can
 * edit CI, whatever it is talked into, unless the operator grants it for a
 * role with `workflows: true`) and `administration` (none can change branch
 * protection). Guardrail layer 1 in design 01.
 */
export const APP_PERMISSIONS = {
  contents: "write",
  pull_requests: "write",
  issues: "write",
  metadata: "read",
  checks: "read",
  statuses: "read",
} as const;

/**
 * The approver App's permissions. `contents: write` because GitHub counts an
 * approval toward a branch rule only from an account that may write.
 */
export const APPROVER_PERMISSIONS = {
  contents: "write",
  pull_requests: "write",
  metadata: "read",
} as const;

/** A GitHub App manifest, as the manifest flow accepts it. */
export interface AppManifest {
  name: string;
  url: string;
  redirect_url: string;
  public: boolean;
  hook_attributes: { url: string; active: boolean };
  default_permissions: Record<string, "read" | "write">;
  default_events: string[];
}

/** Where the manifest form posts: a user's account, or an organization's. */
export type AppOwner = { kind: "user" } | { kind: "org"; login: string };

/** What the manifest exchange returns that crew keeps. */
export interface AppConversion {
  id: number;
  slug: string;
  client_id: string;
  html_url: string;
  pem: string;
  owner: { login: string } | null;
  /** Returned by GitHub, never written to disk: crew uses neither. */
  client_secret?: string;
  webhook_secret?: string | null;
}

/**
 * The manifest for crew's App: {@link APP_PERMISSIONS}, private, no webhook
 * (crew polls until M4), subscribed to no events.
 */
export function appManifest(opts: { name: string; url: string; redirectUrl: string; approver?: boolean }): AppManifest {
  return {
    name: opts.name,
    url: opts.url,
    redirect_url: opts.redirectUrl,
    public: false,
    // The manifest requires a hook URL even for an inactive hook; nothing is sent to it.
    hook_attributes: { url: "https://example.invalid/crew-webhook", active: false },
    default_permissions: { ...(opts.approver ? APPROVER_PERMISSIONS : APP_PERMISSIONS) },
    default_events: [],
  };
}

/**
 * The App name to use when none is given: `crew-<owner>`. App names share a
 * namespace with GitHub accounts and one called `crew` exists, so the bare
 * name is always refused.
 *
 * @param login the operator's own login, used for a user-owned App.
 * @throws if a user-owned App has no login to name it after.
 */
export function defaultAppName(owner: AppOwner, login: string): string {
  const who = owner.kind === "org" ? owner.login : login;
  if (!who) throw new Error("no login to name the App after; pass --name");
  return `crew-${who}`;
}

/** The URL the manifest form posts to, carrying `state` for the callback to check. */
export function manifestPostUrl(owner: AppOwner, state: string): string {
  const base =
    owner.kind === "user"
      ? `${githubUrl()}/settings/apps/new`
      : `${githubUrl()}/organizations/${encodeURIComponent(owner.login)}/settings/apps/new`;
  return `${base}?state=${encodeURIComponent(state)}`;
}

function escapeHtml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * A page that posts `manifest` to GitHub, with a button rather than an
 * auto-submit so the human sees what they are about to create. The manifest
 * is HTML-escaped into the form field.
 */
export function manifestFormHtml(manifest: AppManifest, postUrl: string): string {
  const perms = Object.entries(manifest.default_permissions)
    .map(([k, v]) => `<li><code>${escapeHtml(k)}</code>: ${escapeHtml(v)}</li>`)
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Create ${escapeHtml(manifest.name)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem}button{font:inherit;padding:.5rem 1rem}</style>
</head><body>
<h1>Create the GitHub App <code>${escapeHtml(manifest.name)}</code></h1>
<p>Private, no webhook. Repository permissions:</p>
<ul>${perms}</ul>
<p>No <code>workflows</code> and no <code>administration</code>: agents acting as this App cannot edit CI or branch protection.</p>
<form action="${escapeHtml(postUrl)}" method="post">
<input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(manifest))}">
<button type="submit">Continue to GitHub</button>
</form>
</body></html>
`;
}

/**
 * Save an App's credentials under `dir/<slug>/`: `key.pem` (mode 0600) and
 * `app.json` (id, slug, client id, owner, URL). The client secret and webhook
 * secret are dropped. Refuses to overwrite an existing key.
 *
 * @returns the paths written.
 */
export function saveAppCredentials(dir: string, app: AppConversion): { keyPath: string; infoPath: string } {
  const appDir = join(dir, app.slug);
  mkdirSync(appDir, { recursive: true, mode: 0o700 });
  const keyPath = join(appDir, "key.pem");
  const infoPath = join(appDir, "app.json");
  // `wx` fails if the file exists, so a second run cannot clobber a working key.
  try {
    writeFileSync(keyPath, app.pem, { flag: "wx", mode: 0o600 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`${keyPath} already exists; not overwriting it`);
    throw e;
  }
  const info = { id: app.id, slug: app.slug, clientId: app.client_id, owner: app.owner?.login ?? null, url: app.html_url };
  writeFileSync(infoPath, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o644 });
  return { keyPath, infoPath };
}
