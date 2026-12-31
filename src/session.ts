/**
 * One agent session through the Agent SDK: the `claude-login` backend of
 * design 01. The session's process runs wrapped (memory scope, nice, the
 * project's shell; see `runtime.ts`), with no MCP servers, only the project's
 * own settings, and every tool call passed through `policy.ts` first.
 */
import { spawn, spawnSync } from "node:child_process";
import type { WriteStream } from "node:fs";
import { query, type HookCallback, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { answerPrompt, checkToolCall, type PolicyContext } from "./policy.js";
import { wrapCommand, type WrapOptions } from "./runtime.js";

/** Everything one session needs. */
export interface SessionSpec {
  cwd: string;
  /** Appended to Claude Code's own system prompt (the role's prompt files). */
  systemPrompt: string;
  /** The task message. */
  prompt: string;
  model: string;
  budgetUsd?: number;
  timeoutMs: number;
  env: Record<string, string>;
  wrap: WrapOptions;
  /** A settings file layered over the project's (wayfinder: its agents' deny list). */
  settingsPath?: string;
  policy: PolicyContext;
  /** Claude Code plugin directories to load. Their MCP servers are not (`strictMcpConfig`). */
  plugins?: string[];
  /**
   * The Claude Code executable. Default: the native binary the SDK ships for
   * this platform (dynamically linked, so on NixOS it needs nix-ld).
   */
  executable?: string;
  /** Claude Code's permission mode. Default `auto`; tests use `default`, where every Bash call prompts. */
  permissionMode?: "auto" | "default";
  /** Receives every SDK message as one JSON line (the dashboard reads these). */
  transcript: WriteStream;
  /** Receives the session process's stderr. */
  stderr: WriteStream;
  /**
   * Called before every tool call and every 30 s: clears build caches if the disk is nearly
   * full, and returns a note for the agent when it did, else null.
   */
  lowDisk?: () => string | null;
}

/** How a session ended. */
export interface SessionOutcome {
  /** 0 when the SDK reported success. */
  exit: number;
  /** API-equivalent estimate; null when the session never produced a result. */
  costUsd: number | null;
  /** The session's final text, from which the RESULT line is read. */
  finalText: string | null;
  /** MCP servers the session reported loading. Should always be empty. */
  mcpServers: string[];
  /** Tool calls the policy refused. */
  denials: number;
  /** Permission prompts crew answered (in place of a person): allowed, denied. */
  prompts: { allowed: number; denied: number };
  /** Why it failed, when it did. */
  error?: string;
}

/** How often a session's disk is checked between tool calls. */
const DISK_POLL_MS = 30_000;

/** Parse a `90m`-style duration (as `limits.runTimeout`) into milliseconds. */
export function durationMs(d: string): number {
  const m = /^(\d+)([smh])$/.exec(d);
  if (!m) throw new Error(`not a duration: ${d}`);
  return Number(m[1]) * { s: 1_000, m: 60_000, h: 3_600_000 }[m[2] as "s" | "m" | "h"];
}

/** How long before its timeout a session is told to wrap up: a quarter of it, at most 15 min. */
export function wrapUpMs(timeoutMs: number): number {
  return Math.min(15 * 60_000, Math.floor(timeoutMs / 4));
}

/** What a session is told on every tool call once it is in its wrap-up time. */
export function wrapUpNote(msLeft: number): string {
  return (
    `crew: this turn ends in ${Math.max(0, Math.round(msLeft / 60_000))} min, and crew stops it then. Start nothing new. ` +
    `Commit what you have, push it to your branch, open or update its PR (a draft if it is unfinished) saying what is ` +
    `done and what is left, and end with your RESULT line. Work you do not push is kept only as crew's salvage push.`
  );
}

/**
 * Why a Bash call must not run, or null: it may run (its `timeout`, else
 * Claude Code's 2 min default) past the wrap-up point, or, once there, past
 * a minute before the session is stopped.
 */
export function bashOverrun(timeout: unknown, now: number, softAt: number, hardAt: number): string | null {
  const asked = typeof timeout === "number" ? timeout : 120_000;
  const left = Math.max(30_000, (now < softAt ? softAt : hardAt - 60_000) - now);
  if (asked <= left) return null;
  const what = now < softAt ? "before this turn must wrap up" : "before crew stops this turn";
  return `This call may run ${Math.ceil(asked / 60_000)} min, but only ${Math.floor(left / 60_000)} min are left ${what}. Pass a timeout of at most ${left} ms, or run a smaller job.`;
}

/** Run one session to completion (or its timeout) and report how it ended. Never throws for a session failure. */
export async function runSession(spec: SessionSpec): Promise<SessionOutcome> {
  const out: SessionOutcome = { exit: 1, costUsd: null, finalText: null, mcpServers: [], denials: 0, prompts: { allowed: 0, denied: 0 } };
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), spec.timeoutMs);
  const hardAt = Date.now() + spec.timeoutMs;
  const softAt = hardAt - wrapUpMs(spec.timeoutMs);

  // Stopped (systemd stops the unit, or ^C): stop the whole session, which
  // runs in a scope of its own and would otherwise outlive crew, then exit
  // once it has unwound rather than go on to the loop's next step.
  const scopeUnit = spec.wrap.scope ? `crew-session-${process.pid}-${Date.now()}` : undefined;
  let stopped: NodeJS.Signals | null = null;
  const onStop = (signal: NodeJS.Signals) => {
    stopped = signal;
    abort.abort();
    if (scopeUnit) spawnSync("systemctl", ["--user", "stop", `${scopeUnit}.scope`], { stdio: "ignore" });
  };
  process.once("SIGTERM", onStop);
  process.once("SIGINT", onStop);

  let diskNote: string | null = null;
  // Also between tool calls: one cargo build can fill the disk on its own.
  const diskTimer = spec.lowDisk && setInterval(() => (diskNote = spec.lowDisk!() ?? diskNote), DISK_POLL_MS);
  // A full disk must not crash crew mid-session (it then records no outcome): lose the lines instead.
  for (const [name, stream] of [["transcript", spec.transcript], ["stderr", spec.stderr]] as const) {
    stream.on("error", (e) => process.stderr.write(`crew: session ${name} log failed: ${e.message}\n`));
  }
  const guard: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    diskNote = spec.lowDisk?.() ?? diskNote;
    const reason = checkToolCall(spec.policy, input.tool_name, input.tool_input);
    if (reason !== null) out.denials++;
    // Not a policy refusal: a call that would run into the wrap-up time, which the session can retry shorter.
    const late = reason ?? (input.tool_name === "Bash" ? bashOverrun((input.tool_input as { timeout?: unknown }).timeout, Date.now(), softAt, hardAt) : null);
    if (late === null) return {};
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: late } };
  };
  const clock: HookCallback = async (input) => {
    if (input.hook_event_name !== "PostToolUse") return {};
    const notes = [diskNote, Date.now() < softAt ? null : wrapUpNote(hardAt - Date.now())].filter((n) => n !== null);
    diskNote = null;
    if (notes.length === 0) return {};
    return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: notes.join("\n") } };
  };

  try {
    const q = query({
      prompt: spec.prompt,
      options: {
        cwd: spec.cwd,
        model: spec.model,
        systemPrompt: { type: "preset", preset: "claude_code", append: spec.systemPrompt },
        permissionMode: spec.permissionMode ?? "auto",
        // The project's settings and CLAUDE.md, never the operator's user-level ones.
        settingSources: ["project"],
        ...(spec.settingsPath && { settings: spec.settingsPath }),
        ...(spec.plugins && { plugins: spec.plugins.map((path) => ({ type: "local" as const, path })) }),
        strictMcpConfig: true,
        mcpServers: {},
        ...(spec.budgetUsd !== undefined && { maxBudgetUsd: spec.budgetUsd }),
        ...(spec.executable && { pathToClaudeCodeExecutable: spec.executable }),
        env: spec.env,
        abortController: abort,
        hooks: { PreToolUse: [{ hooks: [guard], onFailure: "block" }], PostToolUse: [{ hooks: [clock] }] },
        // Nobody answers a prompt in an unattended session: crew does.
        canUseTool: async (toolName, input) => {
          const answer = answerPrompt(spec.policy, toolName, input);
          out.prompts[answer.behavior === "allow" ? "allowed" : "denied"]++;
          return answer;
        },
        spawnClaudeCodeProcess: (o) => {
          const w = wrapCommand({ ...spec.wrap, worktree: spec.cwd, ...(scopeUnit && { scopeUnit }) }, o.command, o.args);
          const child = spawn(w.command, w.args, { cwd: o.cwd, env: o.env, stdio: ["pipe", "pipe", "pipe"], signal: o.signal });
          child.stderr.pipe(spec.stderr, { end: false });
          return child;
        },
      },
    });
    for await (const msg of q as AsyncIterable<SDKMessage>) {
      spec.transcript.write(JSON.stringify(msg) + "\n");
      if (msg.type === "system" && msg.subtype === "init") {
        out.mcpServers = (msg.mcp_servers ?? []).map((s) => s.name);
      } else if (msg.type === "result") {
        out.costUsd = msg.total_cost_usd;
        if (msg.subtype === "success") {
          out.finalText = msg.result;
          out.exit = msg.is_error ? 1 : 0;
          if (msg.is_error) out.error = msg.result;
        } else {
          out.error = msg.subtype;
        }
      }
    }
  } catch (e) {
    out.error = abort.signal.aborted ? `timed out after ${spec.timeoutMs / 60_000} min` : (e as Error).message;
    out.exit = 1;
  } finally {
    clearTimeout(timer);
    if (diskTimer) clearInterval(diskTimer);
    process.off("SIGTERM", onStop);
    process.off("SIGINT", onStop);
    // The session is over: stop its scope, so nothing it started outlives it
    // (wayfinder: a dev server and a headless browser ran on for 37 hours).
    if (scopeUnit) spawnSync("systemctl", ["--user", "stop", `${scopeUnit}.scope`], { stdio: "ignore" });
  }
  if (stopped) process.exit(stopped === "SIGINT" ? 130 : 143);
  return out;
}
