/**
 * The review loop, driven: what `crew review`, `crew work <role>` and
 * `crew sweep` do, against injected {@link LoopPorts}.
 *
 * Ports wayfinder's `run-loop.sh` (`review_all`, `review_cycle`, `cmd_work`).
 * Every decision is made from GitHub state re-read after each session, never
 * from what a session says it did: the only part of a session's own result the
 * loop believes is `blocked`, which can only stop the loop, never advance it.
 * Each pass over a PR adds a review, so the round cap bounds every cycle.
 *
 * Peer reviews (`peers.ts`) run inside a PR's step, before the reviewer's
 * review or right after a verdict that asks for them. They are input to the
 * reviewer and never change a PR's state themselves: a step counts as moving
 * the PR only through the review around them.
 */
import { roleLabelFor, type Config, type MergeMethod } from "./config.js";
import { Gates, ownRules } from "./gates.js";
import { cycleCounts, parseMarker, type Marker } from "./markers.js";
import { hasPeerReview, peerRequests } from "./peers.js";
import { approvalDue, fixFirst, lastMarker, mergeReady, needsHumanApproval, planReview, type PrRef } from "./plan.js";
import { inLoop, loopState, openedByCrew, roleOfBranch, type LoopState, type PrSnapshot } from "./status.js";
import type { RunResult, Task } from "./task.js";

/** What the loop needs from the world. The real ones are GitHub and the Agent SDK; tests use fakes. */
export interface LoopPorts {
  /** Every open PR in the project's repos (the loop picks out its own). */
  snapshots(): Promise<PrSnapshot[]>;
  /** A fresh read of one PR, after a session may have changed it. */
  snapshot(pr: PrRef): Promise<PrSnapshot>;
  /** Add and remove labels on a PR. Called only with a non-empty change. */
  editLabels(pr: PrRef, add: string[], remove: string[]): Promise<void>;
  /** Post a comment on a PR as the orchestrator. */
  comment(pr: PrRef, body: string): Promise<void>;
  /** Close a PR, leaving its branch. Only the loop closes, and only on a reviewer's reject. */
  close(pr: PrRef): Promise<void>;
  /** Merge a PR if its head is still `sha`. Rejects when GitHub refuses. */
  merge(pr: PrRef, sha: string, method: MergeMethod): Promise<void>;
  /** Approve `sha` as the approver App. Called only with `github.approver` set. */
  approve(pr: PrRef, sha: string, body: string): Promise<void>;
  /** Run one agent session to completion. Null when it gave no readable result (or failed). */
  session(task: Task): Promise<RunResult | null>;
  /** Wait, so GitHub's reads can catch up with a session's writes. */
  sleep(ms: number): Promise<void>;
  /** One line for the run's log. */
  log(line: string): void;
}

/** How many times to re-read a PR for a review's marker before deciding the review posted none. */
const MARKER_READS = 4;
const MARKER_WAIT_MS = 5_000;

/** GitHub lists at most this many of a PR's files. */
const MAX_LISTED_FILES = 3_000;

/** The label change that leaves exactly `want` among the state labels. */
export function labelEdits(config: Config, have: readonly string[], want: string): { add: string[]; remove: string[] } {
  const L = config.labels;
  const states = [L.needsReview, L.changes, L.approved, L.needsHuman];
  return {
    add: have.includes(want) ? [] : [want],
    remove: states.filter((s) => s !== want && have.includes(s)),
  };
}

const key = (pr: PrRef) => `${pr.repo}#${pr.number}`;
const refOf = (s: PrSnapshot): PrRef => ({ repo: s.repo, number: s.number });

/** One pass's view of the PRs: GitHub's labels, overlaid with what this pass has set (GitHub's reads lag its writes). */
class Pass {
  readonly #labels = new Map<string, string[]>();
  readonly #state = new Map<string, LoopState>();
  /** Peer requests this pass has answered (`pr role at`), in case GitHub has not caught up with the answer. */
  readonly #peersDone = new Set<string>();
  readonly gates: Gates;

  constructor(
    readonly config: Config,
    readonly ports: LoopPorts,
    snaps: readonly PrSnapshot[],
  ) {
    for (const s of snaps) this.#labels.set(key(refOf(s)), [...s.labels]);
    this.gates = new Gates(config);
  }

  state(pr: PrRef): LoopState {
    return this.#state.get(key(pr)) ?? loopState(this.config, this.#labels.get(key(pr)) ?? []);
  }

  get reviewer(): string {
    const [name, r] = Object.entries(this.config.roles).find(([, r]) => r.kind === "reviewer")!;
    return r.title ?? name;
  }

