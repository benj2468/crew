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
  throw new Error("not implemented");
}

/**
 * Parse a stream-json transcript leniently: non-JSON lines are counted and
 * skipped, unknown message types ignored. Text fields are truncated to
 * `maxField` characters. Tool inputs are pretty JSON, except a Bash call's
 * input, which is its `command`.
 */
export function parseTranscript(text: string, maxField = 4000): Transcript {
  throw new Error("not implemented");
}
