/**
 * `crew setup`: create what crew expects on GitHub, its labels in every project
 * repo and one open log issue per role. Creates only what is missing.
 */
import { roleLabelFor, type Config } from "./config.js";
import { fetchBoard, type GitHubAccess } from "./github.js";
import { isTrustedLogin } from "./trust.js";

export async function setupProject(access: GitHubAccess, config: Config, log: (line: string) => void): Promise<void> {
  // crew ignores a log issue opened by anyone else, so creating one would only leave litter.
  if (!isTrustedLogin(config, access.login)) {
    throw new Error(`${access.login} is not in the config's humans or agentLogins; log in as one of them (gh auth login)`);
  }
  const L = config.labels;
  const labels: [name: string, color: string, description: string][] = [
    [L.needsReview, "FBCA04", "Waiting for the reviewer agent"],
    [L.changes, "D93F0B", "Waiting for the authoring agent"],
    [L.approved, "0E8A16", "The reviewer agent approved it"],
    [L.needsHuman, "B60205", "The loop has stopped; remove to hand the PR back"],
    [L.log, "5319E7", "An agent's run log"],
    ...Object.keys(config.roles).map((r): [string, string, string] => [roleLabelFor(config, r), "1D76DB", "A role's pull request"]),
  ];
  for (const repo of config.repos) {
    const [owner, name] = repo.split("/") as [string, string];
    for (const [label, color, description] of labels) {
      try {
        await access.forRepo(repo).rest.issues.createLabel({ owner, repo: name, name: label, color, description });
        log(`${repo}: created label ${label}`);
      } catch (e) {
        const errors = (e as { response?: { data?: { errors?: { code?: string }[] } } }).response?.data?.errors;
        if (!errors?.some((x) => x.code === "already_exists")) throw e;
      }
    }
  }

  const { logIssues } = await fetchBoard(access, config);
  // Log issues live in the control repo.
  const [owner, name] = config.repos[0]!.split("/") as [string, string];
  for (const [role, r] of Object.entries(config.roles)) {
    const title = `Agent log: ${r.title ?? role}`;
    if (logIssues[role] !== undefined) continue;
    const { data } = await access.forRepo(config.repos[0]!).rest.issues.create({
      owner,
      repo: name,
      title,
      labels: [L.log],
      body: `🤖 **orchestrator**: the run log of the \`${role}\` agent, one comment per run.`,
    });
    log(`${config.repos[0]}: created issue #${data.number} "${title}"`);
  }
  log(`ok: ${config.project} has its labels and log issues`);
}
