import { describe, expect, it } from "vitest";
import { escapeHtml, html, raw, SafeHtml } from "../../src/dashboard/html.js";

describe("escapeHtml", () => {
  it("escapes the five significant characters", () => {
    expect(escapeHtml(`<a href="x" onclick='y'>&</a>`)).toBe("&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
  });

  it("leaves plain text alone", () => {
    expect(escapeHtml("RESULT: opened #12")).toBe("RESULT: opened #12");
  });
});

describe("html", () => {
  it("escapes interpolated text but not the template", () => {
    const evil = "<script>alert(1)</script>";
    expect(html`<p>${evil}</p>`.value).toBe("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
  });

  it("escapes inside attributes", () => {
    const v = `" onmouseover="x`;
    expect(html`<input value="${v}">`.value).toBe(`<input value="&quot; onmouseover=&quot;x">`);
  });

  it("passes nested fragments through unescaped", () => {
    const inner = html`<b>${"<i>"}</b>`;
    expect(html`<p>${inner}</p>`.value).toBe("<p><b>&lt;i&gt;</b></p>");
  });

  it("concatenates arrays and renders numbers", () => {
    expect(html`<ul>${[1, 2].map((n) => html`<li>${n}</li>`)}</ul>`.value).toBe("<ul><li>1</li><li>2</li></ul>");
  });

  it("renders null, undefined and false as nothing", () => {
    expect(html`a${null}b${undefined}c${false}d`.value).toBe("abcd");
  });

  it("does not treat an object that merely looks safe as safe", () => {
    const fake = { value: "<b>" } as unknown as SafeHtml;
    expect(html`${fake}`.value).not.toContain("<b>");
  });

  it("returns a SafeHtml, and raw makes one from a literal", () => {
    expect(html`x`).toBeInstanceOf(SafeHtml);
    expect(html`${raw("<hr>")}`.value).toBe("<hr>");
  });
});
