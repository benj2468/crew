import { describe, expect, it } from "vitest";
import { BOARD_JS } from "../../src/dashboard/boardjs.js";
import { beansPage } from "../../src/dashboard/pages.js";

describe("the board script", () => {
  it("is valid JavaScript", () => {
    expect(() => new Function(BOARD_JS)).not.toThrow();
  });

  it("never writes markup: bean text is written by agents", () => {
    expect(BOARD_JS).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
  });
});

describe("beansPage", () => {
  const out = beansPage({ dir: ".beans", ref: `origin/<b>"main"`, sends: false }).value;
  it("loads the board from this server only, with no inline script", () => {
    expect(out).toContain('<script src="/static/board.js" defer></script>');
    expect(out.match(/<script/g)).toHaveLength(1);
  });
  it("escapes the ref and says proposals are only recorded", () => {
    expect(out).toContain("origin/&lt;b&gt;&quot;main&quot;");
    expect(out).toMatch(/only records/);
  });
});