  title(role: string): string {
    return this.config.roles[role]?.title ?? role;
  }

  async addLabel(pr: PrRef, label: string) {
    const have = this.#labels.get(key(pr)) ?? [];
    if (have.includes(label)) return;
    await this.ports.editLabels(pr, [label], []);
    this.#labels.set(key(pr), [...have, label]);
  }

  async setState(pr: PrRef, want: string) {
    const have = this.#labels.get(key(pr)) ?? [];
    const { add, remove } = labelEdits(this.config, have, want);
    this.#state.set(key(pr), loopState(this.config, [want]));
    if (add.length === 0 && remove.length === 0) return;
    this.ports.log(`#${pr.number} → ${want}`);
    await this.ports.editLabels(pr, add, remove);
    this.#labels.set(key(pr), [...have.filter((l) => !remove.includes(l)), ...add]);
  }

  /**
   * The line that notifies the humans by name. Only the notices a human must
   * act on carry it, so a human can watch the repo on "participating and
   * @mentions" and hear from the team only when it needs them.
   */
  get cc(): string {
    return `\n\ncc ${this.config.humans.map((h) => `@${h}`).join(" ")}`;
  }

  /** `role`: the PR's author role. A PR of no role has no label to keep it in the loop once needs-human is gone. */
  async escalate(pr: PrRef, role: string | null, reason: string) {
    this.ports.log(`#${pr.number} escalated: ${reason}`);
    await this.setState(pr, this.config.labels.needsHuman);
    await this.ports.comment(
      pr,
      `${this.config.agentSignature} **orchestrator**: stopping the agent loop on this PR: ${reason}. ` +
        (role === null
          ? `Replace \`${this.config.labels.needsHuman}\` with \`${this.config.labels.needsReview}\` to hand it back to the loop.`
          : `Remove \`${this.config.labels.needsHuman}\` to hand it back to the loop.`) +
        this.cc,
    );
  }

  /**
   * The reviewer rejected the PR: it should not exist. An agent's PR is
   * closed, since polishing it for rounds first only spends budget on code
   * that will not land. A human's own PR is never closed by the loop: the
   * objection goes to that human instead.
   */
  async reject(pr: PrRef, role: string | null, author: string | null) {
    if (author !== null && this.config.humans.includes(author)) {
      await this.escalate(pr, role, `the ${this.reviewer} rejected it, but a human opened it, so a human decides. Its latest review says why`);
      return;
    }
    this.ports.log(`#${pr.number} rejected by the ${this.reviewer}: closing`);
    const have = this.#labels.get(key(pr)) ?? [];
    const L = this.config.labels;
    const remove = [L.needsReview, L.changes, L.approved, L.needsHuman].filter((l) => have.includes(l));
    if (remove.length > 0) await this.ports.editLabels(pr, [], remove);
    this.#labels.set(key(pr), have.filter((l) => !remove.includes(l)));
    this.#state.set(key(pr), "untracked");
    await this.ports.comment(
      pr,
      `${this.config.agentSignature} **orchestrator**: the ${this.reviewer} rejected this PR, so it is closed. ` +
        `Its latest review says why. The branch is kept: reopen the PR to overrule the rejection, ` +
        `and it re-enters the loop for a fresh review.` +
        this.cc,
    );
    await this.ports.close(pr);
  }

  /** Approved, but a human must look before merging. */
  async flagHuman(pr: PrRef, reason: string) {
    this.ports.log(`#${pr.number} flagged for a human: ${reason}`);
    await this.setState(pr, this.config.labels.approved);
    await this.addLabel(pr, this.config.labels.needsHuman);
    this.#state.set(key(pr), "needs-human");
    await this.ports.comment(
      pr,
      `${this.config.agentSignature} **orchestrator**: the ${this.reviewer} approved this, but it needs a human's review before merging: ${reason}.` +
        this.cc,
    );
  }

