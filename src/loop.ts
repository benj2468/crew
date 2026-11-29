/**
 * The review loop, driven: what `crew review`, `crew work <role>` and
 * `crew sweep` do, against injected {@link LoopPorts}.
 *
 * Ports wayfinder's `run-loop.sh` (`review_all`, `review_cycle`, `cmd_work`).
 * Every decision is made from GitHub state re-read after each session, never
 * from what a session says it did: the only part of a session's own result the
 * loop believes is `blocked`, which can only stop the loop, never advance it.
 * Each pass over a PR adds a review, so the round cap bounds every cycle.
 */
import { roleLabelFor, type Config } from "./config.js";
import { Lanes } from "./lanes.js";
import { cycleCounts, parseMarker } from "./markers.js";
import { fixFirst, lastMarker, planReview, type PrRef } from "./plan.js";
import { agentRoleOf, loopState, type LoopState, type PrSnapshot } from "./status.js";
import type { RunResult, Task } from "./task.js";

/** What the loop needs from the world. The real ones are GitHub and the Agent SDK; tests use fakes. */
export interface LoopPorts {
  /** Every open PR in the project's repos (agent PRs are picked out by the loop). */
  snapshots(): Promise<PrSnapshot[]>;
  /** A fresh read of one PR, after a session may have changed it. */
  snapshot(pr: PrRef): Promise<PrSnapshot>;
  /** Add and remove labels on a PR. Called only with a non-empty change. */
  editLabels(pr: PrRef, add: string[], remove: string[]): Promise<void>;
  /** Post a comment on a PR as the orchestrator. */
  comment(pr: PrRef, body: string): Promise<void>;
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
  readonly lanes: Lanes;

