import { describe, expect, it } from "vitest";
import { lanesView } from "../../src/dashboard/lanesview.js";
import { baseDoc, cfg, p } from "../fixtures.js";

const FILES = [p("server/a.rs"), p("server/auth/k.rs"), p("server/auth/l.rs"), p("Cargo.lock"), p("README.md")];

describe("lanesView", () => {
  it("lists every author's lane, in declaration order, and no reviewer", () => {
    expect(lanesView(cfg(), FILES).lanes).toEqual([
      { role: "backend", lane: "The HTTP server under server/, except its auth module, which is security's." },
      { role: "security", lane: "Authentication and key handling: server/auth/." },
    ]);
  });

  it("lists each gate with the files it covers", () => {
    const doc = baseDoc();
    doc.gates.push({ name: "deps", paths: ["Cargo.lock"] });
    const v = lanesView(cfg(doc), FILES);
    expect(v.total).toBe(5);
    expect(v.gates).toEqual([
      { name: "keys", files: [p("server/auth/k.rs"), p("server/auth/l.rs")] },
      { name: "deps", files: [p("Cargo.lock")] },
    ]);
  });
});
