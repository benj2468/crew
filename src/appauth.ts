/**
 * Authenticating as crew's GitHub App.
 *
 * The pure parts (where the credentials live, what they must contain, which
 * repos the App can reach, whether its live permissions still match the ones
 * crew asked for) are here and tested; `github.ts` turns them into clients.
 */
import { APP_PERMISSIONS } from "./app.js";
import type { Problem } from "./check.js";

/** An App's credentials, as `crew app create` saved them. */
export interface AppCredentials {
  id: number;
  slug: string;
  privateKey: string;
}

/** The directory holding `key.pem` and `app.json` for an App. */
export function resolveAppDir(_slug: string, _env: Readonly<Record<string, string | undefined>>, _home: string): string {
  throw new Error("not implemented");
}

/**
 * Load credentials from `dir`, through `read` (a file reader, injected for
 * tests). Checks that `app.json` names the expected slug, so a directory
 * pointing at the wrong App fails here rather than as a 404 later.
 *
 * @throws with the path and what is wrong: a missing file, unparseable JSON,
 *   a slug mismatch, or a key that is not PEM.
 */
export function loadAppCredentials(_dir: string, _slug: string, _read: (path: string) => string): AppCredentials {
  throw new Error("not implemented");
}

/**
 * Find the App's installation for each repo, through `lookup` (resolves a
 * repo to its installation id, or null when the App is not installed there).
 *
 * @returns the installation id per repo, or every repo the App cannot reach.
 */
export async function installationsFor(
  _repos: readonly string[],
  _lookup: (repo: string) => Promise<number | null>,
): Promise<{ ok: true; installations: Map<string, number> } | { ok: false; missing: string[] }> {
  throw new Error("not implemented");
}

/**
 * Compare the App's live permissions with {@link APP_PERMISSIONS}. Every
 * difference is an error: a permission crew never asked for (`workflows`,
 * `administration`, or write where read was enough) breaks guardrail layer 1,
 * and a missing one means crew cannot do its job.
 */
export function permissionProblems(_actual: Readonly<Record<string, string>>): Problem[] {
  throw new Error("not implemented");
}

/** Kept so the import is used while stubbed. */
export const EXPECTED_PERMISSIONS = APP_PERMISSIONS;
