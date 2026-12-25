import { fieldText } from "../../../shared/src/lib/ai-approval-words";
import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import { approvalPairs, approvalView } from "./mcp-approvals";
import { proposeBulkChange, proposeJob } from "./mcp-bulk";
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
  "/api/record-reads/announcements/zza": { id: "zza", title: "ZZ notice", is_active: 1, approval_status: "APPROVED" },
  "/api/record-reads/lorry-off-road/zzw": { id: "zzw", lorry_id: "zzl", unavailable_from: "2026-12-20", unavailable_to: "2026-12-30", reason: "ZZ tyre" },
  "/api/fleet-maintenance/vehicles/zzl": { vehicle: { id: "zzl", plate: "ZZT 1234" } },
  "/api/fleet-maintenance/vehicles/zzl/off-road": { today: "2026-12-25", windows: [{ id: "zzw", from: "2026-12-20", to: "2026-12-30", source: "manual", reason: "ZZ tyre" }, { id: "zzo", from: "2026-11-01", to: "2026-11-02", source: "manual", reason: "ZZ old" }] },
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
  ["PATCH", "/api/mail-center/addresses/zz1", { label: "New label" }, "Change the label of mail address zztest@houzs.test"],
  ["PATCH", "/api/pos-admin/cashiers/3", { phone: "0130000000" }, "C03 (ZZ Ali)"],
  ["PATCH", "/api/departments/2", { headcount_target: 6 }, "department ZZ Ops"],
  ["PATCH", "/api/positions/5", { sort_order: 20 }, "position ZZ Clerk"],
  ["POST", "/api/announcements/zza/remind", { scope: "unacked" }, "announcement ZZ notice"],
  ["PATCH", "/api/fleet-maintenance/off-road/zzw/end", {}, "Lorry: ZZT 1234. Off the road from 2026/12/20 to 2026/12/30. Reason: ZZ tyre"],
  ["PUT", EVENT, { receipt_header: "New" }, "Receipt header: Old -> New"],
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
  ["DELETE", "/api/position-policy/5", {}],
  ["PATCH", "/api/scm/staff/by-user/3/showroom", { showroomId: "zz" }],
  ["PUT", "/api/scm/lorry-capacity/lorries/zz/repair-days", { from: "2026-12-20", to: "2026-12-21" }],
];

