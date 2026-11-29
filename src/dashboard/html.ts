/**
 * HTML building with escaping by default.
 *
 * Everything the dashboard renders that did not come from this file's own
 * templates is untrusted: prompts and transcripts are written by agents, PR
 * titles and review bodies by anyone on GitHub. So the only way to put text
 * into a page is through {@link html}, which escapes every interpolation
 * unless it is a {@link SafeHtml} that `html` itself produced.
 */

/** A fragment of HTML that is safe to emit as is. Only {@link html} and {@link raw} make one. */
export class SafeHtml {
  /** The markup. */
  readonly value: string;
  /** Private by convention: build fragments with {@link html}, not this constructor. */
  constructor(value: string) {
    this.value = value;
  }
  /** The markup, so a `SafeHtml` can be written to a response directly. */
  toString(): string {
    return this.value;
  }
}

/** Escape text for an HTML text node or a double- or single-quoted attribute value. */
export function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function render(v: HtmlValue): string {
  if (v === null || v === undefined || v === false) return "";
  if (v instanceof SafeHtml) return v.value;
  if (Array.isArray(v)) return v.map(render).join("");
  return escapeHtml(String(v));
}

/**
 * A value `html` accepts: text and numbers are escaped, `SafeHtml` passes
 * through, arrays are concatenated element by element, and `null`,
 * `undefined` and `false` render as nothing (so `${cond && html`…`}` works).
 */
export type HtmlValue = string | number | SafeHtml | null | undefined | false | readonly HtmlValue[];

/** Tagged template: the literal parts are trusted markup, every interpolation is escaped. */
export function html(strings: TemplateStringsArray, ...values: HtmlValue[]): SafeHtml {
  let out = strings[0]!;
  values.forEach((v, i) => {
    out += render(v) + strings[i + 1]!;
  });
  return new SafeHtml(out);
}

/**
 * Mark a constant string as markup. Only for literals in this codebase (a
 * stylesheet, a fixed snippet), never for anything read from disk or GitHub.
 */
export function raw(markup: string): SafeHtml {
  return new SafeHtml(markup);
}
