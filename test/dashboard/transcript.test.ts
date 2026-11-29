import { describe, expect, it } from "vitest";
import { parseTranscript, truncate } from "../../src/dashboard/transcript.js";

const line = (o: unknown) => JSON.stringify(o);

const T = [
  "Requirement already satisfied: pip in ./.venv",
  line({ type: "system", subtype: "init", model: "claude-sonnet-5", cwd: "/wt", mcp_servers: [{ name: "gmail" }] }),
  line({ type: "system", subtype: "thinking_tokens", n: 3 }),
  line({
    type: "assistant",
    message: {
      content: [
        { type: "thinking", thinking: "let me look" },
        { type: "text", text: "Reading the roadmap." },
        { type: "tool_use", id: "t1", name: "Bash", input: { command: "cat roadmap.md", description: "x" } },
        { type: "tool_use", id: "t2", name: "Read", input: { file_path: "/a" } },
      ],
    },
  }),
  line({
    type: "user",
    message: {
      content: [
        { type: "tool_result", tool_use_id: "t1", content: "# Roadmap", is_error: false },
        { type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "denied" }], is_error: true },
      ],
    },
  }),
  "{not json",
  line({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "done\n\nRESULT: opened #162",
    total_cost_usd: 0.91,
    num_turns: 30,
    duration_ms: 350000,
    permission_denials: [{}, {}],
  }),
].join("\n");

describe("truncate", () => {
  it("leaves short strings and cuts long ones with a note", () => {
    expect(truncate("abc", 5)).toBe("abc");
    const t = truncate("x".repeat(100), 10);
    expect(t.startsWith("x".repeat(10))).toBe(true);
    expect(t).toMatch(/90 more characters/);
  });
});

describe("parseTranscript", () => {
  const { items, skippedLines } = parseTranscript(T);

  it("skips non-JSON lines and counts them", () => {
    expect(skippedLines).toBe(2);
  });

  it("extracts init, text, thinking, tool calls, results and the final result", () => {
    expect(items).toEqual([
      { kind: "init", model: "claude-sonnet-5", cwd: "/wt", mcpServers: ["gmail"] },
      { kind: "thinking", text: "let me look" },
      { kind: "text", text: "Reading the roadmap." },
      { kind: "tool_use", id: "t1", name: "Bash", input: "cat roadmap.md" },
      { kind: "tool_use", id: "t2", name: "Read", input: JSON.stringify({ file_path: "/a" }, null, 2) },
      { kind: "tool_result", id: "t1", text: "# Roadmap", isError: false },
      { kind: "tool_result", id: "t2", text: "denied", isError: true },
      {
        kind: "result",
        subtype: "success",
        isError: false,
        text: "done\n\nRESULT: opened #162",
        costUsd: 0.91,
        turns: 30,
        durationMs: 350000,
        denials: 2,
      },
    ]);
  });

  it("truncates long fields", () => {
    const big = line({ type: "assistant", message: { content: [{ type: "text", text: "y".repeat(50) }] } });
    const [item] = parseTranscript(big, 10).items;
    expect(item).toMatchObject({ kind: "text" });
    expect((item as { text: string }).text).toMatch(/^y{10}.*40 more characters/s);
  });

  it("survives messages with unexpected shapes", () => {
    const odd = [line({ type: "assistant" }), line({ type: "user", message: { content: "plain" } }), line(null), line(3)].join("\n");
    expect(parseTranscript(odd).items).toEqual([]);
  });
});
