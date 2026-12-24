import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import { ATTACH_KINDS, proposeAttachment, type AttachKind } from "./mcp-attachments";
import type { DocRead } from "./mcp-get-document";
import { WRITE_CATALOG } from "./mcp-route-catalog";
import { confirmRouteAction, proposeRouteChange, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import type { ModuleSwitches, PendingAction } from "./mcp-store";
import { proposeUpload } from "./mcp-uploads";

const user = { id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: ["*"], permissions_set: new Set(["*"]), page_access: {}, company: "HOUZS" } as unknown as AuthUser;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP8z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const pages = (map: Record<string, unknown>) => async (path: string): Promise<DocRead> => (path in map ? { ok: true, status: 200, value: map[path] } : { ok: false, status: 404, message: "no", note: "" });

function erp(map: Record<string, unknown>) {
  const rows: PendingAction[] = [];
  const writes: Array<{ method: string; path: string; body: unknown }> = [];
  const deps: RouteWriteDeps = {
    user,
    read: pages(map),
    switches: async () => ({ master: true, modules: Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }])) as ModuleSwitches }),
    createPending: async (payload, summary) => {
      rows.push({ id: `mcpx_${rows.length + 1}`, kind: "route", payload, summary });
      return `mcpx_${rows.length}`;
    },
    finish: async () => undefined,
    write: async (_id, method, path, body) => {
      writes.push({ method, path, body });
      return { status: 200, body: { ok: true } };
    },
    audit: async () => undefined,
    now: () => Date.parse("2026-12-25T00:00:00Z"),
    approvalsUrl: () => "https://zztest.invalid/ai-connector?approvals=1",
  };
  const propose = (method: string, path: string, body: Record<string, unknown> = {}) => proposeRouteChange(deps, { method, path, body, company: "HOUZS", beforePath: null, title: null });
  return { rows, writes, deps, propose };
}
const card = (e: ReturnType<typeof erp>): string => String(e.rows[0]?.payload.summary);

describe("removals staff make by hand, opened (owner 2026-12-25)", () => {
  it.each([
    ["/api/projects/checklist/attachments/7", "/api/record-reads/project-checklist-attachments/7", { id: 7, file_name: "zztest-plan.pdf" }, "file_name: zztest-plan.pdf", "history says who removed it"],
    ["/api/scm/sofa-combos/c1", "/api/record-reads/sofa-combo-pricing/c1", { id: "c1", base_model: "ZZTEST-9050" }, "base_model: ZZTEST-9050", "It is deleted"],
    ["/api/fleet-maintenance/work-orders/w1/parts/p1", "/api/record-reads/lorry-work-order-parts/w1/p1", { id: "p1", description: "ZZTEST brake pad" }, "ZZTEST brake pad", "It is deleted"],
    ["/api/fleet-maintenance/compliance-attachments/a1", "/api/record-reads/lorry-compliance-attachments/a1", { id: "a1", file_name: "zztest-roadtax.pdf" }, "zztest-roadtax.pdf", "It is deleted"],
    ["/api/scm/accounting/daily-bank/skips/pv1", "/api/scm/payment-vouchers/pv1", { id: "pv1", pv_number: "ZZTEST-PV-1" }, "ZZTEST-PV-1", "The voucher and the books do not change"],
    ["/api/project-forecast/5/rental", "/api/record-reads/project-forecast/5/rental", { project_id: 5, line_key: "rental", amount_sen: 120000 }, "line_key: rental", "It is deleted"],
    ["/api/scm/fabric-tier-addon/compartment-special/1S", "/api/record-reads/compartment-fabric-tier-overrides/1S", { compartment_id: "1S", tier2_delta: 50 }, "tier2_delta: 50", "It is deleted"],
    ["/api/attendance/leave/3", "/api/attendance/leave", { mine: [{ id: 3, startDate: "2026-12-30" }] }, "startDate: 2026-12-30", "It is deleted"],
    ["/api/table-layouts/dg:zztest", "/api/record-reads/table-layouts/dg%3Azztest", { table_key: "dg:zztest" }, "dg:zztest", "default layout"],
    ["/api/table-layouts/dg:zztest/layouts/4", "/api/table-layouts/dg%3Azztest/layouts", { layouts: [{ id: 4, name: "ZZTEST mine" }] }, "ZZTEST mine", "It is deleted"],
  ])("%s shows the row, waits for Approve, then runs once", async (path, page, value, shown, after) => {
    const e = erp({ [page]: value });
    const out = await e.propose("DELETE", path);
    expect(out.isError, out.text).toBe(false);
    expect(card(e)).toContain(shown);
    expect(card(e)).toContain(after);
    expect(card(e)).toContain("risk: high (it takes something away)");
    expect(e.rows[0]?.payload.tier).toBe("high");
    expect((await confirmRouteAction(e.deps, e.rows[0], "zztest", false)).isError).toBe(true);
    expect(e.writes).toEqual([]);
    expect((await confirmRouteAction(e.deps, e.rows[0], "zztest", true)).isError).toBe(false);
    expect(e.writes).toHaveLength(1);
    const gone = erp({});
    expect((await gone.propose("DELETE", path)).isError).toBe(true);
    expect(gone.rows).toEqual([]);
  });

  it("a leave request that is not one of your own is refused", async () => {
    const e = erp({ "/api/attendance/leave": { mine: [{ id: 3, startDate: "2026-12-30" }], pending: [{ id: 8, startDate: "2026-12-31" }] } });
    expect((await e.propose("DELETE", "/api/attendance/leave/8")).isError).toBe(true);
  });

  it("removing a sales-order line photo stays shut", async () => {
    const e = erp({});
    const out = await e.propose("DELETE", "/api/scm/mfg-sales-orders/ZZTEST-SO-1/items/i1/photos/k1");
    expect(out.note).toMatch(/never tier|delete/);
  });
});

