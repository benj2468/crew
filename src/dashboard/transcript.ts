/**
 * Claude Code stream-json transcripts, turned into items a page can show.
 *
 * Everything in a transcript is untrusted text (tool output includes GitHub
 * content written by anyone), so this module only extracts and truncates;
 * escaping is the renderer's job, through `html`.
 */

/** One displayable piece of a session. */
export type TranscriptItem =
  | { kind: "init"; model?: string; cwd?: string; mcpServers: string[] }
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tool_use"; id: string; name: string; input: string }
  | { kind: "tool_result"; id: string; text: string; isError: boolean }
  | {
      kind: "result";
      subtype: string;
      isError: boolean;
      text: string;
      costUsd?: number;
      turns?: number;
      durationMs?: number;
      /** Tool calls the permission layer refused. */
      denials: number;
    };

/** A parsed transcript. */
export interface Transcript {
  items: TranscriptItem[];
  /** Lines that were not JSON (the devShell hook prints into the stream). */
  skippedLines: number;
}

/** `s`, cut to `max` characters with a note saying how much was cut. */
export function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}\n… (${s.length - max} more characters)`;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** A tool result's content: a string, or an array of text blocks. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((b) => (isObj(b) && typeof b.text === "string" ? b.text : isObj(b) ? `[${String(b.type)}]` : "")).join("\n");
  }
  return "";
}

/**
 * Parse a stream-json transcript leniently: non-JSON lines are counted and
 * skipped, unknown message types ignored. Text fields are truncated to
 * `maxField` characters. Tool inputs are pretty JSON, except a Bash call's
 * input, which is its `command`.
 */
export function parseTranscript(text: string, maxField = 4000): Transcript {
  const items: TranscriptItem[] = [];
  let skippedLines = 0;
  const cut = (s: string) => truncate(s, maxField);
  for (const raw of text.split("\n")) {
    if (raw.trim() === "") continue;
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      skippedLines++;
      continue;
    }
    if (!isObj(msg)) continue;
    const type = msg.type;
    if (type === "system" && msg.subtype === "init") {
      const servers = Array.isArray(msg.mcp_servers) ? msg.mcp_servers.flatMap((s) => (isObj(s) && typeof s.name === "string" ? [s.name] : [])) : [];
      const item: TranscriptItem = { kind: "init", mcpServers: servers };
      const model = str(msg.model);
      const cwd = str(msg.cwd);
      if (model !== undefined) item.model = model;
      if (cwd !== undefined) item.cwd = cwd;
      items.push(item);
    } else if ((type === "assistant" || type === "user") && isObj(msg.message) && Array.isArray(msg.message.content)) {
      for (const block of msg.message.content) {
        if (!isObj(block)) continue;
        if (block.type === "text" && typeof block.text === "string") items.push({ kind: "text", text: cut(block.text) });
        else if (block.type === "thinking" && typeof block.thinking === "string") items.push({ kind: "thinking", text: cut(block.thinking) });
        else if (block.type === "tool_use") {
          const name = str(block.name) ?? "?";
          const input = isObj(block.input) && name === "Bash" && typeof block.input.command === "string" ? block.input.command : JSON.stringify(block.input ?? null, null, 2);
          items.push({ kind: "tool_use", id: str(block.id) ?? "", name, input: cut(input) });
        } else if (block.type === "tool_result") {
          items.push({ kind: "tool_result", id: str(block.tool_use_id) ?? "", text: cut(resultText(block.content)), isError: block.is_error === true });
        }
      }
    } else if (type === "result") {
      const item: TranscriptItem = {
        kind: "result",
        subtype: str(msg.subtype) ?? "",
        isError: msg.is_error === true,
        text: cut(str(msg.result) ?? ""),
        denials: Array.isArray(msg.permission_denials) ? msg.permission_denials.length : 0,
      };
      const cost = num(msg.total_cost_usd);
      const turns = num(msg.num_turns);
      const duration = num(msg.duration_ms);
      if (cost !== undefined) item.costUsd = cost;
      if (turns !== undefined) item.turns = turns;
      if (duration !== undefined) item.durationMs = duration;
      items.push(item);
    }
  }
  return { items, skippedLines };
}
