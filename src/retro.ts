/**
 * The team's retro: one author session, on a schedule, over what the runs of
 * the last few days show went wrong, which fixes the causes where they live
 * (a role's prompt or lane, crew.yaml) or files what only crew itself can fix.
 * crew gives it the evidence as a digest of the run logs; the transcripts are
 * there for it to read when the digest is not enough.
 */
import { join } from "node:path";
import type { Config } from "./config.js";
import { WayfinderRunSource, type Run, type Session } from "./dashboard/runs.js";
import type { LoopPorts } from "./loop.js";

/** Sessions listed per agent under each heading, so the digest stays readable. */
const LIST_MAX = 6;

const minutes = (s: Session) => (s.endedAt ? (Date.parse(s.endedAt) - Date.parse(s.startedAt)) / 60_000 : 0);

/**
 * A plain-text summary of `runs` for the retro: per agent, what its sessions
 * cost and how they ended, then the ones that failed, blocked or ran longest,
 * each with its run id (a directory under `runsDir`), then the loop's own
 * escalations and fatal errors.
 */
export function retroDigest(runs: readonly Run[], runsDir: string): string {
  const byAgent = new Map<string, { run: Run; s: Session }[]>();
  for (const run of runs) for (const s of run.sessions) byAgent.set(s.agent, [...(byAgent.get(s.agent) ?? []), { run, s }]);
  const out = [`${runs.length} runs. Each run id is a directory under ${runsDir}: loop.log, and <session>.jsonl per session.`];
  const line = ({ run, s }: { run: Run; s: Session }) =>
    `    ${run.id} ${Math.round(minutes(s))} min $${(s.costUsd ?? 0).toFixed(2)} ${s.task}` + (s.result.reason ? ` :: ${s.result.reason}` : "");
  for (const [agent, all] of [...byAgent].sort(([a], [b]) => a.localeCompare(b))) {
    const kinds = new Map<string, number>();
    for (const { s } of all) kinds.set(s.result.kind, (kinds.get(s.result.kind) ?? 0) + 1);
    const cost = all.reduce((t, { s }) => t + (s.costUsd ?? 0), 0);
    const hours = all.reduce((t, { s }) => t + minutes(s), 0) / 60;
    const changes = all.filter(({ s }) => s.result.verdict === "changes").length;
    out.push(
      `\n${agent}: ${all.length} sessions, $${cost.toFixed(2)}, ${hours.toFixed(1)} h; ` +
        [...kinds].map(([k, n]) => `${k} ${n}`).join(", ") +
        (changes ? `; ${changes} changes verdicts` : ""),
    );
    const failed = all.filter(({ s }) => s.exit !== 0 || s.result.kind === "none");
    const blocked = all.filter(({ s }) => s.result.kind === "blocked");
    const longest = [...all].sort((a, b) => minutes(b.s) - minutes(a.s)).slice(0, 3);
    for (const [heading, list] of [["failed or no RESULT", failed], ["blocked", blocked], ["longest", longest]] as const) {
      if (list.length === 0) continue;
      out.push(`  ${heading} (${list.length}):`, ...list.slice(0, LIST_MAX).map(line));
    }
  }
  const events = runs.flatMap((r) => r.events.filter((e) => e.kind === "escalated" || e.kind === "fatal" || e.kind === "warn").map((e) => ({ r, e })));
  if (events.length) {
    out.push(`\nLoop escalations, warnings and fatal errors (${events.length}):`);
    out.push(...events.slice(0, LIST_MAX * 3).map(({ r, e }) => `    ${r.id} ${e.kind}: ${e.text.slice(0, 200)}`));
  }
  return out.join("\n");
}

/** `crew retro`: one session as `config.retro.role` over the last `retro.days` of runs. */
export async function runRetro(config: Config, ports: LoopPorts, stateDir: string, now = new Date()): Promise<void> {
  if (!config.retro) throw new Error("crew.yaml has no retro: section naming the role that runs it");
  const { role, days } = config.retro;
  const runsDir = join(stateDir, "runs");
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const runs = (await new WayfinderRunSource(runsDir).listRuns()).filter((r) => r.startedAt >= since);
  await ports.session({ mode: "retro", role, days, digest: retroDigest(runs, runsDir) });
}