describe("other hand actions, opened (owner 2026-12-25)", () => {
  it("a reminder says what scope all wipes", async () => {
    const e = erp({ "/api/record-reads/announcements/ann1": { id: "ann1", title: "ZZTEST notice" } });
    const out = await e.propose("POST", "/api/announcements/ann1/remind", { scope: "all" });
    expect(out.isError, out.text).toBe(false);
    expect(card(e)).toContain("wipes every acknowledgement");
  });

  const room = { id: 1, name: "ZZTEST room", location: "HQ", address: "", floor: "2", seats: 12, equipment: ["TV"], open_days: [1, 2], open_from: 7, open_to: 23, color: "#0b8043", buffer_min: 15, max_hours: 4, advance_days: 90, active: true, closures: [] };
  const { id: _id, ...whole } = room;
  it("a meeting room is sent whole, shown as it is now, and refused when it moved", async () => {
    const pagesNow: Record<string, unknown> = { "/api/meetings/bootstrap": { rooms: [room] } };
    const e = erp(pagesNow);
    expect((await e.propose("PATCH", "/api/meetings/rooms/1", { seats: 14 })).text).toMatch(/needs every field/);
    const out = await e.propose("PATCH", "/api/meetings/rooms/1", { ...whole, seats: 14 });
    expect(out.isError, out.text).toBe(false);
    expect(card(e)).toContain("- seats: 12 -> 14");
    expect((e.rows[0]?.payload.fingerprint as Record<string, string>).seats).toBe("12");
    pagesNow["/api/meetings/bootstrap"] = { rooms: [{ ...room, seats: 20 }] };
    expect((await confirmRouteAction(e.deps, e.rows[0], "zztest", true)).isError).toBe(true);
    expect(e.writes).toEqual([]);
  });

  it("applying for leave and an IT request carry plain fields only, never a file", async () => {
    const e = erp({ "/api/it-support/tickets/HC-0001": { code: "HC-0001", title: "ZZTEST" } });
    expect((await e.propose("POST", "/api/attendance/leave", { leaveType: "ANNUAL", startDate: "2026-12-30", endDate: "2026-12-30", reason: "ZZTEST" })).isError).toBe(false);
    expect((await e.propose("POST", "/api/it-support/tickets", { title: "ZZTEST", type: "bug", priority: "low" })).isError).toBe(false);
    expect((await e.propose("POST", "/api/it-support/tickets/HC-0001/replies", { body: "ZZTEST reply" })).isError).toBe(false);
    expect((await e.propose("POST", "/api/it-support/tickets", { title: "ZZTEST", files: ["x"] })).isError).toBe(true);
    expect(e.rows.every((r) => r.payload.tier === "high")).toBe(true);
  });
});

