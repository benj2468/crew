import { describe, expect, it } from "vitest";
import { runThenReview } from "../src/commands.js";

/** Drive {@link runThenReview} with fakes; what ran, in order, and the exit status. */
async function drive(cmd: "work" | "review" | "sweep", waiting: boolean, status = 0) {
  const ran: string[] = [];
  const exit = await runThenReview(
    cmd,
    cmd === "work" ? "backend" : undefined,
    async (c, role) => {
      ran.push(role ? `${c} ${role}` : c);
      return status;
    },
    async () => {
      ran.push("look");
      return waiting;
    },
  );
  return { ran, exit };
}

describe("runThenReview", () => {
  it("follows an agent's turn with a review pass when a PR is waiting, looking only once the turn is over", async () => {
    expect(await drive("work", true)).toEqual({ ran: ["work backend", "look", "review"], exit: 0 });
  });

  it("runs no pass, so logs no empty run, when nothing is waiting", async () => {
    expect(await drive("work", false)).toEqual({ ran: ["work backend", "look"], exit: 0 });
    expect(await drive("review", false)).toEqual({ ran: ["look"], exit: 0 });
  });

  it("stops at a turn that failed, and leaves the pass to poke", async () => {
    expect(await drive("work", true, 1)).toEqual({ ran: ["work backend"], exit: 1 });
  });

  it("runs a sweep by itself", async () => {
    expect(await drive("sweep", true)).toEqual({ ran: ["sweep"], exit: 0 });
  });
});
