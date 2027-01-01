import { describe, expect, it } from "vitest";
import {
  cronInterval,
  describeCron,
  modelName,
  nextRun,
  reasonPhrases,
  relTime,
  stateWords,
  taskPhrase,
} from "../../src/dashboard/humanize.js";

// Local-time dates: cron schedules run in the host's zone.
const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi);

describe("describeCron", () => {
  it("says the common shapes in words", () => {
    expect(describeCron("20 * * * *")).toBe("every hour at :20");
    expect(describeCron("0 * * * *")).toBe("every hour on the hour");
    expect(describeCron("*/3 * * * *")).toBe("every 3 minutes");
    expect(describeCron("30 23 * * *")).toBe("daily at 23:30");
    expect(describeCron("5 9 * * 1-5")).toBe("weekdays at 09:05");
    expect(describeCron("10 1-23/2 * * *")).toBe("every 2 hours at :10 (01:10 to 23:10)");
    expect(describeCron("0 */6 * * *")).toBe("every 6 hours at :00 (00:00 to 18:00)");
  });

  it("falls back to the expression for anything else", () => {
    expect(describeCron("0 0 1 * *")).toBe("cron 0 0 1 * *");
  });
});

describe("nextRun", () => {
  it("finds the next matching minute after now", () => {
    expect(nextRun("20 * * * *", at(2026, 11, 28, 19, 8))).toEqual(at(2026, 11, 28, 19, 20));
    expect(nextRun("20 * * * *", at(2026, 11, 28, 19, 20))).toEqual(at(2026, 11, 28, 20, 20));
    expect(nextRun("30 23 * * *", at(2026, 11, 28, 23, 45))).toEqual(at(2026, 11, 29, 23, 30));
    expect(nextRun("*/3 * * * *", at(2026, 11, 28, 19, 8))).toEqual(at(2026, 11, 28, 19, 9));
    expect(nextRun("0 9 * * 1", at(2026, 11, 28, 10, 0))).toEqual(at(2026, 11, 30, 9, 0)); // Saturday → Monday
  });

  it("is null for an expression it cannot read", () => {
    expect(nextRun("@hourly", at(2026, 11, 28, 19, 8))).toBeNull();
    expect(nextRun("61 * * * *", at(2026, 11, 28, 19, 8))).toBeNull();
  });
});

describe("cronInterval", () => {
  it("is the usual gap between runs, in minutes", () => {
    expect(cronInterval("20 * * * *")).toBe(60);
    expect(cronInterval("*/3 * * * *")).toBe(3);
    expect(cronInterval("30 23 * * *")).toBe(1440);
    expect(cronInterval("nonsense")).toBeNull();
  });
});

describe("relTime", () => {
  const now = new Date("2026-11-28T20:00:00Z");
  it("speaks in the past and the future", () => {
    expect(relTime("2026-11-28T19:59:40Z", now)).toBe("just now");
    expect(relTime("2026-11-28T19:20:00Z", now)).toBe("40 min ago");
    expect(relTime("2026-11-28T17:00:00Z", now)).toBe("3 h ago");
    expect(relTime("2026-11-27T12:00:00Z", now)).toBe("yesterday");
    expect(relTime("2026-11-24T20:00:00Z", now)).toBe("4 days ago");
    expect(relTime(new Date("2026-11-28T20:12:00Z"), now)).toBe("in 12 min");
    expect(relTime(new Date("2026-11-28T23:00:00Z"), now)).toBe("in 3 h");
  });
});

describe("modelName", () => {
  it("names models the way people say them", () => {
    expect(modelName("sonnet")).toBe("Sonnet");
    expect(modelName("opus")).toBe("Opus");
    expect(modelName("claude-opus-5-5")).toBe("Opus 5.5");
    expect(modelName("claude-sonnet-5")).toBe("Sonnet 5");
    expect(modelName("some-other-model")).toBe("some-other-model");
  });
});

describe("stateWords", () => {
  it("describes loop states from the manager's side", () => {
    expect(stateWords("needs-human")).toBe("Waiting for you");
    expect(stateWords("approved")).toBe("Approved, ready to merge");
    expect(stateWords("changes")).toBe("Changes requested");
    expect(stateWords("needs-review")).toBe("Waiting for review");
    expect(stateWords("untracked")).toBe("Not in the review loop yet");
  });
});

describe("taskPhrase", () => {
  it("says what a task asks for", () => {
    expect(taskPhrase("Mode: work")).toBe("picking its next task");
    expect(taskPhrase("Mode: respond 133")).toBe("answering review on #133");
    expect(taskPhrase("Mode: notes 134 final=no. Fix small notes")).toBe("fixing review notes on #134");
    expect(taskPhrase("Mode: review 156 round=1/3 restarts=0/1")).toBe("reviewing #156 (round 1 of 3)");
    expect(taskPhrase("Mode: peer-review 156")).toBe("giving a peer review on #156");
    expect(taskPhrase("Mode: sweep")).toBe("sweeping for anything the loop missed");
    expect(taskPhrase("something else")).toBe("something else");
  });
});

describe("reasonPhrases", () => {
  it("turns orchestrator reasons into short phrases", () => {
    expect(
      reasonPhrases(
        "it changes files outside the security-engineer lane (a.rs,b.rs,c.rs); it touches keys, credentials or the wire (k.rs)",
      ),
    ).toEqual(["it changes 3 files outside its lane", "it touches keys, credentials or the wire format"]);
    expect(reasonPhrases("the principal-engineer judged it outside the ml-engineer lane; it touches keys (k.rs)")).toEqual([
      "the reviewer judged it outside its lane",
      "it touches keys (k.rs)",
    ]);
    expect(reasonPhrases("it has had 3 review rounds")).toEqual(["it hit the cap of 3 review rounds"]);
    expect(reasonPhrases("the principal handed it to Ben after 3 rounds. Its latest review says what needs deciding")).toEqual([
      "the reviewer handed it to you to decide",
    ]);
    expect(reasonPhrases("the author is blocked (needs a board)")).toEqual(["the author is blocked: needs a board"]);
    expect(reasonPhrases("the principal's run posted no verdict marker")).toEqual(["the review run left no verdict"]);
    expect(reasonPhrases("the principal-engineer handed it to a human on round 1. Its latest review says what needs deciding")).toEqual([
      "the reviewer handed it to you to decide",
    ]);
    expect(reasonPhrases("something new")).toEqual(["something new"]);
  });
});
