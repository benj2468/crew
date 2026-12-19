import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { projectsPage } from "../../src/dashboard/home.js";
import { LOGO_SVG } from "../../src/dashboard/logo.js";

describe("the crew mark", () => {
  it("is the brand avatar, byte for byte", () => {
    expect(LOGO_SVG).toBe(readFileSync(new URL("../../docs/brand/avatar.svg", import.meta.url), "utf8"));
  });

  it("is the projects page's favicon and header logo", () => {
    const out = projectsPage([], new Date(), 60).value;
    expect(out).toContain('<link rel="icon" type="image/svg+xml" href="/static/crew.svg">');
    expect(out).toContain('<img class="mark" src="/static/crew.svg"');
  });
});