describe("a file on a place named by its id (owner 2026-12-25)", () => {
  const attach = async (map: Record<string, unknown>, target: string, number: string) => {
    const e = erp(map);
    const out = await proposeAttachment({ read: (path) => e.deps.read(path, "HOUZS"), company: "HOUZS", proposeUpload: (req) => proposeUpload(e.deps, req) }, { target, number, file_name: "zztest.png", mime: "image/png", base64: PNG });
    return { e, out };
  };
  it.each([
    ["project_task", "12", { "/api/record-reads/project-checklist/12": { id: 12, title: "ZZTEST floor plan", project_id: 5 } }, 'the task "ZZTEST floor plan" on project #5', "/api/projects/checklist/12/attachments"],
    ["lorry_document", "L1::D2", { "/api/fleet-maintenance/vehicles/L1": { vehicle: { plate: "ZZT 1" }, compliance: { ROAD_TAX: { history: [{ id: "D2" }] } } } }, "the road tax record of lorry ZZT 1", "/api/fleet-maintenance/vehicles/L1/compliance/D2/attachments"],
    ["lorry_work_order", "W1", { "/api/record-reads/lorry-work-orders/W1": { id: "W1", wo_no: "ZZTEST-WO-1" } }, "work order ZZTEST-WO-1", "/api/fleet-work-order-files/W1"],
    ["lorry_breakdown", "B1", { "/api/record-reads/lorry-breakdown-cases/B1": { id: "B1", case_no: "ZZTEST-BD-1" } }, "breakdown ZZTEST-BD-1", "/api/fleet-breakdown-files/B1"],
    ["product_model_photo", "M1", { "/api/scm/product-models/M1": { model: { id: "M1", name: "ZZTEST sofa" }, skus: [] } }, "REPLACES the model's main photo", "/api/scm/product-models/M1/photo"],
    ["po_line_photo", "P1::I1", { "/api/scm/mfg-purchase-orders/P1": { purchaseOrder: { po_number: "ZZTEST-PO-1" }, items: [{ id: "I1", item_code: "ZZTEST-SOFA" }] } }, "line ZZTEST-SOFA of purchase order ZZTEST-PO-1", "/api/scm/mfg-purchase-orders/P1/items/I1/photos"],
  ])("%s: the card names the record, high-risk, and a wrong id is refused", async (target, id, map, named, path) => {
    const { e, out } = await attach(map, target, id);
    expect(out.isError, out.text).toBe(false);
    expect(card(e)).toContain(named);
    expect(e.rows[0]?.payload).toMatchObject({ tier: "high", path });
    expect((await attach({}, target, id)).out.isError).toBe(true);
    expect((await attach(map, target, id.includes("::") ? id.replace(/::.*/, "::other") : `${id}::x`)).out.isError).toBe(true);
    expect((await attach(map, target, "../users")).out.isError).toBe(true);
  });

  it("the official invoice is found by the payment request's number", async () => {
    const { e, out } = await attach({ "/api/scm/payment-requests": { requests: [{ id: "r1", request_no: "ZZTEST-PRQ-1" }] }, "/api/scm/payment-requests/r1": { id: "r1" } }, "payment_request_official", "ZZTEST-PRQ-1");
    expect(out.isError, out.text).toBe(false);
    expect(e.rows[0]?.payload.path).toBe("/api/scm/payment-requests/r1/official-doc");
  });

  it("every place still answers to an upload route propose_change cannot reach", () => {
    for (const k of Object.values(ATTACH_KINDS) as AttachKind[]) expect(WRITE_CATALOG.find((r) => `${r.method} ${r.path}` === k.target.route)?.tier, k.target.key).toBe("never");
  });
});