describe("the fields opened one by one (owner 2026-12-25)", () => {
  it.each(OPEN)("%s %s shows the record and waits for the person's Approve", async (method, path, body, line) => {
    const h = setup();
    const out = await h.ask(method, path, body);
    expect(out.ok, out.text).toBe(true);
    expect(out.text).toContain(line);
    expect(out.text).not.toContain("undefined");
    for (const [k, v] of Object.entries(body)) if (k !== "scope") expect(out.text).toMatch(new RegExp(`${fieldText(k)}: .+ -> "?${String(v)}`));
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
    expect(show("pos-cashiers", { id: 3, name: "ZZ", pin_hash: "zz", bank_note: "zz", max_discount_pct: 5 })).toEqual({ id: 3, code: null, name: "ZZ", phone: null, working_hours_note: null, role: null, active: null, updated_at: null });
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

describe("the faults the independent review found (2026-12-25)", () => {
  it.each([
    ["ids sent as text", { item_ids: ["1", "3"] }],
    ["the same item twice", { item_ids: [1, 1, 3] }],
    ["a true among the ids", { item_ids: [true, 2] }],
    ["a list among the ids", { item_ids: [[1], 2] }],
    ["a price's item as text", { price_overrides: [{ pos_item_id: "1", price_sen: 100 }] }],
    ["nothing at all", {}],
  ])("the event is refused with %s, never saved as an empty list", async (_n, body) => {
    const s = setup();
    expect((await s.ask("PUT", EVENT, body)).ok).toBe(false);
    expect(s.rows).toHaveLength(0);
  });

  it("the reminder says it pops up again for everyone, because the ERP does that", async () => {
    const s = setup();
    const { text } = await s.ask("POST", "/api/announcements/zza/remind", { scope: "unacked" });
    expect(text).toContain("pops up again for everyone who can see it, including people who have already confirmed");
    expect(text).not.toMatch(/only the people/i);
  });

  const OFF = "/api/fleet-maintenance/vehicles/zzl/off-road";
  const BACK = "/api/fleet-maintenance/off-road/zzw/end";
  type Road = { today: string; windows: Record<string, unknown>[] };
  it.each([
    ["a service job's period", (r: Road) => (r.windows[0].source = "dp_job"), /service job/],
    ["a Repair Days period", (r: Road) => (r.windows[0].source = "repair_days"), /Repair Days/],
    ["a period no longer there", (r: Road) => r.windows.shift(), /not in the lorry's list/],
  ])("the lorry gets no card for %s", async (_n, change, says) => {
    const s = setup();
    change(s.d[OFF] as Road);
    const out = await s.ask("PATCH", BACK, {});
    expect(out.ok).toBe(false);
    expect(out.text).toMatch(says);
  });

  it("the lorry gets no card when its period is over", async () => {
    const s = setup();
    (s.d[OFF] as Road).today = "2027-01-05";
    expect((await s.ask("PATCH", BACK, {})).text).toMatch(/already back/);
  });

  it("the lorry card says whether the period ends or is removed, and whether another one still holds it", async () => {
    const s = setup();
    const first = (await s.ask("PATCH", BACK, {})).text;
    expect(first).toContain("ends yesterday");
    expect(first).toContain("No other off-road period covers today.");
    const road = s.d[OFF] as Road;
    road.windows.push({ id: "zz2", from: "2026-12-24", to: null, source: "manual", reason: "ZZ engine" });
    expect((await s.ask("PATCH", BACK, {})).text).toContain("The lorry STAYS off the road");
    road.today = "2026-12-20";
    expect((await s.ask("PATCH", BACK, {})).text).toContain("it is removed");
  });

  it("a card made before midnight is refused once the ERP would do something else with the period", async () => {
    const s = setup();
    (s.d[OFF] as Road).today = "2026-12-20";
    await s.ask("PATCH", BACK, {});
    (s.d[OFF] as Road).today = "2026-12-21";
    const out = await confirmRouteAction(s.deps, s.rows[0], "zz", true);
    expect(out.isError).toBe(true);
    expect(s.written).toHaveLength(0);
  });

  it("a cashier renamed after the card, or a usual price that moved, stops the confirm", async () => {
    const s = setup();
    s.d["/api/record-reads/pos-cashiers/3"] = { ...(s.d["/api/record-reads/pos-cashiers/3"] as object), updated_at: "a" };
    await s.ask("PATCH", "/api/pos-admin/cashiers/3", { phone: "0130000000" });
    s.d["/api/record-reads/pos-cashiers/3"] = { ...(s.d["/api/record-reads/pos-cashiers/3"] as object), name: "ZZ Siti", updated_at: "b" };
    expect((await confirmRouteAction(s.deps, s.rows[0], "zz", true)).isError).toBe(true);
    await s.ask("PUT", EVENT, { price_overrides: [{ pos_item_id: 1, price_sen: 9900 }] });
    (s.d[EVENT] as { items: { price_sen: number }[] }).items[1].price_sen = 100;
    expect((await confirmRouteAction(s.deps, s.rows[1], "zz", true)).isError).toBe(true);
    expect(s.written).toHaveLength(0);
  });

  it.each(["departments/2", "positions/5"])("%s says it counts for both companies", async (p) => {
    const s = setup();
    expect((await s.ask("PATCH", `/api/${p}`, { sort_order: 30 })).text).toContain("both companies");
  });

  it("the approval page of a batch or a job names every record, even when no field is shown", async () => {
    const s = setup();
    s.d["/api/record-reads/lorry-off-road/zzx"] = { id: "zzx", lorry_id: "zzm", unavailable_from: "2026-12-21", unavailable_to: "2026-12-31", reason: "ZZ paint" };
    s.d["/api/fleet-maintenance/vehicles/zzm"] = { vehicle: { id: "zzm", plate: "ZZT 9" } };
    s.d["/api/fleet-maintenance/vehicles/zzm/off-road"] = { today: "2026-12-25", windows: [{ id: "zzx", from: "2026-12-21", to: "2026-12-31", source: "manual", reason: "ZZ paint" }] };
    const backs = ["zzw", "zzx"].map((id) => ({ method: "PATCH", path: `/api/fleet-maintenance/off-road/${id}/end`, body: {} }));
    const lines = () => {
      const row = s.rows[s.rows.length - 1];
      return (approvalView({ id: row.id, kind: "route", payload_json: JSON.stringify(row.payload), summary: row.summary, outcome: "awaiting_approval", created_at: "2026-12-25T00:00:00Z", expires_at: "2026-12-26T00:00:00Z", used_at: null }, Date.parse("2026-12-25T01:00:00Z"))?.lines ?? []).join("\n");
    };
    const bulk = await proposeBulkChange(s.deps, { title: "ZZ", changes: backs }, "HOUZS", proposeRouteChange);
    expect(bulk.isError, bulk.text).toBe(false);
    expect(lines()).toMatch(/Row 1: Lorry: ZZT 1234[\s\S]*Row 2: Lorry: ZZT 9/);
    expect(lines().match(/counts for both companies/g)).toHaveLength(1);
    const job = await proposeJob(s.deps, { title: "ZZ", steps: [backs[0], { method: "POST", path: "/api/announcements/zza/remind", body: { scope: "unacked" } }, { method: "PUT", path: EVENT, body: { receipt_header: "New" } }] }, "HOUZS", proposeRouteChange);
    expect(job.isError, job.text).toBe(false);
    expect(lines()).toMatch(/Step 1: Lorry: ZZT 1234/);
    expect(lines()).toContain("Step 2: Record: ZZ notice");
    expect(lines()).toMatch(/Step 3: Event: .*ZZ Fair/);
  });

  it("the event card says when each change reaches the tills", async () => {
    const s = setup();
    const stock = (await s.ask("PUT", EVENT, { stock_source_warehouse_id: "w2" })).text;
    expect(stock).toContain("counts from the next sales a till sends in");
    expect(stock).not.toContain("only after someone presses Push");
    const price = (await s.ask("PUT", EVENT, { receipt_header: "New" })).text;
    expect(price).toContain("only after someone presses Push catalog update");
    expect(price).not.toContain("next sales a till sends in");
  });

  it("an empty pick list stops only a change to the list; a list of switched-off items is said", async () => {
    const s = setup();
    const event = s.d[EVENT] as { item_ids: number[]; items: { active?: boolean }[] };
    event.items[2].active = false;
    expect((await s.ask("PUT", EVENT, { item_ids: [3] })).text).toContain("Every item on the pick list is switched off");
    event.item_ids = [];
    const other = await s.ask("PUT", EVENT, { receipt_header: "New" });
    expect(other.ok, other.text).toBe(true);
    expect(other.text).toContain("the list is already empty");
    expect((await s.ask("PUT", EVENT, { catalog_scope: "PICK" })).ok).toBe(false);
  });

  it.each([
    ["a draft", { approval_status: "DRAFT" }],
    ["one switched off", { is_active: 0 }],
    ["one that has ended", { expires_at: "2020-01-01T00:00:00Z" }],
  ])("the reminder of %s says nobody can see the notice now", async (_n, change) => {
    const s = setup();
    const notice = "/api/record-reads/announcements/zza";
    expect((await s.ask("POST", "/api/announcements/zza/remind", { scope: "unacked" })).text).not.toContain("reaches nobody");
    s.d[notice] = { ...(s.d[notice] as object), ...change };
    expect((await s.ask("POST", "/api/announcements/zza/remind", { scope: "unacked" })).text).toContain("reaches nobody until it shows");
    s.d[notice] = { ...(s.d[notice] as object), voided_at: "2026-12-01T00:00:00Z" };
    expect((await s.ask("POST", "/api/announcements/zza/remind", { scope: "unacked" })).ok).toBe(false);
  });

  it("two off-road periods of one lorry do not go in one card", async () => {
    const s = setup();
    s.d["/api/record-reads/lorry-off-road/zz2"] = { id: "zz2", lorry_id: "zzl", unavailable_from: "2026-12-22", unavailable_to: "2026-12-31", reason: "ZZ engine" };
    (s.d[OFF] as Road).windows.push({ id: "zz2", from: "2026-12-22", to: "2026-12-31", source: "manual", reason: "ZZ engine" });
    const changes = ["zzw", "zz2"].map((id) => ({ method: "PATCH", path: `/api/fleet-maintenance/off-road/${id}/end`, body: {} }));
    const out = await proposeBulkChange(s.deps, { title: "ZZ", changes }, "HOUZS", proposeRouteChange);
    expect(out.isError).toBe(true);
    expect(out.text).toContain("Row 2: it is about the same lorry as an earlier row");
    expect(s.rows).toHaveLength(0);
  });

  it("a row in another company than the card says so on the approval page", async () => {
    const s = setup();
    const changes = [{ method: "PATCH", path: "/api/departments/2", body: { sort_order: 3 }, company: "2990" }, { method: "PATCH", path: "/api/positions/5", body: { sort_order: 3 } }];
    const out = await proposeBulkChange(s.deps, { title: "ZZ", changes }, "HOUZS", proposeRouteChange);
    expect(out.isError, out.text).toBe(false);
    const notes = (s.rows[0].payload.rows as { rowNotes: string[] }[]).map((r) => r.rowNotes.filter((l) => l.startsWith("Company: ")));
    expect(notes).toEqual([["Company: 2990"], []]);
  });
});
