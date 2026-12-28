/**
 * The loop's decisions, as data: what one `review` or `work <role>` pass
 * would do next, given the open PRs. Pure, so `crew dry-run` can print it and
 * the real loop can act on it, and the two cannot disagree.
 *
 * It mirrors wayfinder's `run-loop.sh` with `DRY_RUN=1`: each PR advances by
 * at most one agent session (a review or a response), because what comes
 * after depends on what that session posts. States the pass itself sets
 * (adoption, re-queueing, escalation) are carried forward within the pass.
 */
import { authors, roleLabelFor, type Config } from "./config.js";
import { Gates } from "./gates.js";
import { cycleCounts, parseMarker } from "./markers.js";
import { peerRequests } from "./peers.js";
import { inLoop, loopState, openedByCrew, roleOfBranch, type LoopState, type PrSnapshot } from "./status.js";

/** A PR, by repo and number. */
export interface PrRef {
  repo: string;
  number: number;
}

/** One thing a pass would do. */
export type PlanStep =
  /** Label a newly seen agent PR as its role's and queue it for review. */
  | { kind: "adopt"; pr: PrRef; role: string; label: string }
  /** Put a PR back in the review queue: it has no state, or its head moved past the reviewed commit. */
  | { kind: "requeue"; pr: PrRef; why: "untracked" | "head-moved"; reviewedSha?: string }
  /** Stop the loop on a PR and hand it to a human. */
  | { kind: "escalate"; pr: PrRef; reason: string }
  /** Run another author role on a PR, read-only, for a peer review the PR is owed. Comes before the reviewer's review. */
  | { kind: "peer-review"; pr: PrRef; role: string; author: string | null; head: string }
  /** Run the reviewer on a PR. */
  | {
      kind: "review";
      pr: PrRef;
      /** The PR's author role, or null if it is no role's. */
      author: string | null;
      /** This review's round in the current cycle, 1-based. */
      round: number;
      /** Restarts used in the current cycle. */
      restarts: number;
      head: string;
      /** Gates the PR's files trip: a human signs off after approval. */
      gates: string[];
    }
  /** Run a PR's author on the reviewer's requested changes. */
  | { kind: "respond"; pr: PrRef; author: string }
  /** Submit the approver App's review (`github.approver`), or hand to a human if it needs one. */
  | { kind: "approve"; pr: PrRef }
  /** Merge an approved PR (`merge:` in the config). */
  | { kind: "merge"; pr: PrRef }
  /** Run an author role in work mode. `atLimit`: it may only answer the human, not start anything. */
  | { kind: "work"; role: string; open: number; atLimit: boolean }
  /** Skip an author's work run: at its WIP limit with nothing of the human's to answer. */
  | { kind: "idle"; role: string; open: number };

interface Tracked {
  snap: PrSnapshot;
  ref: PrRef;
  /** Null for a PR on no role's branch: it is reviewed, but no role answers for it. */
  role: string | null;
  state: LoopState;
}

/** The PRs in the loop among `snaps`, each with its role and state, in repo/number order. */
function trackedPrs(config: Config, snaps: readonly PrSnapshot[]): Tracked[] {
  const out: Tracked[] = [];
  for (const snap of snaps) {
    if (!inLoop(config, snap)) continue;
    out.push({ snap, ref: { repo: snap.repo, number: snap.number }, role: roleOfBranch(config, snap.headRefName), state: loopState(config, snap.labels) });
  }
  return out.sort((a, b) => a.ref.repo.localeCompare(b.ref.repo) || a.ref.number - b.ref.number);
}

/**
 * `items` in the order the loop drives them: bug fixes (titles starting
 * `fix`) first, then by number, then repo. Fixes first because a broken main
 * blocks every role.
 */
export function fixFirst<T>(items: readonly T[], snapOf: (t: T) => Pick<PrSnapshot, "title" | "number" | "repo">): T[] {
  const notFix = (t: T) => Number(!/^fix/.test(snapOf(t).title));
  return [...items].sort(
    (a, b) => notFix(a) - notFix(b) || snapOf(a).number - snapOf(b).number || snapOf(a).repo.localeCompare(snapOf(b).repo),
  );
}

/** The newest marker on a PR across every cycle, or null. */
export function lastMarker(config: Config, snap: PrSnapshot) {
  for (let i = snap.reviews.length - 1; i >= 0; i--) {
    const m = parseMarker(snap.reviews[i]!.body, config.markerTags);
    if (m) return m;
  }
  return null;
}

/** Whether the reviewer approved this very commit and no human is waiting for an answer. */
function approvedHead(config: Config, snap: PrSnapshot): boolean {
  const m = lastMarker(config, snap);
  return (
    !snap.draft &&
    loopState(config, snap.labels) === "approved" &&
    m?.verdict === "approve" &&
    m.sha === snap.headSha &&
    snap.lastWord?.trust !== "human"
  );
}

