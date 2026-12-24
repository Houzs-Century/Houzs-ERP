import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import type { MoneySight } from "./mcp-access";
import type { ApprovalView } from "./mcp-approvals";
import type { PendingAction } from "./mcp-store";
import { HIDDEN_VALUE } from "./audit-modules";
import {
  decideAsDelegate,
  delegatedWaiting,
  endOfDayMy,
  notDelegableReason,
  permissionGap,
  startDelegation,
  stopDelegation,
  viewForDelegate, HIDDEN_LINE,
  type DecideDeps,
} from "./mcp-delegation";

type Row = Record<string, unknown>;
const NOW = Date.parse("2026-12-17T02:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

function fakeDb() {
  const delegations: Row[] = [];
  const decisions: Row[] = [];
  const actions: Row[] = [];
  const active = (r: Row, at: string) => r.stopped_at === null && String(r.starts_at) <= at && String(r.ends_at) > at;
  const db = {
    delegations,
    decisions,
    actions,
    prepare(sql: string) {
      const q = sql.replace(/\s+/g, " ").trim();
      let a: unknown[] = [];
      const st = {
        bind(...x: unknown[]) {
          a = x;
          return st;
        },
        async first<T>() {
          if (q.includes("FROM mcp_approval_delegations WHERE owner_id = ?")) return (delegations.filter((r) => r.owner_id === a[0] && active(r, String(a[1]))).at(-1) ?? null) as T;
          if (q.startsWith("UPDATE mcp_approval_delegations SET stopped_at")) {
            const r = delegations.find((x) => x.id === a[2] && x.owner_id === a[3] && x.stopped_at === null);
            if (!r) return null as T;
            r.stopped_at = a[0];
            r.stopped_by = a[1];
            return { delegate_id: r.delegate_id } as T;
          }
          if (q.startsWith("SELECT user_id, kind, token_id, payload_json")) return (actions.find((r) => r.id === a[0]) ?? null) as T;
          throw new Error(`first ${q}`);
        },
        async all<T>() {
          if (q.includes("FROM mcp_approval_delegations WHERE delegate_id = ?")) return { results: delegations.filter((r) => r.delegate_id === a[0] && active(r, String(a[1]))) as T[] };
          if (q.includes("FROM mcp_pending_actions WHERE user_id = ? AND kind = 'route' AND outcome = 'awaiting_approval'"))
            return { results: actions.filter((r) => r.user_id === a[0] && r.outcome === "awaiting_approval" && r.used_at === null && String(r.expires_at) > String(a[1]) && (q.includes("token_id <> 'erp-undo'") ? r.token_id !== "erp-undo" : true)) as T[] };
          throw new Error(`all ${q}`);
        },
        async run() {
          if (q.startsWith("INSERT INTO mcp_approval_delegations")) delegations.push({ id: a[0], owner_id: a[1], delegate_id: a[2], note: a[3], starts_at: a[4], ends_at: a[5], created_at: a[6], stopped_at: null, stopped_by: null });
          else if (q.startsWith("INSERT INTO mcp_delegated_decisions")) decisions.push({ delegation_id: a[1], action_id: a[2], owner_id: a[3], delegate_id: a[4], decision: a[5], ok: a[6] });
          else throw new Error(`run ${q}`);
          return { success: true };
        },
      };
      return st;
    },
  };
  return db;
}
type FakeDb = ReturnType<typeof fakeDb>;
const asDb = (db: FakeDb) => db as unknown as Parameters<typeof stopDelegation>[0]["db"];

const user = (id: number, perms: string[]): AuthUser => ({ id, name: `ZZTEST ${id}`, email: `zz${id}@houzs.test`, status: "active", permissions: perms, permissions_set: new Set(perms), page_access: {} }) as unknown as AuthUser;
const OWNER = 41;
const ME = 7;
const audits: Row[] = [];
const auditFn = async (e: Row) => {
  audits.push(e);
};
const colleagueOk = async (id: number) => ({ id, name: `ZZTEST ${id}`, usable: true });

const ASSR = (extra: Row = {}) => JSON.stringify({ method: "POST", path: "/api/assr/12/approve", body: { remark: "ZZTEST ok", unit_cost: 50 }, fingerprint: { remark: JSON.stringify("ZZTEST was"), unit_cost: JSON.stringify(40) }, tier: "high", module: "service-cases", company: "HOUZS", summary: "Approve ZZTEST case 12 (RM 1,200.00)\nCompany: HOUZS\nChanges:\n- remark: x -> y", ...extra });
const action = (id: string, payload: string, over: Row = {}): Row => ({ id, user_id: OWNER, kind: "route", payload_json: payload, summary: "POST /api/assr/12/approve", created_at: iso(NOW - 60_000), expires_at: iso(NOW + 3600_000), used_at: null, outcome: "awaiting_approval", outcome_note: null, ...over });

async function handedOver(db: FakeDb, until = "2026-12-20") {
  const r = await startDelegation({ db: asDb(db), audit: auditFn, colleague: colleagueOk }, OWNER, { delegateId: ME, until, note: "ZZTEST away" }, NOW);
  if (!r.ok) throw new Error(r.error);
  return r.delegation;
}

describe("start / stop a hand-over", () => {
  it("the last day: today to 30 days ahead, ending at midnight Malaysia time", () => {
    expect(endOfDayMy("2026-12-17", NOW)).toEqual({ ok: true, endsAt: "2026-12-17T16:00:00.000Z" });
    expect(endOfDayMy("2027-01-16", NOW).ok).toBe(true);
    expect(endOfDayMy("2027-01-17", NOW).ok).toBe(false);
    expect(endOfDayMy("2026-12-16", NOW).ok).toBe(false);
    expect(endOfDayMy("2026-02-30", NOW).ok).toBe(false);
  });

  it("one colleague, not yourself, not someone away themselves (no chains), one at a time; audited", async () => {
    const db = fakeDb();
    const deps = { db: asDb(db), audit: auditFn, colleague: colleagueOk };
    expect(await startDelegation(deps, OWNER, { delegateId: OWNER, until: "2026-12-20" }, NOW)).toMatchObject({ ok: false, status: 400 });
    expect(await startDelegation({ ...deps, colleague: async () => null }, OWNER, { delegateId: ME, until: "2026-12-20" }, NOW)).toMatchObject({ ok: false, status: 400 });
    await startDelegation(deps, ME, { delegateId: 99, until: "2026-12-20" }, NOW);
    expect(await startDelegation(deps, OWNER, { delegateId: ME, until: "2026-12-20" }, NOW)).toMatchObject({ ok: false, status: 409 });
    const ok = await startDelegation(deps, OWNER, { delegateId: 5, until: "2026-12-20", note: "ZZTEST" }, NOW);
    expect(ok.ok).toBe(true);
    expect(await startDelegation(deps, OWNER, { delegateId: 6, until: "2026-12-20" }, NOW)).toMatchObject({ ok: false, status: 409 });
    expect(audits.at(-1)).toMatchObject({ action: "ai_connector.delegation_started", meta: { ownerId: OWNER, delegateId: 5 } });
  });

  it("only the owner stops it, at once; nothing is deleted", async () => {
    const db = fakeDb();
    const d = await handedOver(db);
    expect(await stopDelegation({ db: asDb(db), audit: auditFn }, ME, d.id, NOW)).toMatchObject({ ok: false, status: 404 });
    expect(await stopDelegation({ db: asDb(db), audit: auditFn }, OWNER, d.id, NOW)).toEqual({ ok: true });
    expect(db.delegations).toHaveLength(1);
    expect(db.delegations[0]).toMatchObject({ stopped_by: OWNER });
    expect(audits.at(-1)).toMatchObject({ action: "ai_connector.delegation_stopped", meta: { ownerId: OWNER, delegateId: ME } });
  });
});

describe("what is never handed over", () => {
  it("payment vouchers, payroll and pay, a PDF send, and anything the connector does not know (fails closed)", () => {
    const p = (method: string, path: string, extra: Row = {}) => ({ method, path, ...extra });
    expect(notDelegableReason(p("POST", "/api/scm/payment-vouchers/9/approve"))).toMatch(/payment vouchers/);
    expect(notDelegableReason(p("POST", "/api/scm/acc-events/pv-lines/3/event"))).toMatch(/payment vouchers/);
    expect(notDelegableReason(p("POST", "/api/hr/payroll/status"))).toMatch(/payroll/);
    expect(notDelegableReason(p("PATCH", "/api/hr/employees/3"))).toMatch(/payroll/);
    expect(notDelegableReason(p("POST", "/api/hr/penalties"))).toMatch(/payroll/);
    expect(notDelegableReason(p("POST", "/api/scm/acc-events/commission/close"))).toMatch(/payroll/);
    expect(notDelegableReason(p("POST", "/api/hr/pay-rules"))).toMatch(/payroll/);
    expect(notDelegableReason(p("POST", "/api/assr/12/approve", { attach: { kind: "purchase_order", id: "1" } }))).toMatch(/PDF/);
    expect(notDelegableReason(p("POST", "/api/assr/12/approve", { upload: { name: "zztest.pdf" } }))).toMatch(/attachments/);
    expect(notDelegableReason(p("POST", "/api/nowhere/zztest"))).toMatch(/not a change the AI Connector knows/);
    expect(notDelegableReason(null)).not.toBe("");
    expect(notDelegableReason(p("POST", "/api/assr/12/approve"))).toBe("");
  });
});

const view = (over: Partial<ApprovalView> = {}): ApprovalView => ({
  id: "mcpx_1",
  state: "waiting",
  title: "Approve ZZTEST case 12 (RM 1,200.00)",
  module: "service-cases",
  tier: "high",
  company: "HOUZS",
  pairs: [
    { field: "remark", before: "ZZTEST was", after: "ZZTEST ok" },
    { field: "unit_cost", before: "40", after: "50" },
    { field: "bank_account_no", before: "1234", after: "5678" },
  ],
  lines: ["Company: HOUZS"],
  createdAt: "",
  expiresAt: "",
  decidedAt: "",
  result: "",
  ...over,
});
const SEES_ALL: MoneySight = { finance: true, productCost: true, pay: true, priceRules: true };
const SEES_NONE: MoneySight = { finance: false, productCost: false, pay: false, priceRules: false };

describe("what the stand-in sees: the owner's change through their own access", () => {
  it("blocked (no permission for the module): the title, owner and reason only, no values", () => {
    const v = viewForDelegate(view(), 'the permission "Approve service cost" (Service Cases)', SEES_ALL);
    expect(v.pairs).toEqual([]);
    expect(v.lines).toEqual([]);
    expect(v.valuesHidden).toBe(true);
    expect(v.blocked).toMatch(/Approve service cost/);
    expect(v.title).toBe(`Approve ZZTEST case 12 (${HIDDEN_VALUE})`);
  });

  it("no price / cost access: those values read hidden (no access); bank account is never shown, to anyone", () => {
    const v = viewForDelegate(view(), "", SEES_NONE);
    expect(v.pairs).toEqual([
      { field: "remark", before: "ZZTEST was", after: "ZZTEST ok" },
      { field: "unit_cost", before: HIDDEN_VALUE, after: HIDDEN_VALUE },
    ]);
    expect(v.title).toContain(HIDDEN_VALUE);
    expect(v.lines).toEqual(["Company: HOUZS"]);
    const noted = view({ lines: ["Company: HOUZS (what it holds now could not be read: check it in the ERP before you approve)", "Changes line SOFA-1: unit_cost_sen 5000", "- bank_account_no: 1234", "Was RM 12.00"] });
    expect(viewForDelegate(noted, "", SEES_NONE).lines).toEqual([noted.lines[0], HIDDEN_VALUE, `- bank_account_no: ${HIDDEN_VALUE}`, `Was ${HIDDEN_VALUE}`, HIDDEN_LINE]);
    expect(viewForDelegate(noted, "", SEES_ALL).lines).toEqual([noted.lines[0], noted.lines[1], `- bank_account_no: ${HIDDEN_VALUE}`, noted.lines[3], HIDDEN_LINE]);
    expect(viewForDelegate(noted, "", SEES_ALL).valuesHidden).toBe(true);
    const nested = viewForDelegate(view({ pairs: [{ field: "cashier", before: "(new record)", after: JSON.stringify({ name: "ZZTEST", pin: "1234", bank: { account_number: "9" } }) }, { field: "pin", before: "", after: "1234" }] }), "", SEES_ALL);
    expect(nested.pairs).toEqual([{ field: "cashier", before: "(new record)", after: '{"name":"ZZTEST"}' }]);
    const all = viewForDelegate(view(), "", SEES_ALL);
    expect(all.pairs.map((p) => p.field)).toEqual(["remark", "unit_cost"]);
    expect(all.pairs[1].after).toBe("50");
  });

  it("hides one value on a line and keeps its neighbours; ordinary words and the module line stay", () => {
    const see = (line: string) => viewForDelegate(view({ lines: [line] }), "", SEES_NONE).lines;
    expect(see("Record #5: doc: ZZ-1; amount_sen: 5000; status: OPEN")).toEqual([`Record #5: doc: ZZ-1; amount_sen: ${HIDDEN_VALUE}; status: OPEN`, HIDDEN_LINE]);
    expect(see("- reason: basic salary is 4200")).toEqual([`- reason: ${HIDDEN_VALUE}`, HIDDEN_LINE]);
    expect(see("Paid MYR 1,200.50 today")).toEqual([`Paid ${HIDDEN_VALUE} today`, HIDDEN_LINE]);
    for (const same of ["Module: Accounting (bank, cost); risk: high (money, 2 checks)", "- reason: the cost was agreed", "| status: OPEN; qty: 3", 'x: "a; b"; y: ok']) expect(see(same), same).toEqual([same]);
  });

  it("the permission is the stand-in's own, as they are now", () => {
    const payload = { method: "POST", path: "/api/assr/12/approve" };
    expect(permissionGap(user(ME, ["service_cases.approve"]), payload)).toBe("");
    expect(permissionGap(user(ME, []), payload)).toMatch(/Approve service cost/);
  });

  it("lists only owners who handed over to me, waiting and handed-over kinds; one hop", async () => {
    const db = fakeDb();
    await handedOver(db);
    db.actions.push(action("mcpx_a", ASSR()), action("mcpx_pv", ASSR({ path: "/api/scm/payment-vouchers/9/approve" })), action("mcpx_old", ASSR(), { expires_at: iso(NOW - 1) }), action("mcpx_other", ASSR(), { user_id: 99 }));
    const items = await delegatedWaiting(asDb(db), user(ME, ["service_cases.approve"]), SEES_NONE, async () => "ZZTEST Owner", NOW);
    expect(items.map((i) => i.id)).toEqual(["mcpx_a"]);
    expect(items[0]).toMatchObject({ forOwner: { id: OWNER, name: "ZZTEST Owner" }, blocked: "" });
    expect(await delegatedWaiting(asDb(db), user(99, ["*"]), SEES_ALL, async () => "", NOW)).toEqual([]);
  });
});

describe("the stand-in's Approve / Reject", () => {
  function deps(db: FakeDb) {
    const calls: string[] = [];
    const d: DecideDeps = {
      db: asDb(db),
      take: async (ownerId, id, outcome) => {
        calls.push(`take ${ownerId} ${id} ${outcome}`);
        return { id, kind: "route", payload: {}, summary: "", tokenId: "mcpt_zz" } as PendingAction;
      },
      run: async (row, ownerId) => {
        calls.push(`run ${row.id} for ${ownerId}`);
        return { ok: true, status: 200, text: "Done." };
      },
      audit: auditFn,
    };
    return { d, calls };
  }

  it("approve: re-checks the hand-over and the permission before taking, runs for the owner, records both people", async () => {
    const db = fakeDb();
    await handedOver(db);
    db.actions.push(action("mcpx_a", ASSR()));
    const { d, calls } = deps(db);
    expect(await decideAsDelegate(d, user(ME, []), "mcpx_a", "approve", NOW)).toMatchObject({ ok: false, status: 403 });
    expect(calls).toEqual([]);
    const o = await decideAsDelegate(d, user(ME, ["service_cases.approve"]), "mcpx_a", "approve", NOW);
    expect(o.ok).toBe(true);
    expect(calls).toEqual([`take ${OWNER} mcpx_a approved`, `run mcpx_a for ${OWNER}`]);
    expect(db.decisions[0]).toMatchObject({ owner_id: OWNER, delegate_id: ME, decision: "approve", ok: true });
  });

  it("a 409 (stale or a field the stand-in can't see) says so and to ask the person", async () => {
    const db = fakeDb();
    await handedOver(db);
    db.actions.push(action("mcpx_a", ASSR()));
    const { d } = deps(db);
    d.run = async () => ({ ok: false, status: 409, text: "The record changed since it was proposed." });
    const o = await decideAsDelegate(d, user(ME, ["service_cases.approve"]), "mcpx_a", "approve", NOW);
    expect(o).toMatchObject({ ok: false, status: 409 });
    expect(o.text).toMatch(/can't see some of its fields.*ask the person/);
    expect(db.decisions[0]).toMatchObject({ ok: false });
  });

  it("the owner's Stop takes effect at once; a lapsed hand-over stops by itself", async () => {
    const db = fakeDb();
    const h = await handedOver(db, "2026-12-17");
    db.actions.push(action("mcpx_a", ASSR(), { expires_at: iso(NOW + 48 * 3600_000) }));
    const { d, calls } = deps(db);
    expect((await decideAsDelegate(d, user(ME, ["*"]), "mcpx_a", "reject", Date.parse("2026-12-17T17:00:00Z"))).status).toBe(403);
    await stopDelegation({ db: asDb(db), audit: auditFn }, OWNER, h.id, NOW);
    expect((await decideAsDelegate(d, user(ME, ["*"]), "mcpx_a", "approve", NOW)).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("never handed over: a payment voucher waits for the owner even with every permission; own item and someone else's refused", async () => {
    const db = fakeDb();
    await handedOver(db);
    db.actions.push(action("mcpx_pv", ASSR({ path: "/api/scm/payment-vouchers/9/approve" })), action("mcpx_mine", ASSR(), { user_id: ME }), action("mcpx_x", ASSR(), { user_id: 99 }));
    const { d, calls } = deps(db);
    expect(await decideAsDelegate(d, user(ME, ["*"]), "mcpx_pv", "approve", NOW)).toMatchObject({ ok: false, status: 403 });
    expect((await decideAsDelegate(d, user(ME, ["*"]), "mcpx_mine", "approve", NOW)).status).toBe(400);
    expect((await decideAsDelegate(d, user(ME, ["*"]), "mcpx_x", "approve", NOW)).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("an Undo row is never decided by a stand-in, approve or reject, and is not listed for them", async () => {
    const db = fakeDb();
    await handedOver(db);
    db.actions.push(action("mcpx_undo", ASSR(), { token_id: "erp-undo" }));
    const { d, calls } = deps(db);
    for (const dec of ["approve", "reject"] as const) expect(await decideAsDelegate(d, user(ME, ["*"]), "mcpx_undo", dec, NOW)).toMatchObject({ ok: false, status: 403 });
    expect(calls).toEqual([]);
    expect(await delegatedWaiting(asDb(db), user(ME, ["*"]), SEES_ALL, async () => "", NOW)).toEqual([]);
  });

  it("reject needs no permission, takes once and audits both people", async () => {
    const db = fakeDb();
    await handedOver(db);
    db.actions.push(action("mcpx_a", ASSR()));
    const { d, calls } = deps(db);
    expect((await decideAsDelegate(d, user(ME, []), "mcpx_a", "reject", NOW)).ok).toBe(true);
    expect(calls).toEqual([`take ${OWNER} mcpx_a rejected`]);
    expect(audits.at(-1)).toMatchObject({ action: "ai_connector.write_rejected", meta: { approvedFor: OWNER, approvedBy: ME } });
  });
});
