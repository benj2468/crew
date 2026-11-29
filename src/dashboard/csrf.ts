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
import { randomBytes, timingSafeEqual } from "node:crypto";

/** Request headers as `node:http` presents them (lower-case names). */
export type Headers = Readonly<Record<string, string | string[] | undefined>>;

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

/** Whether a `Host` header (or an `Origin`'s host) names this machine's loopback. */
export function isLocalHost(host: string | undefined): boolean {
  return host !== undefined && LOOPBACK.test(host);
}

/** A fresh random token for one server process (32 bytes, hex). */
export function newCsrfToken(): string {
  return randomBytes(32).toString("hex");
}

/** The verdict on one request. */
export type RequestCheck = { ok: true } | { ok: false; reason: string };

function header(headers: Headers, name: string): string | undefined {
  const v = headers[name];
  return Array.isArray(v) ? v[0] : v;
}

/** Check any request: its `Host` must be loopback. */
export function checkRequest(headers: Headers): RequestCheck {
  return isLocalHost(header(headers, "host")) ? { ok: true } : { ok: false, reason: "Host is not a loopback name" };
}

/**
 * Check a state-changing POST: the {@link checkRequest} rules, plus
 *
 * - `formToken` (the `_csrf` field) equals `secret`, compared in constant time;
 * - an `Origin` header, if sent, is a loopback origin (`null` is refused);
 * - a `Sec-Fetch-Site` header, if sent, is `same-origin` or `none`.
 */
export function checkPost(headers: Headers, formToken: string | null, secret: string): RequestCheck {
  const host = checkRequest(headers);
  if (!host.ok) return host;

  const origin = header(headers, "origin");
  if (origin !== undefined) {
    let originHost: string;
    try {
      const u = new URL(origin);
      originHost = u.protocol === "http:" || u.protocol === "https:" ? u.host : "";
    } catch {
      originHost = "";
    }
    if (!isLocalHost(originHost)) return { ok: false, reason: "Origin is not this dashboard" };
  }

  const site = header(headers, "sec-fetch-site");
  if (site !== undefined && site !== "same-origin" && site !== "none") {
    return { ok: false, reason: `Sec-Fetch-Site is ${site}` };
  }

  const a = Buffer.from(formToken ?? "", "utf8");
  const b = Buffer.from(secret, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "missing or wrong CSRF token" };
  return { ok: true };
}