/** Whether every PR of `role` needs a human's approval (`humanApproval`). */
export function needsHumanApproval(config: Config, role: string | null): boolean {
  const r = role === null ? undefined : config.roles[role];
  return r?.kind === "author" && r.humanApproval === true;
}

/** Whether the approver App owes `snap` its approving review. */
export function approvalDue(config: Config, snap: PrSnapshot): boolean {
  if (needsHumanApproval(config, roleOfBranch(config, snap.headRefName))) return false;
  return config.github.approver !== undefined && !snap.approverDone && approvedHead(config, snap);
}

/**
 * Whether crew may merge `snap`: `merge:` is on, the reviewer approved this
 * very commit, no human is waiting for an answer, and GitHub says it can go in.
 */
export function mergeReady(config: Config, snap: PrSnapshot): boolean {
  return config.merge !== undefined && snap.mergeable && approvedHead(config, snap);
}

/**
 * One review pass over every PR in the loop (`inLoop`) that is not a draft. A draft is still
 * being written: it is not adopted, reviewed or handed back until it is marked
 * ready, and then it goes on from whatever state its labels say.
 *
 * 1. **Adopt** agent PRs without their role label (→ needs-review).
 * 2. **Reconcile**: a PR with no state → needs-review; an approved or
 *    changes PR whose head is not the last reviewed sha → needs-review.
 * 3. **Advance** each PR one session, bug fixes (`fix…` titles) first:
 *    needs-review → a review, or escalation past the round cap; changes → the
 *    author role responds (a PR that is no role's waits for a push); approved → a merge, if {@link mergeReady}. Other approved
 *    PRs, and needs-human ones, wait. A review is preceded
 *    by a peer review for each role the PR is owed one by (see `peers.ts`).
 */
export function planReview(config: Config, snaps: readonly PrSnapshot[]): PlanStep[] {
  const prs = trackedPrs(config, snaps).filter((p) => !p.snap.draft);
  const steps: PlanStep[] = [];

  for (const p of prs) {
    if (p.role === null) continue;
    const label = roleLabelFor(config, p.role);
    if (p.snap.labels.includes(label)) continue;
    steps.push({ kind: "adopt", pr: p.ref, role: p.role, label });
    p.state = "needs-review";
  }

  for (const p of prs) {
    if (p.state === "untracked") {
      steps.push({ kind: "requeue", pr: p.ref, why: "untracked" });
      p.state = "needs-review";
      continue;
    }
    if (p.state !== "approved" && p.state !== "changes") continue;
    const m = lastMarker(config, p.snap);
    if (m && m.sha !== p.snap.headSha) {
      steps.push({ kind: "requeue", pr: p.ref, why: "head-moved", reviewedSha: m.sha });
      p.state = "needs-review";
    }
  }

  const gates = new Gates(config);
  const { roundsPerCycle } = config.limits;
  for (const p of fixFirst(prs, (p) => p.snap)) {
    if (p.state === "needs-review") {
      const { rounds, restarts } = cycleCounts(p.snap.reviews, p.snap.handbackAt, config.markerTags);
      const round = rounds + 1;
      if (round > roundsPerCycle) {
        steps.push({ kind: "escalate", pr: p.ref, reason: `it has had ${roundsPerCycle} review rounds` });
        p.state = "needs-human";
        continue;
      }
      for (const r of peerRequests(config, p.snap.reviews, p.role).outstanding) {
        steps.push({ kind: "peer-review", pr: p.ref, role: r.role, author: p.role, head: p.snap.headSha });
      }
      const files = p.snap.files.map((path) => ({ repo: p.snap.repo, path }));
      steps.push({
        kind: "review",
        pr: p.ref,
        author: p.role,
        round,
        restarts,
        head: p.snap.headSha,
        gates: gates.tripped(files),
      });
    } else if (p.state === "changes" && p.role !== null) {
      steps.push({ kind: "respond", pr: p.ref, author: p.role });
    } else if (p.state === "approved" && approvalDue(config, p.snap)) {
      steps.push({ kind: "approve", pr: p.ref });
    } else if (p.state === "approved" && mergeReady(config, p.snap)) {
      steps.push({ kind: "merge", pr: p.ref });
    }
  }
  return steps;
}

/** When each waiting review step last had a pass started for it, by step: poke's record, ISO-8601. */
export type ReviewsStarted = Record<string, string>;

/** How long before poke starts another pass for a step the last one left as it was. */
const REVIEW_RETRY_MS = 60 * 60_000;

/**
 * Whether poke should start a review pass at `now`, and the record to keep if
 * it does. It should when some step is waiting that no pass has been started
 * for in the last hour. A step is the same one while its PR has the same head
 * and the same posts, so real progress is picked up at once, and a session
 * that keeps failing without changing anything is retried hourly, not on
 * every poke.
 */
