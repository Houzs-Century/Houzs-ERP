import { beforeEach, describe, expect, test, vi } from "vitest";

type Call = { table: string; ops: Array<[string, unknown[]]> };
const calls: Call[] = [];
const rowsFor: Record<string, unknown[]> = {};
const failTables = new Set<string>();

function builder(table: string) {
  const call: Call = { table, ops: [] };
  calls.push(call);
  const b: Record<string, unknown> = {};
  for (const op of ["select", "or", "eq", "in", "ilike", "order", "limit", "not"]) {
    b[op] = (...args: unknown[]) => {
      call.ops.push([op, args]);
      return b;
    };
  }
  b.then = (resolve: (v: unknown) => void) =>
    resolve(failTables.has(table) ? { data: null, error: { message: "boom" } } : { data: rowsFor[table] ?? [], error: null });
  return b;
}

vi.mock("../src/db/supabase", () => ({
  isSupabaseConfigured: () => true,
  getSupabaseService: () => ({ from: (t: string) => builder(t) }),
}));

const { runGlobalSearch } = await import("../src/routes/search");

const emptyDb = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) };
const fakeEnv = { DB: emptyDb } as never;

const owner = { id: 1, permissions: ["*"], permissions_set: new Set(["*"]), page_access: {}, scm_l2_configured: false };
const receiveClerk = {
  id: 2, permissions: [], permissions_set: new Set<string>(), scm_l2_configured: true,
  page_access: { "scm.consignment.po_receives": "view" },
};

function ctx(user: unknown, companyId = 7) {
  const vars: Record<string, unknown> = { user, companyId, allowedCompanyIds: [companyId] };
  return { get: (k: string) => vars[k] };
}

const DOC_NO_OF: Record<string, string> = {
  purchase_consignment_orders: "pc_number",
  purchase_consignment_receives: "receive_number",
  purchase_consignment_returns: "return_number",
  consignment_sales_orders: "doc_no",
  consignment_delivery_orders: "do_number",
  consignment_delivery_returns: "return_number",
};
const queried = (t: string) => calls.filter((c) => c.table === t);

beforeEach(() => {
  calls.length = 0;
  failTables.clear();
  for (const k of Object.keys(rowsFor)) delete rowsFor[k];
});

describe("global search finds the six consignment documents", () => {
  test("each is searched by its document number, scoped to the active company and capped", async () => {
    await runGlobalSearch(ctx(owner), fakeEnv, "PCR-2612");
    for (const [t, col] of Object.entries(DOC_NO_OF)) {
      const q = queried(t);
      expect(q.length, t).toBe(1);
      expect(q[0]!.ops, t).toContainEqual(["ilike", [col, "%PCR-2612%"]]);
      expect(q[0]!.ops, t).toContainEqual(["eq", ["company_id", 7]]);
      expect(q[0]!.ops, t).toContainEqual(["limit", [6]]);
    }
  });

  test("a hit opens the right detail page and names the other party", async () => {
    rowsFor.purchase_consignment_orders = [{ id: "pco1", pc_number: "2990-PCO-2612-001", po_date: "2026-12-01", status: "SUBMITTED", supplier: { name: "Ohana" } }];
    rowsFor.purchase_consignment_receives = [{ id: "pcr1", receive_number: "2990-PCR-2612-001", received_at: "2026-12-02", status: "POSTED", supplier: { name: "Ohana" } }];
    rowsFor.purchase_consignment_returns = [{ id: "pct1", return_number: "2990-PCT-2612-001", return_date: "2026-12-03", status: "POSTED", supplier: { name: "Ohana" } }];
    rowsFor.consignment_sales_orders = [{ doc_no: "2990-CSO-2612-001", so_date: "2026-12-04", status: "CONFIRMED", debtor_name: "Tan" }];
    rowsFor.consignment_delivery_orders = [{ id: "cn1", do_number: "2990-CN-2612-001", do_date: "2026-12-05", status: "DISPATCHED", debtor_name: "Tan" }];
    rowsFor.consignment_delivery_returns = [{ id: "cr1", return_number: "2990-CR-2612-001", return_date: "2026-12-06", status: "RECEIVED", debtor_name: "Tan" }];
    const { hits, degraded } = await runGlobalSearch(ctx(owner), fakeEnv, "2612");
    expect(degraded).toEqual([]);
    const by = (type: string) => hits.find((h) => h.type === type);
    expect(by("pc_order")).toMatchObject({ title: "2990-PCO-2612-001", subtitle: "Ohana", link: "/scm/purchase-consignment-orders/pco1" });
    expect(by("pc_receive")).toMatchObject({ title: "2990-PCR-2612-001", status: "POSTED", link: "/scm/purchase-consignment-receives/pcr1" });
    expect(by("pc_return")).toMatchObject({ link: "/scm/purchase-consignment-returns/pct1" });
    expect(by("consignment_order")).toMatchObject({ subtitle: "Tan", link: "/scm/consignment-orders/2990-CSO-2612-001" });
    expect(by("consignment_note")).toMatchObject({ status: "DISPATCHED", link: "/scm/consignment-notes/cn1" });
    expect(by("consignment_return")).toMatchObject({ link: "/scm/consignment-returns/cr1" });
  });

  test("a clerk with PC Receives only is never shown the other five; a headless caller gets none", async () => {
    await runGlobalSearch(ctx(receiveClerk), fakeEnv, "2612");
    expect(queried("purchase_consignment_receives").length).toBe(1);
    for (const t of Object.keys(DOC_NO_OF).filter((x) => x !== "purchase_consignment_receives")) expect(queried(t).length, t).toBe(0);
    calls.length = 0;
    await runGlobalSearch(ctx(undefined), fakeEnv, "2612");
    for (const t of Object.keys(DOC_NO_OF)) expect(queried(t).length, t).toBe(0);
  });

  test("a consignment table that cannot be read is named in degraded", async () => {
    failTables.add("consignment_delivery_orders");
    const { degraded } = await runGlobalSearch(ctx(owner), fakeEnv, "2612");
    expect(degraded).toContain("consignment_note");
  });
});
