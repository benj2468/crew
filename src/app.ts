/**
 * Creating crew's GitHub App through the App Manifest flow.
 *
 * GitHub has no API that creates an App outright: a logged-in human must
 * confirm a manifest in the browser, after which GitHub redirects back with a
 * one-hour code that is exchanged for the App's id and private key. This
 * module holds the pure parts of that flow (the manifest, the form that posts
 * it, where the credentials are saved); the CLI runs the local server.
 */

/**
 * The repository permissions crew's App gets: read and write code, PRs and
 * issues, read CI results. Deliberately absent: `workflows` (no agent can
 * edit CI, whatever it is talked into) and `administration` (none can change
 * branch protection). Guardrail layer 1 in design 01.
 */
export const APP_PERMISSIONS = {
  contents: "write",
  pull_requests: "write",
  issues: "write",
  metadata: "read",
  checks: "read",
  statuses: "read",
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
export function appManifest(_opts: { name: string; url: string; redirectUrl: string }): AppManifest {
  throw new Error("not implemented");
}

/** The URL the manifest form posts to, carrying `state` for the callback to check. */
export function manifestPostUrl(_owner: AppOwner, _state: string): string {
  throw new Error("not implemented");
}

/**
 * A page that posts `manifest` to GitHub, with a button rather than an
 * auto-submit so the human sees what they are about to create. The manifest
 * is HTML-escaped into the form field.
 */
export function manifestFormHtml(_manifest: AppManifest, _postUrl: string): string {
  throw new Error("not implemented");
}

/**
 * Save an App's credentials under `dir/<slug>/`: `key.pem` (mode 0600) and
 * `app.json` (id, slug, client id, owner, URL). The client secret and webhook
 * secret are dropped. Refuses to overwrite an existing key.
 *
 * @returns the paths written.
 */
export function saveAppCredentials(_dir: string, _app: AppConversion): { keyPath: string; infoPath: string } {
  throw new Error("not implemented");
}
