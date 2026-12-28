/**
 * Authenticating as crew's GitHub App.
 *
 * The pure parts (where the credentials live, what they must contain, which
 * repos the App can reach, whether its live permissions still match the ones
 * crew asked for) are here and tested; `github.ts` turns them into clients.
 */
import { join } from "node:path";
import { APP_PERMISSIONS } from "./app.js";
import type { Problem } from "./check.js";
import { authors, type Config } from "./config.js";

/** An App's credentials, as `crew app create` saved them. */
export interface AppCredentials {
  id: number;
  slug: string;
  privateKey: string;
}

/** The directory holding `key.pem` and `app.json` for an App. */
export function resolveAppDir(slug: string, env: Readonly<Record<string, string | undefined>>, home: string): string {
  if (env.CREW_APP_DIR) return env.CREW_APP_DIR;
  return join(env.XDG_CONFIG_HOME || join(home, ".config"), "crew", "apps", slug);
}

function readOrExplain(read: (path: string) => string, path: string): string {
  try {
    return read(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw new Error(code === "ENOENT" ? `${path} does not exist (run crew app create?)` : `cannot read ${path}: ${code ?? "error"}`);
  }
}

/**
 * Load credentials from `dir`, through `read` (a file reader, injected for
 * tests). Checks that `app.json` names the expected slug, so a directory
 * pointing at the wrong App fails here rather than as a 404 later.
 *
 * @throws with the path and what is wrong: a missing file, unparseable JSON,
 *   a slug mismatch, or a key that is not PEM.
 */
export function loadAppCredentials(dir: string, slug: string, read: (path: string) => string): AppCredentials {
  const infoPath = join(dir, "app.json");
  const keyPath = join(dir, "key.pem");
  let info: { id?: unknown; slug?: unknown };
  try {
    info = JSON.parse(readOrExplain(read, infoPath));
  } catch (e) {
    if ((e as Error).message.startsWith(infoPath)) throw e;
    throw new Error(`${infoPath} is not valid JSON`);
  }
  if (typeof info.id !== "number" || typeof info.slug !== "string") {
    throw new Error(`${infoPath} must have a numeric id and a slug`);
  }
  if (info.slug !== slug) {
    throw new Error(`${infoPath} is for App ${info.slug}, but the config names ${slug}`);
  }
  const privateKey = readOrExplain(read, keyPath);
  // Never echo the file: a malformed key file may still hold secret material.
  if (!/^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(privateKey.trimStart())) {
    throw new Error(`${keyPath} is not a PEM private key`);
  }
  return { id: info.id, slug, privateKey };
}

/**
 * Find the App's installation for each repo, through `lookup` (resolves a
 * repo to its installation id, or null when the App is not installed there).
 *
 * @returns the installation id per repo, or every repo the App cannot reach.
 */
export async function installationsFor(
  repos: readonly string[],
  lookup: (repo: string) => Promise<number | null>,
): Promise<{ ok: true; installations: Map<string, number> } | { ok: false; missing: string[] }> {
  const found = await Promise.all(repos.map(async (repo) => [repo, await lookup(repo)] as const));
  const missing = found.filter(([, id]) => id === null).map(([repo]) => repo);
  if (missing.length) return { ok: false, missing };
  return { ok: true, installations: new Map(found as [string, number][]) };
}

/** The permissions `config`'s App must have: {@link APP_PERMISSIONS}, plus `workflows` if a role may edit them. */
export function appPermissions(config: Config): Record<string, string> {
  return { ...APP_PERMISSIONS, ...(authors(config).some(([, r]) => r.workflows) && { workflows: "write" }) };
}

/**
 * Compare the App's live permissions with `want`. Every
 * difference is an error: a permission crew never asked for (`workflows`,
 * `administration`, or write where read was enough) breaks guardrail layer 1,
 * and a missing one means crew cannot do its job.
 */
export function permissionProblems(
  actual: Readonly<Record<string, string>>,
  want: Readonly<Record<string, string>> = APP_PERMISSIONS,
): Problem[] {
  const problems: Problem[] = [];
  for (const [perm, level] of Object.entries(actual)) {
    if (!(perm in want)) {
      problems.push({ level: "error", message: `the App has ${perm}: ${level}, which crew never asked for; remove it in the App's settings` });
    } else if (want[perm] !== level) {
      problems.push({ level: "error", message: `the App has ${perm}: ${level}, but crew asks for ${want[perm]}` });
    }
  }
  for (const perm of Object.keys(want)) {
    if (!(perm in actual)) problems.push({ level: "error", message: `the App lacks ${perm}: ${want[perm]}, which crew needs` });
  }
  return problems;
}
