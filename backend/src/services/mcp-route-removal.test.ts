import { describe, it, expect } from "vitest";
import type { DocRead } from "./mcp-get-document";
import { matchRoute, type CatalogRoute } from "./mcp-route-catalog";
import { findRefusal, removalCard, removalKeyParam, removalLines, removalPath } from "./mcp-route-removal";

const routeOf = (method: string, path: string): CatalogRoute => {
  const hit = matchRoute(method, path.replace(/:[A-Za-z_][A-Za-z0-9_]*(\{[^}]*\})?/g, "1"));
  if (!hit) throw new Error(`no catalog route for ${method} ${path}`);
  return hit.route;
};

const reader = (docs: Record<string, unknown>) => async (path: string): Promise<DocRead> =>
  Object.prototype.hasOwnProperty.call(docs, path) ? { ok: true, status: 200, value: docs[path] } : { ok: false, status: 404, message: "Not found", note: "not found" };

describe("what an opened removal takes away (owner 2026-12-22)", () => {
  it("names the row by the LAST id in the path, so a line is found on its parent and not the parent itself", () => {
    expect(removalKeyParam("/api/scm/mfg-sales-orders/:docNo/items/:itemId")).toBe("itemId");
    expect(removalKeyParam("/api/hr/holidays/:date")).toBe("date");
    expect(removalKeyParam("/api/scm/accounting/chart/account")).toBeNull();
  });

  it("shows every field a person can read, money in ringgit, and never ids or bookkeeping stamps", () => {
    const lines = removalLines({ id: 7, company_id: "HOUZS", created_at: "2026-01-01", updated_by: 3, description: "DIVAN 6FT", qty: 2, unitPriceSen: 129900, photos: [{ key: "x" }], note: "" });
    expect(lines).toEqual(["- description: DIVAN 6FT", "- qty: 2", "- unitPrice: RM 1,299.00"]);
  });

  it("refuses a find that is anything but the page's own filters", () => {
    expect(findRefusal("period=2026-12&page=2")).toBeNull();
    expect(findRefusal("../../api/users")).toMatch(/plain filters/);
    expect(findRefusal("date=%2e%2e")).toMatch(/plain filters/);
    expect(findRefusal("x".repeat(201))).toMatch(/too long/);
  });

  it("fills the page's own ids, asks for the parent where the path does not carry it, and adds the person's filters", () => {
    const line = removalPath(routeOf("DELETE", "/api/scm/mfg-sales-orders/:docNo/items/:itemId"), { docNo: "SO-1", itemId: "5" }, "", "");
    expect(line).toEqual({ ok: true, path: "/api/scm/mfg-sales-orders/SO-1" });
    const task = removalPath(routeOf("DELETE", "/api/projects/checklist/:itemId"), { itemId: "9" }, "", "");
    expect(task).toEqual({ ok: false, why: expect.stringContaining("parent") });
    expect(removalPath(routeOf("DELETE", "/api/projects/checklist/:itemId"), { itemId: "9" }, "42", "")).toEqual({ ok: true, path: "/api/projects/42" });
    expect(removalPath(routeOf("DELETE", "/api/hr/attendance/:id"), { id: "3" }, "", "date=2026-12-01")).toEqual({ ok: true, path: "/api/hr/attendance?date=2026-12-01" });
  });

  it("reads the row as the person and says plainly that it cannot be brought back", async () => {
    const read = reader({ "/api/scm/mfg-sales-orders/SO-1": { items: [{ id: 5, description: "DIVAN 6FT", qty: 2 }] } });
    const card = await removalCard(read, routeOf("DELETE", "/api/scm/mfg-sales-orders/:docNo/items/:itemId"), { docNo: "SO-1", itemId: "5" }, "HOUZS", "", "");
    expect(card.ok).toBe(true);
    if (!card.ok) return;
    expect(card.lines[0]).toMatch(/^This takes away a line on this sales order:/);
    expect(card.lines).toContain("- description: DIVAN 6FT");
    expect(card.lines.at(-1)).toBe("It is deleted, and the AI cannot bring it back.");
    expect(card.pin).toContain("DIVAN 6FT");
  });

  it("says archived, not deleted, where the ERP only takes it off the lists", async () => {
    const read = reader({ "/api/assr/42": { case: { id: 42, subject: "Loose arm" } } });
    const card = await removalCard(read, routeOf("POST", "/api/assr/:id/archive"), { id: "42" }, null, "", "");
    expect(card.ok && card.lines.at(-1)).toBe("It is archived: it leaves every list, and only the ERP can bring it back.");
  });

  it("refuses rather than guess: row gone, list unreadable, or the record not the person's to open", async () => {
    const route = routeOf("DELETE", "/api/scm/mfg-sales-orders/:docNo/items/:itemId");
    const gone = await removalCard(reader({ "/api/scm/mfg-sales-orders/SO-1": { items: [{ id: 9 }] } }), route, { docNo: "SO-1", itemId: "5" }, null, "", "");
    expect(gone).toEqual({ ok: false, why: expect.stringContaining("is not on") });
    const shapeless = await removalCard(reader({ "/api/scm/mfg-sales-orders/SO-1": { salesOrder: {} } }), route, { docNo: "SO-1", itemId: "5" }, null, "", "");
    expect(shapeless).toEqual({ ok: false, why: expect.stringContaining("could not be read") });
    const hidden = await removalCard(reader({}), route, { docNo: "SO-9", itemId: "5" }, null, "", "");
    expect(hidden).toEqual({ ok: false, why: expect.stringContaining("not in this company") });
  });
});