  /**
   * Why an approved PR still needs a human: the reviewer judged it outside its
   * author's lane (`lane=out` on the approval), its author's role has
   * `humanApproval`, it trips a gate, or crew would
   * otherwise merge a change to the team's own rules. Empty if none.
   */
  gateReason(role: string | null, snap: PrSnapshot, m: Marker): string {
    const files = snap.files.map((path) => ({ repo: snap.repo, path }));
    const reasons: string[] = [];
    if (m.outOfLane && role !== null) reasons.push(`the ${this.reviewer} judged it outside the ${this.title(role)} lane`);
    if (needsHumanApproval(this.config, role)) reasons.push(`every PR of the ${this.title(role!)} does`);
    for (const g of this.config.gates) {
      const hit = files.filter((f) => this.gates.gatesFor(f).includes(g.name)).map((f) => f.path);
      if (hit.length) reasons.push(`it touches ${g.name} (${hit.join(", ")})`);
    }
    // Either way no human need look again, so the team's own rules wait for one.
    if (this.config.merge || this.config.github.approver) {
      const rules = ownRules(this.config, files);
      if (rules.length) reasons.push(`it changes the team's own rules (${rules.join(", ")})`);
      if (files.length >= MAX_LISTED_FILES) reasons.push("it changes more files than GitHub lists, so the gates cannot be checked");
    }
    return reasons.join("; ");
  }

  /** Why `snap` still needs a human, unless one has handed it back since the approval: that is their sign-off. */
  unsigned(role: string | null, snap: PrSnapshot): string {
    const signedOff = cycleCounts(snap.reviews, snap.handbackAt, this.config.markerTags).rounds === 0;
    return signedOff ? "" : this.gateReason(role, snap, lastMarker(this.config, snap)!);
  }

  /** Give the approver App's review to an approved PR that needs no human. A refusal is retried on a later pass. */
  async approve(pr: PrRef, role: string | null): Promise<void> {
    if (!this.config.github.approver) return;
    const snap = await this.ports.snapshot(pr);
    if (!approvalDue(this.config, snap)) return;
    const why = this.unsigned(role, snap);
    if (why) return this.flagHuman(pr, why);
    try {
      await this.ports.approve(pr, snap.headSha, `${this.config.agentSignature} Approving: the ${this.reviewer} approved ${snap.headSha}.`);
      this.ports.log(`#${pr.number} approved by ${this.config.github.approver}`);
    } catch (e) {
      this.ports.log(`#${pr.number}: the approver could not approve: ${(e as Error).message}`);
    }
  }

  /**
   * Merge an approved PR, if it is ready. One that needs a human goes to them
   * instead, unless a human has handed it back since the approval: that is
   * their sign-off. A refusal leaves it approved, for a human or a later pass.
   */
  async merge(pr: PrRef, role: string | null): Promise<void> {
    if (!this.config.merge) return;
    const snap = await this.ports.snapshot(pr);
    if (!mergeReady(this.config, snap)) return;
    const why = this.unsigned(role, snap);
    if (why) return this.flagHuman(pr, why);
    this.#state.set(key(pr), "untracked"); // one try a pass
    try {
      await this.ports.merge(pr, snap.headSha, this.config.merge);
      this.ports.log(`#${pr.number} merged (${this.config.merge})`);
    } catch (e) {
      this.ports.log(`#${pr.number} approved but not merged: ${(e as Error).message}`);
    }
  }

  markerCount(snap: PrSnapshot): number {
    return snap.reviews.filter((r) => parseMarker(r.body, this.config.markerTags)).length;
  }

  /** Re-read `pr` until `seen` holds of it, or give up (null). */
  async awaitPost(pr: PrRef, seen: (snap: PrSnapshot) => boolean): Promise<PrSnapshot | null> {
    for (let i = 0; i < MARKER_READS; i++) {
      const snap = await this.ports.snapshot(pr);
      if (seen(snap)) return snap;
      if (i < MARKER_READS - 1) await this.ports.sleep(MARKER_WAIT_MS);
    }
    return null;
  }

  /** Re-read `pr` until it carries more markers than `before`, or give up (null). */
  awaitMarker(pr: PrRef, before: number): Promise<PrSnapshot | null> {
    return this.awaitPost(pr, (snap) => this.markerCount(snap) > before);
  }

