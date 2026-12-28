import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyPath } from "../src/services/mcp-access";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [path.join(dir, e.name)] : []));
const rel = (f) => path.relative(src, f).split(path.sep).join("/");

/** Every file that reads the caller's bearer or copies the caller's headers, and what it does with them (reviewed 2026-12-17). */
const REVIEWED = {
  "middleware/auth.ts": "verifies here",
  "middleware/caseTrack.ts": "verifies here",
  "middleware/supplierTrack.ts": "verifies here",
  "services/storeReviewGate.ts": "looks the session up in the database, sends nothing",
  "routes/auth.ts": "verifies here",
  "routes/threeplPortal.ts": "verifies here",
  "routes/mcp.ts": "verifies here",
  "scm/routes/tms-internal.ts": "verifies here",
  "routes/badgeCounts.ts": "same origin",
  "scm/routes/fleet-day-summary.ts": "same origin",
  "scm/routes/hr-pos2990.ts": "outside host, connector token dropped",
  "routes/pos.ts": "outside host, connector token dropped",
};

describe("a connector token never reaches a host outside the ERP (audit 2026-12-17)", () => {
  const files = walk(src);
  const readers = files.filter((f) => /req\.header\(\s*["']authorization["']\s*\)|forwardedHeaders\(|req\.raw\.headers/i.test(fs.readFileSync(f, "utf8"))).map(rel).sort();

  it("every file that reads the caller's bearer or headers is reviewed: a new one fails until it is", () => {
    expect(readers.filter((f) => !(f in REVIEWED))).toEqual([]);
  });

  it("a file that sends the caller's bearer to an outside host drops a connector token first", () => {
    for (const f of Object.entries(REVIEWED).filter(([, v]) => v.startsWith("outside")).map(([k]) => path.join(src, k))) {
      const text = fs.readFileSync(f, "utf8");
      const via = /loadPos2990KpiRules\(/.test(text) ? fs.readFileSync(path.join(src, "scm/lib/pos-2990-kpi-rules.ts"), "utf8") : text;
      expect(via, rel(f)).toMatch(/outsideBearer\(/);
    }
  });

  it("erp_get cannot reach a proxy that forwards the caller's bearer to an outside host", () => {
    for (const p of ["/api/scm/hr/pos-2990/commission/config", "/api/scm/hr/pos-2990/commission/item-kpi/tile"]) expect(classifyPath(p).ok, p).toBe(false);
  });
});