export function reviewDue(
  config: Config,
  snaps: readonly PrSnapshot[],
  started: Readonly<ReviewsStarted>,
  now: Date,
): { due: boolean; started: ReviewsStarted } {
  const out: ReviewsStarted = {};
  let due = false;
  for (const step of planReview(config, snaps)) {
    if (!("pr" in step)) continue;
    const { repo, number } = step.pr;
    const snap = snaps.find((s) => s.repo === repo && s.number === number)!;
    const key = `${repo}#${number} ${step.kind} ${snap.headSha} ${snap.reviews.length}`;
    const last = Date.parse(started[key] ?? "");
    if (now.getTime() - last < REVIEW_RETRY_MS) {
      out[key] = started[key]!;
    } else {
      due = true;
      out[key] = now.toISOString();
    }
  }
  return { due, started: out };
}

/**
 * A `work <role>` turn: the role's own work run, unless
 * it is at its WIP limit (of PRs crew opened) with no PR where the human has the last word (a
 * session could then only conclude it has nothing to do).
 *
 * @throws if `role` is not an author role.
 */
export function planWork(config: Config, snaps: readonly PrSnapshot[], role: string): PlanStep[] {
  if (config.roles[role]?.kind !== "author") throw new Error(`${role} is not an author role`);
  const mine = trackedPrs(config, snaps).filter((p) => p.role === role);
  const open = mine.filter((p) => openedByCrew(config, p.snap)).length;
  const atLimit = open >= config.limits.wipPerRole;
  const feedback = mine.some((p) => p.snap.lastWord?.trust === "human");
  return [atLimit && !feedback ? { kind: "idle", role, open } : { kind: "work", role, open, atLimit }];
}

/**
 * The author roles a human is waiting on: each with a PR where the human has
 * the last word, and the newest such word. `poke` starts a role's run once per
 * new timestamp.
 */
export function feedbackDue(config: Config, snaps: readonly PrSnapshot[]): { role: string; at: string }[] {
  const newest = new Map<string, string>();
  for (const p of trackedPrs(config, snaps)) {
    const w = p.snap.lastWord;
    if (w?.trust !== "human" || p.role === null) continue;
    const seen = newest.get(p.role);
    if (seen === undefined || Date.parse(w.at) > Date.parse(seen)) newest.set(p.role, w.at);
  }
  return authors(config).flatMap(([role]) => (newest.has(role) ? [{ role, at: newest.get(role)! }] : []));
}

/** Render steps one per line, PRs as `#n` (or `name#n` in a multi-repo project). */
export function formatPlan(config: Config, steps: readonly PlanStep[]): string {
  if (steps.length === 0) return "nothing to do";
  const multi = config.repos.length > 1;
  const ref = (r: PrRef) => `${multi ? r.repo.split("/")[1] : ""}#${r.number}`;
  const title = (role: string) => config.roles[role]?.title ?? role;
  const whose = (author: string | null) => (author === null ? "no role" : title(author));
  const reviewer = Object.entries(config.roles).find(([, r]) => r.kind === "reviewer")!;
  const { roundsPerCycle, restartsPerCycle, wipPerRole } = config.limits;
  return steps
    .map((s) => {
      switch (s.kind) {
        case "adopt":
          return `${ref(s.pr)} adopt as ${title(s.role)}: add ${s.label}, → needs-review`;
        case "requeue":
          return s.why === "untracked"
            ? `${ref(s.pr)} requeue: no state label, → needs-review`
            : `${ref(s.pr)} requeue: head moved past reviewed ${s.reviewedSha!.slice(0, 7)}, → needs-review`;
        case "escalate":
          return `${ref(s.pr)} escalate to a human: ${s.reason}`;
        case "peer-review":
          return `${ref(s.pr)} peer review by ${title(s.role)}: ${whose(s.author)}'s PR, head ${s.head.slice(0, 7)}`;
        case "review": {
          let line =
            `${ref(s.pr)} review by ${title(reviewer[0])}: ${whose(s.author)}'s PR, round ${s.round}/${roundsPerCycle}, ` +
            `restarts ${s.restarts}/${restartsPerCycle}, head ${s.head.slice(0, 7)}`;
          if (s.gates.length) line += `; gates: ${s.gates.join(", ")}`;
          return line;
        }
        case "respond":
          return `${ref(s.pr)} respond by ${title(s.author)}`;
        case "approve":
          return `${ref(s.pr)} approve as ${config.github.approver}, or hand to a human if it needs one`;
        case "merge":
          return `${ref(s.pr)} merge (${config.merge}), or hand to a human if it needs one`;
        case "work":
          return `work by ${title(s.role)}: ${s.open}/${wipPerRole} open${s.atLimit ? ", at the limit: may only answer the human" : ""}`;
        case "idle":
          return `skip ${title(s.role)}: at the WIP limit (${s.open}/${wipPerRole}) with nothing of the human's to answer`;
      }
    })
    .join("\n");
}
