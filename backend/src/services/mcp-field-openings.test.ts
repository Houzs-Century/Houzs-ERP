import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import { approvalPairs } from "./mcp-approvals";
import type { DocRead } from "./mcp-get-document";
import { mayRead, RECORD_READS, shownColumns } from "./mcp-record-reads";
import { matchRoute } from "./mcp-route-catalog";
import { confirmRouteAction, needsErpApproval, proposeRouteChange, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import type { PendingAction } from "./mcp-store";

const staff = (perms: string[]): AuthUser => ({ id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: perms, permissions_set: new Set(perms), page_access: {} }) as unknown as AuthUser;

const EVENT = "/api/pos-admin/events/7";
const docs = (): Record<string, unknown> => ({
  "/api/record-reads/mailboxes/zz1": { id: "zz1", address: "zztest@houzs.test", label: "Old label" },
  "/api/record-reads/pos-cashiers/3": { id: 3, code: "C03", name: "ZZ Ali", phone: "0120000000", working_hours_note: null, role: "PARTTIME", active: true },
  "/api/record-reads/departments/2": { id: 2, name: "ZZ Ops", color: "64748b", description: null, headcount_target: 4, sort_order: 1 },
  "/api/record-reads/positions/5": { id: 5, name: "ZZ Clerk", sort_order: 10 },
  "/api/record-reads/announcements/zza": { id: "zza", title: "ZZ notice" },
  "/api/record-reads/lorry-off-road/zzw": { id: "zzw", lorry_id: "zzl", unavailable_from: "2026-12-20", unavailable_to: "2026-12-30", reason: "ZZ tyre" },
  "/api/record-reads/lorries/zzl": { id: "zzl", plate: "ZZT 1234" },
  "/api/scm/inventory/warehouses": { warehouses: [{ id: "w1", code: "ZZW1", name: "ZZ Store" }, { id: "w2", code: "ZZW2", name: "ZZ Booth" }] },
  [EVENT]: {
    project_id: 7, event_code: "ZZ-P7", event_name: "ZZ Fair", catalog_scope: "PICK", stock_source_warehouse_id: "w1", sst_default: false, receipt_header: "Old", item_ids: [1, 2],
    price_overrides: [{ pos_item_id: 1, price_sen: 9900 }, { pos_item_id: 2, price_sen: 5000 }],
    items: [{ id: 1, item_code: "ZZ-A", name: "ZZ Pillow", price_sen: 12000 }, { id: 2, item_code: "ZZ-B", name: "ZZ Sheet", price_sen: 8000 }, { id: 3, item_code: "ZZ-C", name: "ZZ Topper", price_sen: 150000 }],
  },
});

function setup() {
  const d = docs();
  const rows: PendingAction[] = [];
  const written: unknown[] = [];
  const deps: RouteWriteDeps = {
    user: staff(["*"]),
    read: async (path): Promise<DocRead> => (path in d ? { ok: true, status: 200, value: structuredClone(d[path]) } : { ok: false, status: 404, message: "zz", note: "zz" }),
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
  const ask = async (method: string, path: string, body: Record<string, unknown>) => {
    const out = await proposeRouteChange(deps, { method, path, body, company: "HOUZS", beforePath: null, title: null });
    return { ok: !out.isError, text: out.isError ? out.text : (JSON.parse(out.text) as { summary: string }).summary };
  };
  return { d, deps, rows, written, ask };
}

const OPEN: [string, string, Record<string, unknown>, string][] = [
  ["PATCH", "/api/mail-center/addresses/zz1", { label: "New label" }, "Record: zztest@houzs.test"],
  ["PATCH", "/api/pos-admin/cashiers/3", { phone: "0130000000" }, "Record: C03 ZZ Ali"],
  ["PATCH", "/api/departments/2", { headcount_target: 6 }, "Record: ZZ Ops"],
  ["PATCH", "/api/positions/5", { sort_order: 20 }, "Record: ZZ Clerk"],
  ["POST", "/api/announcements/zza/remind", { scope: "unacked" }, "Record: ZZ notice"],
  ["PATCH", "/api/fleet-maintenance/off-road/zzw/end", {}, "Lorry: ZZT 1234. Off the road from 2026-12-20 to 2026-12-30. Reason: ZZ tyre"],
  ["PUT", EVENT, { receipt_header: "New" }, "receipt_header: Old -> New"],
];

const CLOSED: [string, string, Record<string, unknown>][] = [
  ...["assignedUserId", "assignedUserName", "assignedDept", "assignedPosition", "departmentId", "active"].map((k): [string, string, Record<string, unknown>] => ["PATCH", "/api/mail-center/addresses/zz1", { [k]: null }]),
  ...["role", "active", "event_ids", "max_discount_pct", "bank_note"].map((k): [string, string, Record<string, unknown>] => ["PATCH", "/api/pos-admin/cashiers/3", { [k]: "1" }]),
  ...["cashier_ids", "terminal_ids"].map((k): [string, string, Record<string, unknown>] => ["PUT", EVENT, { [k]: [1] }]),
  ...["name", "code", "lead_user_id"].map((k): [string, string, Record<string, unknown>] => ["PATCH", "/api/departments/2", { [k]: "1" }]),
  ...["name", "level", "department_id", "active"].map((k): [string, string, Record<string, unknown>] => ["PATCH", "/api/positions/5", { [k]: 1 }]),
  ...[{ scope: "all" }, { scope: "ALL" }, {}, { scope: "unacked", departmentId: 2 }].map((b): [string, string, Record<string, unknown>] => ["POST", "/api/announcements/zza/remind", b]),
  ["POST", "/api/pos-admin/cashiers/3/pin", {}],
  ["POST", "/api/pos/admin-reset-pin/3", {}],
  ["POST", "/api/pos/admin-set-pin/3", {}],
  ["POST", "/api/users/3/reset-password", {}],
  ["POST", "/api/users/3/require-password-change", {}],
  ["PUT", "/api/position-capabilities/5", { capabilities: [] }],
  ["PUT", "/api/position-policy/5", {}],
];

describe("the fields opened one by one (owner 2026-12-25)", () => {
  it.each(OPEN)("%s %s shows the record and waits for the person's Approve", async (method, path, body, line) => {
    const h = setup();
    const out = await h.ask(method, path, body);
    expect(out.ok, out.text).toBe(true);
    expect(out.text).toContain(line);
    expect(out.text).not.toContain("undefined");
    for (const [k, v] of Object.entries(body)) if (k !== "scope") expect(out.text).toMatch(new RegExp(`${k}: .+ -> ${String(v)}`));
    expect(needsErpApproval(h.rows[0])).toBe(true);
    const ran = await confirmRouteAction(h.deps, h.rows[0], "zz", true);
    expect(ran.isError, ran.text).toBe(false);
    expect(h.written).toEqual([body]);
  });
  it.each(CLOSED)("%s %s %j stays closed", async (method, path, body) => {
    const h = setup();
    const out = await h.ask(method, path, body);
    expect(out.ok, out.text).toBe(false);
    expect(h.rows).toEqual([]);
    await proposeRouteChange(h.deps, { method, path, body, company: "HOUZS", beforePath: null, title: null, removesRows: true });
    expect(h.rows, "asking for it as a removal does not open it").toEqual([]);
  });
  it("the page read first gives settings only, never a PIN, a bank note or mail", () => {
    const show = (slug: string, row: Record<string, unknown>) => {
      const t = RECORD_READS[slug];
      if ("variants" in t) throw new Error("zz");
      return shownColumns(t, row);
    };
    expect(show("pos-cashiers", { id: 3, name: "ZZ", pin_hash: "zz", bank_note: "zz", max_discount_pct: 5 })).toEqual({ id: 3, code: null, name: "ZZ", phone: null, working_hours_note: null, role: null, active: null });
    expect(Object.keys(show("mailboxes", { id: "1", last_message: "zz" }))).toEqual(["id", "address", "label", "assigned_user_name", "assigned_dept", "assigned_position", "active"]);
    expect(RECORD_READS["pos-cashiers"].perm).toEqual(["pos.manage"]);
    expect(mayRead(staff([]), "mailboxes", [], "mailAdmin")).toBe(false);
    expect(mayRead(staff(["mail_center.manage"]), "mailboxes", [], "mailAdmin")).toBe(true);
  });
});

describe("a POS event's prices and pick list", () => {
  it("prices show by item, before and after, in RM; one left out goes back to its usual price", async () => {
    const h = setup();
    const out = await h.ask("PUT", EVENT, { price_overrides: [{ pos_item_id: 1, price_sen: 8900 }, { pos_item_id: 3, price_sen: 129900 }] });
    expect(out.ok, out.text).toBe(true);
    expect(out.text).toContain("Event price of ZZ-A ZZ Pillow: RM 99.00 -> RM 89.00");
    expect(out.text).toContain("Event price of ZZ-B ZZ Sheet: RM 50.00 -> no event price (sells at RM 80.00)");
    expect(out.text).toContain("Event price of ZZ-C ZZ Topper: no event price (sells at RM 1,500.00) -> RM 1,299.00");
    expect(out.text).not.toContain("price_sen");
    expect(approvalPairs(h.rows[0].payload as Record<string, unknown>)[0]).toEqual({ field: "Event price of ZZ-A ZZ Pillow", before: "RM 99.00", after: "RM 89.00" });
  });
  it("names the stock source and the items added or taken off", async () => {
    const h = setup();
    const out = await h.ask("PUT", EVENT, { stock_source_warehouse_id: "w2", item_ids: [1, 3] });
    expect(out.text).toContain("Stock source: ZZW1 ZZ Store -> ZZW2 ZZ Booth");
    expect(out.text).toContain("Pick list, ZZ-C ZZ Topper: not on it -> on it");
    expect(out.text).toContain("Pick list, ZZ-B ZZ Sheet: on it -> taken off");
  });
  it("refuses what the ERP would drop or misread without a word", async () => {
    const h = setup();
    for (const body of [{ price_overrides: [{ pos_item_id: 99, price_sen: 1 }] }, { price_overrides: [{ pos_item_id: 1, price_sen: "89.00" }] }, { price_overrides: [{ pos_item_id: 1, price_sen: 1 }, { pos_item_id: 1, price_sen: 2 }] }, { item_ids: [99] }, { item_ids: [] }, { catalog_scope: "SOME" }, { stock_source_warehouse_id: "zz" }])
      expect((await h.ask("PUT", EVENT, body)).ok, JSON.stringify(body)).toBe(false);
  });
  it("a price changed in the ERP after the card was made stops the approval", async () => {
    const h = setup();
    await h.ask("PUT", EVENT, { price_overrides: [{ pos_item_id: 1, price_sen: 8900 }, { pos_item_id: 2, price_sen: 5000 }] });
    (h.d[EVENT] as { price_overrides: unknown[] }).price_overrides = [{ pos_item_id: 1, price_sen: 7000 }];
    expect((await confirmRouteAction(h.deps, h.rows[0], "zz", true)).isError).toBe(true);
    expect(h.written).toEqual([]);
  });
  it("an event not set up for the POS cannot be set up through the AI", async () => {
    const h = setup();
    expect((await h.ask("PUT", "/api/pos-admin/events/8", { receipt_header: "x" })).ok).toBe(false);
    expect(matchRoute("PUT", "/api/pos-admin/events/8")?.route.before).toBe("/api/pos-admin/events/:projectId");
  });
});
