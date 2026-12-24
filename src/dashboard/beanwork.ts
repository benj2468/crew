/**
 * Which beans are being worked on, read from open pull requests.
 *
 * A status stored in a bean reaches the default branch only when its PR
 * merges, by which time the work is usually over, so a stored `in-progress` is
 * out of date almost by definition. The board works it out instead: an open
 * bean is in progress while an open PR, draft or not, says it is part of it or
 * completes it. Work with no PR does not show, on purpose: work happens in
 * public.
 */
import type { Config } from "../config.js";
import { isTrustedLogin } from "../trust.js";
import type { Bean } from "./beans.js";

/** The fields of a REST pull request that say which beans it works on. */
export interface RawWorkPull {
  number: number;
  title: string;
  html_url: string;
  draft?: boolean;
  body: string | null;
  user: { login: string } | null;
}

/** An open pull request, as a bean's card links it. */
export interface WorkPr {
  repo: string;
  number: number;
  title: string;
  url: string;
  draft: boolean;
}

/** An open pull request with the ids its description says it works on (unchecked: they may name no bean). */
export interface BeanWork extends WorkPr {
  beans: string[];
}

/** An id with the Markdown that may wrap it: `` `wf-1` ``, `**wf-1**`, `[wf-1](url)`, `wf-1 (the board half)`. */
const ID = String.raw`[*_\`\[]{0,3}([a-z0-9][a-z0-9-]*)[*_\`\]]{0,3}(?:[ \t]?\([^()\n]*\))?`;
const CLAIM = /(?<!\bnot[ \t])\b(?:part[ \t]+of|completes)\b[*_]{0,2}:?[ \t]+/gi;
const FIRST = new RegExp(ID, "iy");
const NEXT = new RegExp(String.raw`(?:[ \t]*,[ \t]*(?:and[ \t]+)?|[ \t]+(?:and|&)[ \t]+)${ID}`, "iy");

/**
 * The ids a PR description claims with `Part of <id>` or `Completes <id>`,
 * the two phrases agents are told to use, and any listed straight after
 * (`Completes wf-1, wf-2 and wf-3`). A bean the PR only mentions, or files, is
 * not one it works on. HTML comments are ignored. Ordinary words can come back
 * too ("part of the plan"), so match the result against real beans.
 */
export function claimedBeans(body: string): string[] {
  const text = body.replace(/<!--[\s\S]*?-->/g, "");
  const out = new Set<string>();
  for (const claim of text.matchAll(CLAIM)) {
    let at = claim.index + claim[0].length;
    for (let re = FIRST; ; re = NEXT) {
      re.lastIndex = at;
      const m = re.exec(text);
      if (!m) break;
      out.add(m[1]!.toLowerCase());
      at = re.lastIndex;
    }
  }
  return [...out];
}

/**
 * The beans `pulls` (a repo's open PRs) claim. Any branch counts, but only
 * PRs opened by a human of the project or the team: a stranger's PR must not
 * move the board.
 */
export function beanWork(config: Config, repo: string, pulls: readonly RawWorkPull[]): BeanWork[] {
  return pulls.flatMap((p) => {
    if (!isTrustedLogin(config, p.user?.login)) return [];
    const beans = claimedBeans(p.body ?? "");
    return beans.length ? [{ repo, number: p.number, title: p.title, url: p.html_url, draft: p.draft === true, beans }] : [];
  });
}

/** What the board shows for one bean. */
export interface ShownWork {
  /** The status whose column the bean belongs in. The stored one stays what an edit is measured against. */
  shownStatus: string;
  /** The open PRs working on it, by number. */
  prs: WorkPr[];
}

/**
 * Where `bean` belongs given the open PRs' claims. A draft or to-do bean with
 * a PR is in progress, and one stored as in progress without a PR is to do.
 * Completed and scrapped stay as stored. `work` undefined means GitHub could
 * not be read, so the stored status is all there is.
 */
export function shownWork(bean: Pick<Bean, "id" | "status">, work: readonly BeanWork[] | undefined): ShownWork {
  if (!work) return { shownStatus: bean.status, prs: [] };
  const prs = work
    .filter((w) => w.beans.includes(bean.id.toLowerCase()))
    .map(({ beans: _, ...pr }) => pr)
    .sort((a, b) => a.number - b.number);
  const open = bean.status === "draft" || bean.status === "todo" || bean.status === "in-progress";
  if (!open) return { shownStatus: bean.status, prs };
  if (prs.length) return { shownStatus: "in-progress", prs };
  return { shownStatus: bean.status === "in-progress" ? "todo" : bean.status, prs };
}
