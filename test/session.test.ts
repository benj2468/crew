import { describe, expect, it } from "vitest";
import { bashOverrun, wrapUpMs } from "../src/session.js";

const MIN = 60_000;

describe("wrapUpMs", () => {
  it("is a quarter of the timeout, at most 15 min", () => {
    expect(wrapUpMs(20 * MIN)).toBe(5 * MIN);
    expect(wrapUpMs(90 * MIN)).toBe(15 * MIN);
  });
});

describe("bashOverrun", () => {
  // A 90 min turn started at 0: wrap up from 75 min, stopped at 90.
  const soft = 75 * MIN;
  const hard = 90 * MIN;

  it("lets a call run that ends before the wrap-up point", () => {
    expect(bashOverrun(30 * MIN, 40 * MIN, soft, hard)).toBeNull();
    expect(bashOverrun(undefined, 40 * MIN, soft, hard)).toBeNull();
  });

  it("refuses a call that may run into the wrap-up time, saying how long it may ask for", () => {
    expect(bashOverrun(40 * MIN, 40 * MIN, soft, hard)).toMatch(/only 35 min are left before this turn must wrap up\. Pass a timeout of at most 2100000 ms/);
  });

  it("in the wrap-up time, refuses a call that may run into the last minute", () => {
    expect(bashOverrun(undefined, 80 * MIN, soft, hard)).toBeNull();
    expect(bashOverrun(10 * MIN, 80 * MIN, soft, hard)).toMatch(/before crew stops this turn/);
  });

  it("always leaves 30 s for a short call, such as a push", () => {
    expect(bashOverrun(30_000, 89.9 * MIN, soft, hard)).toBeNull();
    expect(bashOverrun(undefined, 89.9 * MIN, soft, hard)).not.toBeNull();
  });
});