  /**
   * Run a peer-review session for each peer review `pr` is owed, in config
   * order, and return the PR as last read with how many sessions ran.
   *
   * A peer whose session posts no review (or ends blocked) gets one posted on
   * its behalf, `verdict=none`, so the request is answered and no later pass
   * retries it. A peer never escalates the PR: only the reviewer decides.
   */
  async runPeers(pr: PrRef, author: string | null, snap: PrSnapshot): Promise<{ snap: PrSnapshot; ran: number }> {
    const { outstanding, ignored } = peerRequests(this.config, snap.reviews, author);
    for (const i of ignored) this.ports.log(`#${pr.number}: ignoring a peer-review request for ${i.role}: ${i.why}`);
    let latest = snap;
    let ran = 0;
    for (const req of outstanding) {
      const done = `${key(pr)} ${req.role} ${req.at}`;
      if (this.#peersDone.has(done)) continue;
      this.#peersDone.add(done);
      const head = latest.headSha;
      const result = await this.ports.session({ mode: "peer-review", pr, role: req.role, author, head });
      ran++;
      if (result?.kind === "blocked") {
        this.ports.log(`#${pr.number}: the ${this.title(req.role)}'s peer review is blocked (${result.reason}); taken as no review`);
      }
      const after = await this.awaitPost(pr, (s) => hasPeerReview(s.reviews, req.role, req.at));
      if (after) {
        latest = after;
        continue;
      }
      this.ports.log(`#${pr.number}: the ${this.title(req.role)} posted no peer review; closing the request`);
      await this.ports.comment(
        pr,
        `<!-- crew-peer-review role=${req.role} sha=${head} verdict=none -->\n` +
          `${this.config.agentSignature} **orchestrator**: the ${this.title(req.role)}'s session posted no peer review, ` +
          `so this request is closed without one.`,
      );
    }
    return { snap: latest, ran };
  }

  /**
   * Advance one PR by one step: a review (with the author's notes run, when an
   * approval carries notes) or the author's response. Returns whether a
   * session ran, so a pass knows when nothing is left to do. An
   * approved PR is merged if crew may, which is no session. An escalated one,
   * or one waiting outside the loop, takes no step. Nor does one with changes
   * asked of it that is no role's (`role` null): whoever opened it pushes.
   */
  async step(pr: PrRef, role: string | null): Promise<boolean> {
    const { roundsPerCycle: cap, restartsPerCycle: maxRestarts } = this.config.limits;
    const L = this.config.labels;
    const state = this.state(pr);
    if (state === "changes") {
      if (role === null) return false;
      const now = await this.ports.snapshot(pr);
      if (now.draft) return false;
      const before = now.headSha;
      const result = await this.ports.session({ mode: "respond", pr, author: role });
      if (result?.kind === "blocked") {
        await this.escalate(pr, role, `the author is blocked (${result.reason})`);
        return true;
      }
      if (result === null && (await this.ports.snapshot(pr)).headSha === before) {
        // The session failed (killed, timed out, crashed) before pushing
        // anything: reviewing the same commit again would waste a round.
        // Leave the PR waiting on its author for the next run, and take no
        // step, so this pass cannot loop on a session that keeps failing.
        this.ports.log(`#${pr.number}: the author's session ended without a result or a push; it stays with the author`);
        return false;
      }
      await this.setState(pr, L.needsReview);
      return true;
    }
    if (state === "approved") {
      await this.approve(pr, role);
      // Not if approving just handed it to a human.
      if (this.state(pr) === "approved") await this.merge(pr, role);
    }
    if (state !== "needs-review") return false;

    const read = await this.ports.snapshot(pr);
    // Turned back into a draft since the pass began.
    if (read.draft) return false;
    const { rounds, restarts } = cycleCounts(read.reviews, read.handbackAt, this.config.markerTags);
    const round = rounds + 1;
    if (round > cap) {
      await this.escalate(pr, role, `it has had ${cap} review rounds`);
      return false;
    }
    // The reviewer always reviews with the peers' input in hand.
    const snap = (await this.runPeers(pr, role, read)).snap;
    const files = snap.files.map((path) => ({ repo: snap.repo, path }));
    const before = this.markerCount(snap);
    await this.ports.session({
      mode: "review",
      pr,
      author: role,
      round,
      restarts,
      head: snap.headSha,
      gates: this.gates.tripped(files),
    });
    const after = await this.awaitMarker(pr, before);
    if (!after) {
      await this.escalate(pr, role, `the ${this.reviewer}'s run posted no verdict marker`);
      return true;
    }
    const m = lastMarker(this.config, after)!;

    if (m.verdict === "reject") {
      await this.reject(pr, role, after.author);
      return true;
    }

    if (m.peers.length > 0) {
      const { ran } = await this.runPeers(pr, role, after);
      if (ran > 0 && m.verdict === "approve") {
        // Not approved yet: the reviewer asked for the peers' input, so it
        // reviews again with it, as a normal round (on the last round, that
        // means the round cap hands the PR to a human).
        this.ports.log(`#${pr.number}: the ${this.reviewer} asked for peer reviews before approving; it reviews again with them`);
        await this.setState(pr, L.needsReview);
        return true;
      }
    }

    if (m.verdict === "approve") {
      let latest = after;
      if (m.notes > 0 && role !== null) {
        const final = round >= cap;
        await this.ports.session({ mode: "notes", pr, author: role, final });
        if (!final) {
          latest = await this.ports.snapshot(pr);
          if (latest.headSha !== after.headSha) {
            // The author acted on the notes: review again, on a later pass.
            await this.setState(pr, L.needsReview);
            return true;
          }
        }
      }
      const why = this.gateReason(role, latest, m);
      if (why) await this.flagHuman(pr, why);
      else await this.setState(pr, L.approved);
      return true;
    }

    // The reviewer handed it to a human before the last round: a premise
    // objection, or a call that is not the agents' to make. No more rounds.
    if (m.next === "human" && round < cap) {
      await this.escalate(
        pr,
        role,
        `the ${this.reviewer} handed it to a human on round ${round}. Its latest review says what needs deciding`,
      );
      return true;
    }

    // Changes still wanted on the last round: the reviewer either restarts
    // the cycle (once, by default) or hands the PR to a human.
    if (round >= cap) {
      const used = cycleCounts(after.reviews, after.handbackAt, this.config.markerTags).restarts;
      if (m.next === "restart" && used <= maxRestarts) {
        this.ports.log(`#${pr.number}: the ${this.reviewer} restarted the review cycle (${used}/${maxRestarts})`);
        await this.ports.comment(
          pr,
          `${this.config.agentSignature} **orchestrator**: the ${this.reviewer} restarted the review cycle ` +
            `(restart ${used} of ${maxRestarts}). The round count resets; its latest review is the brief.`,
        );
      } else {
        await this.escalate(
          pr,
          role,
          m.next === "restart"
            ? `the ${this.reviewer} asked to restart again, but all ${maxRestarts} restart(s) are used, so a human decides`
            : `the ${this.reviewer} handed it to a human after ${cap} rounds. Its latest review says what needs deciding`,
        );
        return true;
      }
    }
    await this.setState(pr, L.changes);
    return true;
  }
}

/**
 * One review pass, over every PR in the loop but the drafts: adopt new ones, re-queue stale ones, then drive every
 * waiting PR through review ⇄ response, breadth first: each round gives every
 * PR one step (bug fixes first), and rounds repeat until none takes a step.
 * Depth first, one PR's whole cycle (a rework can take many minutes) would
 * hold up every PR behind it. The round caps bound each PR, so this ends.
 */
export async function runReview(config: Config, ports: LoopPorts): Promise<void> {
  const snaps = await ports.snapshots();
  const pass = new Pass(config, ports, snaps);
  for (const step of planReview(config, snaps)) {
    if (step.kind === "adopt") {
      ports.log(`adopting #${step.pr.number} (${pass.title(step.role)})`);
      await pass.addLabel(step.pr, roleLabelFor(config, step.role));
      await pass.setState(step.pr, config.labels.needsReview);
    } else if (step.kind === "requeue") {
      await pass.setState(step.pr, config.labels.needsReview);
    }
  }
  const order = fixFirst(snaps.filter((s) => inLoop(config, s) && !s.draft), (s) => s);
  for (let moved = true; moved; ) {
    moved = false;
    for (const s of order) if (await pass.step(refOf(s), roleOfBranch(config, s.headRefName))) moved = true;
  }
}

/**
 * `work <role>`: the role's own session, and nothing else. Whatever it opens
 * or pushes is picked up by the review pass crew starts when the turn ends
 * (`runThenReview`). At its WIP limit (of PRs crew opened) with no PR where a human has the last
 * word, the session is skipped: it could only conclude there is nothing to do.
 *
 * @throws if `role` is not an author role.
 */
export async function runWork(config: Config, ports: LoopPorts, role: string): Promise<void> {
  if (config.roles[role]?.kind !== "author") throw new Error(`${role} is not an author role`);
  const mine = (await ports.snapshots()).filter((s) => inLoop(config, s) && roleOfBranch(config, s.headRefName) === role);
  const open = mine.filter((s) => openedByCrew(config, s)).length;
  const atLimit = open >= config.limits.wipPerRole;
  if (atLimit && !mine.some((s) => s.lastWord?.trust === "human")) {
    ports.log(`${config.roles[role]!.title ?? role} is at the WIP limit (${open}/${config.limits.wipPerRole}) with no unanswered feedback; nothing to do`);
    return;
  }
  await ports.session({ mode: "work", role, open });
}

/** The reviewer's sweep: one session over whatever the loop missed. */
export async function runSweep(_config: Config, ports: LoopPorts): Promise<void> {
  await ports.session({ mode: "sweep" });
}
