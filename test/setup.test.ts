import { describe, expect, it } from "vitest";
import type { GitHubAccess } from "../src/github.js";
import { setupProject } from "../src/setup.js";
import { baseDoc, cfg } from "./fixtures.js";

const config = cfg(baseDoc());
const roles = Object.keys(config.roles);

/** A GitHub that already has the log label and `openTitles` as log issues. */
function fake(login: string, openTitles: string[]) {
  const labels: string[] = [];
  const issues: string[] = [];
  const rest = {
    pulls: { list: "pulls" },
    issues: {
      listForRepo: "issues",
      createLabel: async ({ name }: { name: string }) => {
        if (name === config.labels.log) throw Object.assign(new Error("422"), { response: { data: { errors: [{ code: "already_exists" }] } } });
        labels.push(name);
      },
      create: async ({ title }: { title: string }) => {
        issues.push(title);
        return { data: { number: issues.length } };
      },
    },
  };
  const paginate = async (route: string) =>
    route === "issues"
      ? openTitles.map((title, number) => ({ number, title, labels: [config.labels.log], user: { login: config.humans[0]! } }))
      : [];
  const access = { login, forRepo: () => ({ rest, paginate }) } as unknown as GitHubAccess;
  return { access, labels, issues };
}

describe("setupProject", () => {
  it("creates only the missing labels and log issues", async () => {
    const title = (r: string) => `Agent log: ${config.roles[r]!.title ?? r}`;
    const gh = fake(config.humans[0]!, [title(roles[0]!)]);
    await setupProject(gh.access, config, () => {});
    expect(gh.labels).toContain(config.labels.needsReview);
    expect(gh.labels).not.toContain(config.labels.log);
    expect(gh.issues).toEqual(roles.slice(1).map(title));
  });

  it("creates nothing for a login crew would ignore", async () => {
    const gh = fake("stranger", []);
    await expect(setupProject(gh.access, config, () => {})).rejects.toThrow("stranger");
    expect([...gh.labels, ...gh.issues]).toEqual([]);
  });
});