  constructor(
    readonly config: Config,
    readonly ports: LoopPorts,
    snaps: readonly PrSnapshot[],
  ) {
    for (const s of snaps) this.#labels.set(key(refOf(s)), [...s.labels]);
    this.lanes = new Lanes(config);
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

  async escalate(pr: PrRef, reason: string) {
    this.ports.log(`#${pr.number} escalated: ${reason}`);
    await this.setState(pr, this.config.labels.needsHuman);
    await this.ports.comment(
      pr,
      `${this.config.agentSignature} **orchestrator**: stopping the agent loop on this PR: ${reason}. ` +
        `Remove \`${this.config.labels.needsHuman}\` to hand it back to the loop.` +
        this.cc,
    );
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

  /** Why an approved PR still needs a human: files outside its author's lane, or gates tripped. Empty if neither. */
  gateReason(role: string, snap: PrSnapshot): string {
    const files = snap.files.map((path) => ({ repo: snap.repo, path }));
    const reasons: string[] = [];
    const stray = this.lanes.outOfLane(role, files).map((f) => f.path);
    if (stray.length) reasons.push(`it changes files outside the ${this.title(role)} lane (${stray.join(", ")})`);
    for (const g of this.config.gates) {
      const hit = files.filter((f) => this.lanes.gatesFor(f).includes(g.name)).map((f) => f.path);
      if (hit.length) reasons.push(`it touches ${g.name} (${hit.join(", ")})`);
    }
    return reasons.join("; ");
  }

  markerCount(snap: PrSnapshot): number {
    return snap.reviews.filter((r) => parseMarker(r.body, this.config.markerTags)).length;
  }

  /** Re-read `pr` until it carries more markers than `before`, or give up (null). */
  async awaitMarker(pr: PrRef, before: number): Promise<PrSnapshot | null> {
    for (let i = 0; i < MARKER_READS; i++) {
      const snap = await this.ports.snapshot(pr);
      if (this.markerCount(snap) > before) return snap;
      if (i < MARKER_READS - 1) await this.ports.sleep(MARKER_WAIT_MS);
    }
    return null;
  }

  /** Drive one PR through review ⇄ response until it is approved, escalated, or waiting outside the loop. */
  async cycle(pr: PrRef, role: string) {
    const { roundsPerCycle: cap, restartsPerCycle: maxRestarts } = this.config.limits;
    const L = this.config.labels;
    for (;;) {
      const state = this.state(pr);
      if (state === "needs-review") {
        const snap = await this.ports.snapshot(pr);
        const { rounds, restarts } = cycleCounts(snap.reviews, snap.handbackAt, this.config.markerTags);
        const round = rounds + 1;
        if (round > cap) return this.escalate(pr, `it has had ${cap} review rounds`);
        const files = snap.files.map((path) => ({ repo: snap.repo, path }));
        const before = this.markerCount(snap);
        await this.ports.session({
          mode: "review",
          pr,
          author: role,
          round,
          restarts,
          head: snap.headSha,
          outOfLane: this.lanes.outOfLane(role, files).map((f) => f.path),
          gates: [...new Set(files.flatMap((f) => this.lanes.gatesFor(f)))],
        });
        const after = await this.awaitMarker(pr, before);
        if (!after) return this.escalate(pr, `the ${this.reviewer}'s run posted no verdict marker`);
        const m = lastMarker(this.config, after)!;

        if (m.verdict === "approve") {
          let latest = after;
          if (m.notes > 0) {
            const final = round >= cap;
            await this.ports.session({ mode: "notes", pr, author: role, final });
            if (!final) {
              latest = await this.ports.snapshot(pr);
              if (latest.headSha !== after.headSha) {
                await this.setState(pr, L.needsReview);
                continue;
              }
            }
          }
          const why = this.gateReason(role, latest);
          return why ? this.flagHuman(pr, why) : this.setState(pr, L.approved);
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
          } else if (m.next === "restart") {
            return this.escalate(
              pr,
              `the ${this.reviewer} asked to restart again, but all ${maxRestarts} restart(s) are used, so a human decides`,
            );
          } else {
            return this.escalate(
              pr,
              `the ${this.reviewer} handed it to a human after ${cap} rounds. Its latest review says what needs deciding`,
            );
          }
        }
        await this.setState(pr, L.changes);
      } else if (state === "changes") {
        const result = await this.ports.session({ mode: "respond", pr, author: role });
        if (result?.kind === "blocked") return this.escalate(pr, `the author is blocked (${result.reason})`);
        await this.setState(pr, L.needsReview);
      } else {
        return;
      }
    }
  }
}

/**
 * One review pass: adopt new agent PRs, re-queue stale ones, then drive each
 * waiting PR through review ⇄ response, bug fixes first.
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
  const agentPrs = snaps.flatMap((s) => {
    const role = agentRoleOf(config, s);
    return role === null ? [] : [{ s, role }];
  });
  for (const { s, role } of fixFirst(agentPrs, (p) => p.s)) await pass.cycle(refOf(s), role);
}

/**
 * `work <role>`: the review pass (so waiting reviews don't go stale), the
 * role's own session, then the review pass again for whatever it opened or
 * pushed. At its WIP limit with no PR where a human has the last word, the
 * role's session is skipped: it could only conclude there is nothing to do.
 *
 * @throws if `role` is not an author role.
 */
export async function runWork(config: Config, ports: LoopPorts, role: string): Promise<void> {
  if (config.roles[role]?.kind !== "author") throw new Error(`${role} is not an author role`);
  await runReview(config, ports);
  const mine = (await ports.snapshots()).filter((s) => agentRoleOf(config, s) === role);
  const open = mine.length;
  const atLimit = open >= config.limits.wipPerRole;
  if (atLimit && !mine.some((s) => s.lastWord?.trust === "human")) {
    ports.log(`${config.roles[role]!.title ?? role} is at the WIP limit (${open}/${config.limits.wipPerRole}) with no unanswered feedback; nothing to do`);
    return;
  }
  await ports.session({ mode: "work", role, open });
  await runReview(config, ports);
}

/** The reviewer's sweep: one session over whatever the loop missed. */
export async function runSweep(_config: Config, ports: LoopPorts): Promise<void> {
  await ports.session({ mode: "sweep" });
}
