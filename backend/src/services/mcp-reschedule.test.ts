import { describe, expect, it } from "vitest";
import { extraReads, MCP_TOOLS } from "../routes/mcp";
import { approvalView, filterOf } from "./mcp-approvals";
import { bulkOutcome, isBulkPayload, jobOutcome, runBulkChange } from "./mcp-bulk";
import type { BulkRowResult, BulkRun } from "./mcp-bulk-store";
import { viewForDelegate } from "./mcp-delegation";
import { proposeReschedule, RESCHEDULE_MAX, SITTING_LINES } from "./mcp-reschedule";
import { retryChange } from "./mcp-retry";
import { routeToolVisible, runRouteTool } from "./mcp-route-tools";
import { confirmRouteAction, needsErpApproval, proposeRouteChange, routeOutcomeText, type RouteWriteDeps } from "./mcp-route-writes";
import { sittingOrders, sittingOutcome } from "./mcp-sitting";
import type { PendingAction } from "./mcp-store";


type Obj = Record<string, unknown>;
type Order = { doc_no: string; debtor_name: string; status: string; amended_delivery_date: string | null; customer_delivery_date: string; delivery_message_status: string | null; updated_at: string; version: number };

const T0 = Date.parse("2026-12-25T01:00:00Z");
const no = (i: number): string => `ZZTEST-SO-${String(i).padStart(4, "0")}`;

function erp(n: number) {
  const orders = new Map<string, Order>(
    Array.from({ length: n }, (_, i) => {
      const doc = no(i + 1);
      return [doc, { doc_no: doc, debtor_name: `ZZTEST Customer ${i + 1}`, status: "CONFIRMED", amended_delivery_date: i % 5 ? "2026-12-28" : null, customer_delivery_date: "2026-12-27", delivery_message_status: i % 7 ? "Done Scheduling" : null, updated_at: "2026-12-24T00:00:00Z", version: 1 }];
    }),
  );
  const refuse = new Map<string, { status: number; body: unknown }>();
  const extra = new Map<string, Obj>();
  const writes: string[] = [];
  const reads: string[] = [];
  const pending: { payload: Obj; summary: string }[] = [];
  const finished: string[] = [];
  const saved = new Map<number, BulkRowResult>();
  let clock = T0;
  let slice = 60_000;
  const bulk: BulkRun = {
    get sliceMs() {
      return slice;
    },
    rows: async () => [...saved.values()].sort((a, b) => a.row - b.row),
    open: async () => true,
    start: async (_id, row, _t, record) => {
      if (saved.has(row)) return false;
      saved.set(row, { row, record, ok: false, status: 0, text: "", state: "uncertain", at: new Date(clock).toISOString() });
      return true;
    },
    save: async (_id, r) => void saved.set(r.row, { ...r, at: new Date(clock).toISOString() }),
  };
  const deps = {
    user: { id: 7, email: "zz@example.com", name: "ZZTEST", permissions_set: new Set(["*"]) },
    now: () => clock,
    bulk,
    read: async (path: string) => {
      reads.push(path);
      const o = orders.get(decodeURIComponent(path.split("/").at(-1) ?? ""));
      return o ? { ok: true, status: 200, value: { ...o } } : { ok: false, status: 404, message: "not found", note: "" };
    },
    switches: async () => ({ master: true, modules: { delivery: { on: true, high: true } } }),
    createPending: async (payload: Obj, summary: string) => {
      pending.push({ payload, summary });
      return `mcpx_${pending.length}`;
    },
    finish: async (id: string, outcome: string, note: string) => void finished.push(`${id} ${outcome} ${note}`),
    write: async (_id: string, method: string, path: string, body: Obj) => {
      writes.push(`${method} ${path} ${JSON.stringify(body)}`);
      const [doc, part] = path.split("/").slice(-2);
      const bad = refuse.get(`${doc} ${part}`);
      if (bad) return bad;
      const o = orders.get(doc)!;
      if (part === "schedule") o.amended_delivery_date = String(body.scheduleDate);
      else o.delivery_message_status = String(body.deliveryMessageStatus);
      o.version += 1;
      o.updated_at = `2026-12-25T02:00:00.${o.version}Z`;
      return { status: 200, body: { ok: true, trip: null, ...extra.get(doc) } };
    },
    audit: async () => {},
    approvalsUrl: () => "https://erp.example.com/ai",
  } as unknown as RouteWriteDeps;
  const row = (at = pending.length - 1): PendingAction => ({ id: `mcpx_${at + 1}`, kind: "route", payload: pending[at].payload, summary: pending[at].summary, tokenId: "t" }) as PendingAction;
  return { orders, refuse, extra, writes, reads, pending, finished, saved, deps, row, propose: (args: Obj) => proposeReschedule(deps, args, "HOUZS", proposeRouteChange), approve: () => runBulkChange(deps, row(), "zz", true, confirmRouteAction), tick: (ms: number) => void (clock += ms), setSlice: (ms: number) => void (slice = ms) };
}

