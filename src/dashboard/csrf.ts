/**
 * Request checks for a server that is reachable only through 127.0.0.1.
 *
 * Binding to loopback keeps other machines out, but not other web pages in
 * the manager's own browser: a page on any site can make the browser send a
 * request to `localhost:4177`. Two checks close that:
 *
 * - **Host**: a DNS-rebinding page reaches us under its own hostname, so any
 *   `Host` that is not a loopback name is refused. The port is not checked,
 *   since the SSH tunnel's local port is the manager's choice.
 * - **CSRF**: a cross-site form post carries the browser's request but not
 *   the token embedded in our pages (another origin cannot read them), so
 *   every state-changing POST must echo it.
 */

/** Request headers as `node:http` presents them (lower-case names). */
export type Headers = Readonly<Record<string, string | string[] | undefined>>;

/** Whether a `Host` header (or an `Origin`'s host) names this machine's loopback. */
export function isLocalHost(host: string | undefined): boolean {
  throw new Error("not implemented");
}

/** A fresh random token for one server process (32 bytes, hex). */
export function newCsrfToken(): string {
  throw new Error("not implemented");
}

/** The verdict on one request. */
export type RequestCheck = { ok: true } | { ok: false; reason: string };

/** Check any request: its `Host` must be loopback. */
export function checkRequest(headers: Headers): RequestCheck {
  throw new Error("not implemented");
}

/**
 * Check a state-changing POST: the {@link checkRequest} rules, plus
 *
 * - `formToken` (the `_csrf` field) equals `secret`, compared in constant time;
 * - an `Origin` header, if sent, is a loopback origin (`null` is refused);
 * - a `Sec-Fetch-Site` header, if sent, is `same-origin` or `none`.
 */
export function checkPost(headers: Headers, formToken: string | null, secret: string): RequestCheck {
  throw new Error("not implemented");
}
