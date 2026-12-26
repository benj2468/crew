/**
 * Which GitHub crew talks to: github.com, or the one `GH_HOST` names (GitHub
 * Enterprise Server, or a `<name>.ghe.com` tenant). The same variable `gh`
 * reads, so crew and every `gh` it starts agree. It comes from the host's
 * environment, never from crew.yaml: it decides where credentials are sent.
 */
type Env = Readonly<Record<string, string | undefined>>;

/** The GitHub host name, e.g. `github.com`. */
export const githubHost = (env: Env = process.env): string => env.GH_HOST || "github.com";

/** The web root, without a trailing slash. */
export const githubUrl = (env: Env = process.env): string => "https://" + githubHost(env);

const inCloud = (host: string) => host === "github.com" || host.endsWith(".ghe.com");

/** The REST API's root on `host`, for Octokit's `baseUrl`. */
export function apiUrl(host: string = githubHost()): string {
  return inCloud(host) ? `https://api.${host}` : `https://${host}/api/v3`;
}

/** The variables `gh` takes a token for `host` from, first one first. A server never gets github.com's. */
export function tokenVars(host: string = githubHost()): [string, string] {
  return inCloud(host) ? ["GH_TOKEN", "GITHUB_TOKEN"] : ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];
}
