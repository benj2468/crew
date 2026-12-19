import { describe, expect, it } from "vitest";
import { visit, VISIT_COOKIE } from "../../src/dashboard/visit.js";

const t = (iso: string) => new Date(iso);
const cookieOf = (setCookie: string) => setCookie.split(";")[0]!;

describe("visit", () => {
  it("has no 'since' on a first visit", () => {
    const v = visit(undefined, t("2026-11-28T20:00:00Z"));
    expect(v.since).toBeNull();
    expect(v.setCookie).toMatch(new RegExp(`^${VISIT_COOKIE}=`));
    expect(v.setCookie).toMatch(/HttpOnly/);
    expect(v.setCookie).toMatch(/SameSite=Strict/);
    expect(v.setCookie).toMatch(/Path=\//);
  });

  it("keeps 'since' steady while the page auto-refreshes, and moves it on a new visit", () => {
    const first = visit(undefined, t("2026-11-28T08:00:00Z"));
    const refresh = visit(cookieOf(first.setCookie), t("2026-11-28T08:01:00Z"));
    expect(refresh.since).toBeNull();
    const later = visit(cookieOf(refresh.setCookie), t("2026-11-28T08:20:00Z"));
    expect(later.since).toBeNull();
    // Back after a long gap: changes since the end of the previous visit.
    const back = visit(cookieOf(later.setCookie), t("2026-11-28T20:00:00Z"));
    expect(back.since).toEqual(t("2026-11-28T08:20:00Z"));
    const backRefresh = visit(cookieOf(back.setCookie), t("2026-11-28T20:01:00Z"));
    expect(backRefresh.since).toEqual(t("2026-11-28T08:20:00Z"));
  });

  it("reads only its own cookie and ignores a malformed one", () => {
    const now = t("2026-11-28T20:00:00Z");
    expect(visit(`other=1; ${VISIT_COOKIE}=garbage`, now).since).toBeNull();
    expect(visit(`${VISIT_COOKIE}=1.2.3`, now).since).toBeNull();
    expect(visit(`${VISIT_COOKIE}=99999999999999999.1`, now).since).toBeNull();
  });
});

describe("visit's cookie path", () => {
  it("is / by default, and a project's prefix when given one", () => {
    expect(visit(undefined, t("2026-11-28T20:00:00Z")).setCookie).toContain("; Path=/;");
    expect(visit(undefined, t("2026-11-28T20:00:00Z"), "/p/app/").setCookie).toContain("; Path=/p/app/;");
  });
});
