import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import { approvalPairs } from "./mcp-approvals";
import type { DocRead } from "./mcp-get-document";
import { confirmRouteAction, proposeRouteChange, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import type { PendingAction } from "./mcp-store";

const user = { id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: ["*"], permissions_set: new Set(["*"]), page_access: {}, scm_l2_configured: false } as unknown as AuthUser;
const id = (n: number): string => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const DO = "/api/scm/delivery-orders-mfg/zz1";
const docs = (): Record<string, unknown> => ({
  "/api/scm/drivers?active=false": { drivers: [{ id: id(1), name: "ZZ Ali", driver_code: "D01", active: true }, { id: id(2), name: "ZZ Bala", driver_code: "D02", active: false }] },
  "/api/scm/helpers?active=false": { helpers: [{ id: id(3), name: "ZZ Chong", helper_code: "H01" }, { id: id(4), name: "ZZ Dan", helper_code: "H02" }] },
  "/api/scm/lorries?active=false": { lorries: [{ id: id(5), plate: "ZZT 5555" }, { id: id(6), plate: "ZZT 6666" }] },
  "/api/scm/staff": { staff: [{ id: id(7), name: "ZZ Eve", staffCode: "S07" }] },
  [DO]: { deliveryOrder: { id: "zz1", driver_id: id(2), updated_at: "t1", crew: { driver_1_id: id(2), helper_1_id: id(3), helper_2_id: null, lorry_id: id(5) } }, items: [] },
});

function harness(d: Record<string, unknown>) {
  const rows: PendingAction[] = [];
  const asked: string[] = [];
  const written: unknown[] = [];
  const deps: RouteWriteDeps = {
    user,
    read: async (path): Promise<DocRead> => {
      asked.push(path);
      return path in d ? { ok: true, status: 200, value: structuredClone(d[path]) } : { ok: false, status: 403, message: "zz", note: "zz" };
    },
    switches: async () => ({ master: true, modules: Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }])) }),
    twin: async () => ({ state: "none" }),
    createPending: async (payload, summary) => {
      rows.push({ id: `zz${rows.length}`, kind: "route", payload, summary });
      return `zz${rows.length - 1}`;
    },
    finish: async () => undefined,
    write: async (_id, _m, _p, body) => {
      written.push(body);
      return { status: 200, body: { ok: true } };
    },
    audit: async () => undefined,
    now: () => 0,
    approvalsUrl: () => "https://zztest.invalid",
  };
  const crew = (body: Record<string, unknown>) => proposeRouteChange(deps, { method: "PUT", path: `${DO}/crew`, body, company: "HOUZS", beforePath: DO, title: null });
  return { deps, rows, asked, written, crew };
}

describe("a crew card names the people and the lorry", () => {
  it("chat card and approval page both show who is on it now and who would be, and the stored change keeps the ids", async () => {
    const h = harness(docs());
    const body = { driver1Id: id(1), helper1Id: id(4), helper2Id: id(3), lorryId: id(6) };
    const out = await h.crew(body);
    expect(out.isError, out.text).toBe(false);
    const card = (JSON.parse(out.text) as { summary: string }).summary;
    expect(card).toContain("driver1Id: ZZ Bala (D02), no longer active -> ZZ Ali (D01)");
    expect(card).toContain("helper1Id: ZZ Chong (H01) -> ZZ Dan (H02)");
    expect(card).toContain("lorryId: ZZT 5555 -> ZZT 6666");
    expect(card).not.toMatch(/0000-4000/);
    expect(approvalPairs(h.rows[0].payload)).toEqual(expect.arrayContaining([
      { field: "helper1Id", before: "ZZ Chong (H01)", after: "ZZ Dan (H02)" },
      { field: "lorryId", before: "ZZT 5555", after: "ZZT 6666" },
    ]));
    expect(h.rows[0].payload.body).toEqual(body);
    expect(h.asked.filter((p) => p.includes("/helpers"))).toHaveLength(1);
  });

  it("taking a helper off still says who is taken off", async () => {
    const out = await harness(docs()).crew({ helper1Id: null });
    expect(out.text).toContain("helper1Id: ZZ Chong (H01) -> ");
  });

  it("an id that is not on the ERP's list gets no card", async () => {
    const h = harness(docs());
    const out = await h.crew({ driver1Id: id(9) });
    expect(out).toMatchObject({ isError: true, status: 404 });
    expect(out.text).toMatch(/driver1Id is not a driver in the ERP's list for this company/);
    expect(h.rows).toEqual([]);
  });

  it("a list the person may not open is said on the card instead of passing an unread id off as checked", async () => {
    const d = docs();
    delete d["/api/scm/lorries?active=false"];
    const out = await harness(d).crew({ lorryId: id(6) });
    expect(out.isError).toBe(false);
    expect(out.text).toMatch(/lorryId: the lorry list could not be read as you, so only the id is shown/);
  });

  it("a helper changed by a colleague after the card was made stops the confirm", async () => {
    const d = docs();
    const h = harness(d);
    await h.crew({ helper1Id: id(4) });
    (d[DO] as { deliveryOrder: { crew: Record<string, unknown> } }).deliveryOrder.crew.helper_1_id = id(1);
    const out = await confirmRouteAction(h.deps, h.rows[0], "zz", true);
    expect(out.text).toMatch(/the record changed since this was proposed \(helper1Id\)/);
    expect(h.written).toEqual([]);
  });

  it("a new draft order names the salesperson who gets the commission", async () => {
    const h = harness(docs());
    const out = await proposeRouteChange(h.deps, { method: "POST", path: "/api/scm/mfg-sales-orders", body: { asDraft: true, customerName: "ZZTEST", phone: "0120000000", salespersonId: id(7), items: [{ itemCode: "ZZ", itemGroup: "others", qty: 1 }] }, company: "HOUZS", beforePath: null, title: null });
    expect(out.isError, out.text).toBe(false);
    expect(out.text).toContain("Salesperson (gets the commission): ZZ Eve (S07)");
    expect(approvalPairs(h.rows[0].payload)).toContainEqual({ field: "salespersonId", before: "(new record)", after: "ZZ Eve (S07)" });
  });
});
