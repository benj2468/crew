import { describe, expect, it } from "vitest";
import { isCron, nextRun } from "../src/cron.js";

// Local-time dates: cron schedules run in the host's zone.
const at = (y: number, mo: number, d: number, h: number, mi: number, s = 0) => new Date(y, mo - 1, d, h, mi, s);

describe("nextRun", () => {
  it("is the first matching minute strictly after `from`", () => {
    expect(nextRun("20 * * * *", at(2026, 11, 28, 19, 8))).toEqual(at(2026, 11, 28, 19, 20));
    expect(nextRun("20 * * * *", at(2026, 11, 28, 19, 20))).toEqual(at(2026, 11, 28, 20, 20));
    expect(nextRun("10 */4 * * *", at(2026, 11, 28, 5, 0))).toEqual(at(2026, 11, 28, 8, 10));
  });

  it("ignores seconds: a slot seen at :20:15 is not due again until the next one", () => {
    expect(nextRun("20 * * * *", at(2026, 11, 28, 19, 20, 15))).toEqual(at(2026, 11, 28, 20, 20));
  });
});

describe("isCron", () => {
  it("accepts the five-field forms nextRun reads", () => {
    for (const e of ["0 * * * *", "*/3 * * * *", "30 23 * * *", "10 */4 * * *", "5 9 * * 1-5", "0 0 1,15 * *"]) {
      expect(isCron(e), e).toBe(true);
    }
  });

  it("rejects macros, out-of-range values and the wrong number of fields", () => {
    for (const e of ["@hourly", "61 * * * *", "* * * *", "0 * * * * *", "0 0 31 2 *", ""]) {
      expect(isCron(e), e).toBe(false);
    }
  });
});