const sitting = (n: number): Obj => ({ title: "ZZTEST move", date: "2027-01-09", message_status: "To Send Delivery Date", orders: Array.from({ length: n }, (_, i) => ({ number: no(i + 1) })) });

const stored = (e: ReturnType<typeof erp>, outcome: string): Obj => ({ id: "mcpx_1", kind: "route", payload_json: JSON.stringify(e.pending[0].payload), summary: e.pending[0].summary, outcome, created_at: new Date(T0).toISOString(), expires_at: new Date(T0 + 3_600_000).toISOString(), used_at: outcome === "awaiting_approval" ? null : new Date(T0).toISOString() });

describe("propose_reschedule: one card for a scheduler's whole sitting (owner 2026-12-25)", () => {
  it("85 orders, two writes each: every order is on the card with its before and after, and nothing is written yet", async () => {
    const e = erp(85);
    const out = await e.propose(sitting(85));
    expect(out.isError).toBe(false);
    expect(e.writes).toEqual([]);
    expect(e.reads).toHaveLength(85);
    expect(e.pending).toHaveLength(1);
    const { payload } = e.pending[0];
    expect(isBulkPayload(payload)).toBe(true);
    expect(needsErpApproval(e.row())).toBe(true);
    const text = String((JSON.parse(out.text) as Obj).summary);
    for (let i = 1; i <= 85; i++) expect(text).toContain(`${no(i)} "ZZTEST Customer ${i}": delivery date`);
    expect(text).toContain(`${no(1)} "ZZTEST Customer 1": delivery date 2026/12/27 (the customer's date) -> 2027/01/09; message status (empty) -> To Send Delivery Date`);
    expect(text).toContain(`${no(2)} "ZZTEST Customer 2": delivery date 2026/12/28 -> 2027/01/09; message status Done Scheduling -> To Send Delivery Date`);
    const view = approvalView(stored(e, "awaiting_approval"), T0);
    expect(view?.orders).toHaveLength(85);
    expect(view?.orders?.[1]).toEqual({ order: no(2), customer: "ZZTEST Customer 2", date: { before: "2026-12-28", after: "2027-01-09" }, status: { before: "Done Scheduling", after: "To Send Delivery Date" }, state: "waiting", text: "" });
    expect(view?.lines).toEqual([...SITTING_LINES]);
  });

  it("Approve runs the date then the status of each order; its own date write does not make its status look stale", async () => {
    const e = erp(85);
    await e.propose(sitting(85));
    const out = await e.approve();
    expect(out.text).toContain("Done: 85 of 85 orders changed in full.");
    expect(e.writes).toHaveLength(170);
    expect(e.writes[0]).toBe(`PATCH /api/scm/delivery-planning/so/${no(1)}/schedule {"scheduleDate":"2027-01-09"}`);
    expect(e.writes[1]).toBe(`PATCH /api/scm/delivery-planning/so/${no(1)}/fields {"deliveryMessageStatus":"To Send Delivery Date"}`);
    expect([...e.orders.values()].every((o) => o.amended_delivery_date === "2027-01-09" && o.delivery_message_status === "To Send Delivery Date")).toBe(true);
    expect(e.finished).toEqual(["mcpx_1 done 85 of 85 orders changed in full"]);
  });

  it("a failed date leaves that order's status alone, the others run, and every order that did not go through is named", async () => {
    const e = erp(85);
    await e.propose(sitting(85));
    e.refuse.set(`${no(3)} schedule`, { status: 409, body: { error: "so_version_conflict" } });
    e.refuse.set(`${no(4)} fields`, { status: 400, body: { error: "bad_status" } });
    e.orders.get(no(5))!.amended_delivery_date = "2027-02-02";
    e.orders.get(no(6))!.delivery_message_status = "Done Send";
    e.extra.set(no(8), { tripWiring: { failed: true, reason: "lorry is full" } });
    const out = await e.approve();
    expect(out.text).toContain("Partly done: 80 of 85 orders changed in full.");
    for (const i of [3, 4, 5, 6, 8]) expect(out.text).toContain(`${no(i)}: `);
    expect(out.text).not.toContain(`${no(7)}: `);
    expect(e.writes.some((w) => w.includes(`${no(3)}/fields`))).toBe(false);
    expect(e.writes.some((w) => w.includes(`${no(5)}/`))).toBe(false);
    const by = new Map(sittingOrders(e.pending[0].payload, [...e.saved.values()]).map((o) => [o.order, o]));
    expect(by.get(no(3))).toMatchObject({ state: "failed" });
    expect(by.get(no(3))?.text).toMatch(/Delivery date: not changed\. .*so version conflict.* Message status: not changed\. The delivery date did not go through/);
    expect(by.get(no(4))).toMatchObject({ state: "part" });
    expect(by.get(no(4))?.text).toMatch(/^Delivery date: changed\. Message status: not changed\. .*bad status/i);
    expect(by.get(no(5))).toMatchObject({ state: "failed" });
    expect(by.get(no(6))).toMatchObject({ state: "part" });
    expect(by.get(no(8))).toMatchObject({ state: "check" });
    expect(by.get(no(8))?.text).toContain("the lorry run may not be right (lorry is full)");
    expect(by.get(no(7))).toMatchObject({ state: "done" });
    expect(e.finished).toEqual(["mcpx_1 done 80 of 85 orders changed in full"]);
  });

  it("cut off between an order's date and its status, Continue finishes the status", async () => {
    const e = erp(2);
    await e.propose(sitting(2));
    e.setSlice(0);
    expect((await e.approve()).more).toBe(true);
    expect(e.writes).toHaveLength(1);
    e.setSlice(60_000);
    expect((await e.approve()).text).toContain("Done: 2 of 2 orders");
    expect(e.writes).toHaveLength(4);
  });

  it("a date still being written elsewhere is waited for; one that never answered leaves the status alone", async () => {
    const e = erp(1);
    await e.propose(sitting(1));
    e.saved.set(1, { row: 1, record: "x", ok: false, status: 0, text: "", state: "uncertain", at: new Date(T0).toISOString() });
    expect((await e.approve()).more).toBe(true);
    expect(e.saved.has(2)).toBe(false);
    e.tick(6 * 60_000);
    const out = await e.approve();
    expect(e.writes).toEqual([]);
    expect(out.text).toContain("Check this order in the ERP. Message status: not changed. It is not known whether the delivery date went through");
    expect(sittingOrders(e.pending[0].payload, [...e.saved.values()])[0].state).toBe("check");
  });

  it("refuses the whole list and names every order that cannot be done", async () => {
    const e = erp(5);
    e.orders.get(no(2))!.status = "CANCELLED";
    const out = await e.propose({ date: "2027-01-09", orders: [{ number: no(1) }, { number: no(2) }, { number: "ZZTEST-NONE" }] });
    expect(out.isError).toBe(true);
    expect(out.text).toContain(`${no(2)}: this order is cancelled`);
    expect(out.text).toContain("ZZTEST-NONE: no sales order found by this number");
    expect((await e.propose({ orders: [{ number: no(1), date: "2027-02-30" }] })).text).toContain("is not a real date");
    expect((await e.propose({ orders: [{ number: no(1), message_status: "Nope" }] })).text).toContain("not a message status");
    expect((await e.propose({ date: "2027-01-09", orders: [{ number: no(1) }, { number: no(1) }] })).text).toContain("in the list twice");
    expect((await e.propose({ orders: [{ number: no(1) }] })).text).toContain("give a date, a message_status, or both");
    expect((await e.propose(sitting(RESCHEDULE_MAX + 1))).text).toContain(`At most ${RESCHEDULE_MAX} orders`);
    expect(e.pending).toEqual([]);
  });

  it("the same order typed two ways is one order: the record's own number decides, so it never gets two sets of writes", async () => {
    const e = erp(2);
    const out = await e.propose({ date: "2027-01-09", orders: [{ number: no(1) }, { number: ` ${no(1).toLowerCase().replace("so", "so ")}` }] });
    expect(out.isError).toBe(true);
    expect(out.text).toContain(`${no(1)}: it is in the list twice.`);
    expect(e.pending).toEqual([]);
    expect((await e.propose({ date: "2027-01-09", orders: [{ number: no(2).toLowerCase() }] })).isError).toBe(false);
    expect((e.pending[0].payload.rows as Obj[]).map((r) => r.path)).toEqual([`/api/scm/delivery-planning/so/${no(2)}/schedule`]);
  });

  it("85 orders leave room in the minute for the confirm that follows", () => {
    expect(extraReads("propose_reschedule", 85)).toBe(9);
    expect(extraReads("search", 85)).toBe(85);
  });

  it("leaves out what an order already has, and says which orders", async () => {
    const e = erp(3);
    Object.assign(e.orders.get(no(1))!, { amended_delivery_date: "2027-01-09", delivery_message_status: "To Send Delivery Date" });
    e.orders.get(no(2))!.amended_delivery_date = "2027-01-09";
    const out = JSON.parse((await e.propose(sitting(3))).text) as Obj;
    expect(out).toMatchObject({ orders: 2, alreadyDone: [no(1)] });
    expect(sittingOrders(e.pending[0].payload, [])[0]).toMatchObject({ order: no(2), status: { after: "To Send Delivery Date" } });
    expect(sittingOrders(e.pending[0].payload, [])[0].date).toBeUndefined();
  });

  it("Retry sends only the unfinished orders again, as a sitting", async () => {
    const e = erp(4);
    await e.propose(sitting(4));
    e.refuse.set(`${no(3)} schedule`, { status: 409, body: { error: "so_version_conflict" } });
    await e.approve();
    e.refuse.clear();
    let fresh = "";
    const results = [...e.saved.values()].map((r) => ({ id: "mcpx_1", row_no: r.row, record: r.record, started_at: r.at, done_at: r.at, ok: r.ok, status: r.status, result: r.text, made: null }));
    const db = {
      prepare: (sql: string) => ({
        bind: (...a: unknown[]) => ({
          first: async () => (/FROM mcp_tokens/.test(sql) ? { id: "t" } : sql.startsWith("SELECT user_id") ? { ...stored(e, "done"), user_id: 7, token_id: "t", retried_as: null } : { id: "x" }),
          all: async () => ({ results: /mcp_bulk_row_results/.test(sql) ? results : [] }),
          run: async () => {
            if (/INSERT INTO mcp_pending_actions/.test(sql)) fresh = String(a[4]);
          },
        }),
      }),
    } as unknown as Parameters<typeof retryChange>[0];
    const out = await retryChange(db, e.deps, "mcpx_1");
    expect(out.text).toContain("1 order is ready again");
    const again = JSON.parse(fresh) as Obj;
    expect(sittingOrders(again, [])).toEqual([expect.objectContaining({ order: no(3), customer: "ZZTEST Customer 3", date: { before: "2026-12-28", after: "2027-01-09" } })]);
    expect((again.rows as Obj[]).map((r) => r.ownStamp === true)).toEqual([false, true]);
  });

  it("a stand-in without the permission sees no order", async () => {
    const e = erp(2);
    await e.propose(sitting(2));
    const v = approvalView(stored(e, "awaiting_approval"), T0)!;
    expect(viewForDelegate(v, "the permission", { finance: false, productCost: false, pay: false, priceRules: false }).orders).toBeUndefined();
  });

  it("the plain board schedule change shows the date the order has now, and an unmoved lorry run is said out loud", async () => {
    const e = erp(2);
    const out = await proposeRouteChange(e.deps, { method: "PATCH", path: `/api/scm/delivery-planning/so/${no(2)}/schedule`, body: { scheduleDate: "2027-01-09" }, company: "HOUZS", beforePath: null, title: null });
    expect(out.text).toContain("Schedule date: 2026/12/28 -> 2027/01/09");
    expect(routeOutcomeText(200, { ok: true, tripWiring: { failed: true, reason: "lorry is full" } }).text).toMatch(/^Partly done: .*the lorry run may not be right \(lorry is full\): check it on the Delivery Planning board/);
    expect(routeOutcomeText(200, { ok: true, trip: null }).text).toMatch(/^Done: /);
  });

  it("a cut-off date write is sent again on Retry even when the date is there, so the lorry run still moves", async () => {
    const e = erp(1);
    await e.propose(sitting(1));
    e.orders.get(no(1))!.amended_delivery_date = "2027-01-09";
    e.saved.set(1, { row: 1, record: "x", ok: false, status: 0, text: "", state: "uncertain", at: new Date(T0 - 3_600_000).toISOString() });
    await e.approve();
    let fresh = "";
    const results = [...e.saved.values()].map((r) => ({ id: "mcpx_1", row_no: r.row, record: r.record, started_at: r.at, done_at: r.state === "ran" ? r.at : null, ok: r.ok, status: r.status, result: r.text, made: null }));
    const db = {
      prepare: (sql: string) => ({
        bind: (...a: unknown[]) => ({
          first: async () => (/FROM mcp_tokens/.test(sql) ? { id: "t" } : sql.startsWith("SELECT user_id") ? { ...stored(e, "done"), user_id: 7, token_id: "t", retried_as: null } : { id: "x" }),
          all: async () => ({ results: /mcp_bulk_row_results/.test(sql) ? results : [] }),
          run: async () => {
            if (/INSERT INTO mcp_pending_actions/.test(sql)) fresh = String(a[4]);
          },
        }),
      }),
    } as unknown as Parameters<typeof retryChange>[0];
    expect((await retryChange(db, e.deps, "mcpx_1")).ok).toBe(true);
    expect((JSON.parse(fresh) as { rows: Obj[] }).rows.map((r) => String(r.path).split("/").at(-1))).toEqual(["schedule", "fields"]);
  });

  it("an order cancelled or moved by someone else between its date and its status is left alone", async () => {
    for (const change of [{ status: "CANCELLED" }, { amended_delivery_date: "2027-02-02" }]) {
      const e = erp(1);
      await e.propose(sitting(1));
      e.setSlice(0);
      await e.approve();
      Object.assign(e.orders.get(no(1))!, change);
      e.setSlice(60_000);
      const out = await e.approve();
      expect(e.writes).toHaveLength(1);
      expect(out.text).toContain("Someone changed this order after the card was made");
      expect(out.text).not.toMatch(/scheduleDate|version/);
    }
  });

  it("an ERP error on the date write is not called unchanged, because the date may be saved", async () => {
    const e = erp(1);
    await e.propose(sitting(1));
    e.refuse.set(`${no(1)} schedule`, { status: 500, body: { error: "x" } });
    const out = await e.approve();
    expect(out.text).toContain("Delivery date: not known");
    expect(out.text).not.toContain("Delivery date: not changed");
    expect(sittingOrders(e.pending[0].payload, [...e.saved.values()])[0].state).toBe("check");
  });

  it("a write that throws is not known, not refused", async () => {
    const e = erp(1);
    await e.propose(sitting(1));
    e.deps.write = () => Promise.reject({ code: "zz" });
    const out = await e.approve();
    expect(out.text).toMatch(/^Not known: 0 of 1 orders/);
    expect(out.text).toContain("Delivery date: not known, the ERP stopped with an error or did not answer, so the date may already be saved");
    expect(out.text).not.toContain("[object");
  });

  it("when every date write stops with an ERP error, the first line, the badge and the history say not known, not refused", async () => {
    const e = erp(3);
    await e.propose(sitting(3));
    for (const n of [1, 2, 3]) e.refuse.set(`${no(n)} schedule`, { status: 500, body: { error: "x" } });
    const out = await e.approve();
    expect(out.text.split("\n")[0]).toBe("Not known: 0 of 3 orders changed in full.");
    const saved = [...e.saved.values()];
    const stored = { id: "mcpx_1", kind: "route", payload_json: JSON.stringify(e.pending[0].payload), summary: "zz", created_at: new Date(T0).toISOString(), used_at: new Date(T0).toISOString(), expires_at: new Date(T0).toISOString(), outcome: "failed", outcome_note: "0 of 3 orders changed in full" };
    expect(approvalView(stored, T0, saved)?.state).toBe("check");
    expect(filterOf("check")).toBe("done");
    const refused = saved.map((r) => ({ ...r, status: 409, text: "Not done. so_version_conflict" }));
    expect(approvalView(stored, T0, refused)?.state).toBe("failed");
    expect(sittingOutcome(e.pending[0].payload, refused).text).toMatch(/^Not done: 0 of 3/);
    const one = { ...stored, payload_json: JSON.stringify({ tier: "high", method: "PATCH", path: `/api/scm/delivery-planning/so/${no(1)}/schedule`, body: { scheduleDate: "2027-01-09" } }), outcome_note: "HTTP 500" };
    expect([approvalView(one, T0)?.state, approvalView({ ...one, outcome_note: "HTTP 409" }, T0)?.state]).toEqual(["check", "failed"]);
    expect(bulkOutcome(1, [{ ...saved[0], row: 1 }]).text).toMatch(/^Not known: 0 of 1 rows changed\.\nNot known whether these were saved, check each in the ERP: row 1 /);
    const job = jobOutcome(1, [{ ...saved[0], row: 1 }]).text;
    expect(job).toContain("No step is known to have gone through");
    expect(job).not.toContain("Nothing was changed");
    expect(job).not.toContain("Did not go through");
  });

  it("the date of a delivered order is refused, its message status alone is not", async () => {
    const e = erp(1);
    e.orders.get(no(1))!.status = "DELIVERED";
    expect((await e.propose(sitting(1))).text).toContain("already delivered");
    expect((await e.propose({ orders: [{ number: no(1), message_status: "Done Delivered" }] })).isError).toBe(false);
  });

  it("again sends a date the order already has; an order's own date beats the shared one", async () => {
    const e = erp(2);
    e.orders.get(no(1))!.amended_delivery_date = "2027-01-09";
    expect((await e.propose({ orders: [{ number: no(1), date: "2027-01-09" }] })).text).toContain("again: true");
    expect((await e.propose({ date: "2027-01-09", orders: [{ number: no(1), again: true }, { number: no(2), date: "2027-01-10" }] })).isError).toBe(false);
    expect(sittingOrders(e.pending[0].payload, []).map((o) => o.date?.after)).toEqual(["2027-01-09", "2027-01-10"]);
  });

  it("another tab finished the date just before this one ended: the card stays open until the status ran", async () => {
    const e = erp(1);
    await e.propose(sitting(1));
    e.saved.set(1, { row: 1, record: "x", ok: false, status: 0, text: "", state: "uncertain", at: new Date(T0).toISOString() });
    const rows = e.deps.bulk!.rows;
    let n = 0;
    e.deps.bulk!.rows = async (id) => {
      n += 1;
      if (n === 3) e.saved.set(1, { row: 1, record: "x", ok: true, status: 200, text: "Done: x", state: "ran", at: new Date(T0).toISOString() });
      return rows(id);
    };
    expect((await e.approve()).more).toBe(true);
    expect(e.finished).toEqual([]);
  });

  it("the tool is listed, sits under the delivery switch and is dispatched", async () => {
    expect(MCP_TOOLS.map((t) => t.name)).toContain("propose_reschedule");
    expect(routeToolVisible("propose_reschedule", true, { delivery: { on: true, high: true } })).toBe(true);
    expect(routeToolVisible("propose_reschedule", true, { products: { on: true, high: true } })).toBe(false);
    const e = erp(1);
    expect((await runRouteTool(e.deps, "propose_reschedule", sitting(1), "HOUZS")).isError).toBe(false);
    expect(e.pending).toHaveLength(1);
  });
});
