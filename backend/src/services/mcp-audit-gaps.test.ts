import { describe, expect, it } from "vitest";
import { classifyPath, MCP_BLOCKED_PREFIXES, MCP_BLOCKED_REASONS } from "./mcp-access";
import { matchRoute, WRITE_CATALOG } from "./mcp-route-catalog";
import { bodyRefusal, droppedRows } from "./mcp-route-writes";
import { reviewRoute } from "./mcp-route-reviews";
import { normalizePosSettingsGroup } from "../scm/shared/pos-settings";
import type { AuthUser } from "./auth";

const route = (m: string, p: string) => {
  const hit = matchRoute(m, p);
  if (!hit) throw new Error(`no route ${m} ${p}`);
  return hit.route;
};

describe("audit of 405e09a34 (2026-12-17)", () => {
  it("a * route matches its real paths; the 2990 commission writes are never", () => {
    for (const m of ["POST", "PUT", "PATCH"]) expect(route(m, "/api/scm/hr/pos-2990/commission/config").tier, m).toBe("never");
    expect(route("PATCH", "/api/scm/hr/pos-2990/commission/profiles/7").path).toBe("/api/scm/hr/pos-2990/commission/*");
  });

  it("reads: the to-do list, the agents' pages and the error summary open; mailboxes, assistant chats and the 2990 proxy stay closed, each with its reason", () => {
    for (const p of ["/api/inbox", "/api/agents/status", "/api/agents/cs/brief", "/api/client-errors/summary"]) expect(classifyPath(p).ok, p).toBe(true);
    for (const p of ["/api/client-errors", "/api/mail-center/threads", "/api/assistant/conversations", "/api/assistant/conversations/1/messages", "/api/scm/hr/pos-2990/commission/config"]) expect(classifyPath(p).ok, p).toBe(false);
    for (const b of MCP_BLOCKED_PREFIXES) expect(MCP_BLOCKED_REASONS[b].length, b).toBeGreaterThan(5);
  });

  it("a Delivery Order created through the AI can confirm the address", () => {
    for (const p of ["/api/scm/delivery-orders-mfg/from-sos", "/api/scm/delivery-orders-mfg"]) {
      expect(bodyRefusal(route("POST", p), { asDraft: true, confirmAddress: true }), p).toBeNull();
    }
  });

  it("the forecast grids refuse a body that leaves out an existing month, account or supplier", () => {
    const f = route("PUT", "/api/scm/accounting/forecast");
    expect(f.tier).toBe("high");
    const before = { months: { "2026-01": { "4000": 1, "5000": 2 }, "2026-02": {} }, suppliers: { "2026-01": { "5000": { s1: 1 } } } };
    expect(droppedRows(f, before, { months: { "2026-01": { "4000": 9, "5000": 2 }, "2026-02": {}, "2026-03": {} } })).toBeNull();
    expect(droppedRows(f, before, { months: { "2026-01": { "4000": 9, "5000": 2 } } })).toMatch(/months\.2026-02/);
    expect(droppedRows(f, before, { months: { "2026-01": { "4000": 9 }, "2026-02": {} } })).toMatch(/months\.2026-01\.5000/);
    expect(droppedRows(f, before, { months: before.months, suppliers: { "2026-01": { "5000": {} } } })).toMatch(/suppliers\.2026-01\.5000\.s1/);
    expect(droppedRows(f, null, { months: {} })).toMatch(/could not be read/);
    const i = route("PUT", "/api/scm/accounting/reports/cash-flow-forecast/inputs");
    expect(droppedRows(i, { months: { "2026-01": { "1100": 5 } } }, { months: { "2026-01": {} } })).toMatch(/1100/);
    expect(droppedRows(i, { months: { "2026-01": { "1100": 5 } } }, { months: { "2026-01": { "1100": 0 } } }), "a 0 cell deletes the row").toMatch(/1100.*0 or empty figure removes the line/s);
    expect(droppedRows(i, { months: { "2026-01": { "1100": 5 } } }, { months: { "2026-01": { "1100": 7, "1200": 0 } } })).toBeNull();
  });

  it("opening accounts: an existing account code may not be left out; amounts may change", () => {
    const o = route("PUT", "/api/scm/accounting/opening/accounts");
    expect(o.tier).toBe("high");
    const before = { accounts: [{ code: "1000", drSen: 100, crSen: 0 }, { code: "2000", drSen: 0, crSen: 100 }] };
    expect(droppedRows(o, before, { lines: [{ code: "1000", drSen: 300, crSen: 0 }, { code: "2000", drSen: 0, crSen: 300 }] })).toBeNull();
    expect(droppedRows(o, before, { lines: [{ code: "1000", drSen: 300, crSen: 0 }] })).not.toBeNull();
  });

  it("POS settings: every current field is sent back (nothing resets to its default), the alert email stays, changes are shown (review of #6652)", async () => {
    const s = route("PUT", "/api/pos-admin/settings/general");
    expect(s.tier).toBe("high");
    const deps = { user: { id: 1 } as unknown as AuthUser, read: async () => ({ ok: false as const, status: 500, message: "unused", note: "unused" }) };
    const was = normalizePosSettingsGroup("general", { alert_email: "it@houzs.test", idle_logout_minutes: 10, void_rule: "SUPERVISOR_SAME_DAY", booth_brands: ["ZZTEST A", "ZZTEST B"] }) as unknown as Record<string, unknown>;
    const before = { settings: { general: was } };
    const run = (value: unknown) => reviewRoute(deps, s, { group: "general" }, { value }, before, null);
    const partial = await run({ idle_logout_minutes: 30 });
    expect(partial).toMatchObject({ ok: false });
    expect(!partial.ok && partial.why).toMatch(/every current field must be sent back.*alert_email/s);
    const methods = was.payment_methods as Record<string, boolean>;
    const oneMethod = Object.keys(methods)[0];
    const { [oneMethod]: _gone, ...fewer } = methods;
    expect(await run({ ...was, payment_methods: fewer })).toMatchObject({ ok: false, why: expect.stringContaining(`payment_methods.${oneMethod}`) });
    expect(await run({ ...was, alert_email: ["it@houzs.test"] }), "an array email would be dropped and reset").toMatchObject({ ok: false, why: expect.stringMatching(/alert email/) });
    expect(await run({ ...was, void_rule: 123 }), "a wrong-type value falls back to the default").toMatchObject({ ok: false, why: expect.stringMatching(/would not be stored as sent/) });
    expect(await run({ ...was, booth_brands: ["ZZTEST A"] }), "a shorter list removes entries").toMatchObject({ ok: false, why: expect.stringMatching(/removes entries from booth_brands/) });
    expect(await run({ ...was, alert_email: "zztest@outside.test" })).toMatchObject({ ok: false, why: expect.stringMatching(/alert email/) });
    const ok = await run({ ...was, idle_logout_minutes: 15 });
    expect(ok.ok && ok.lines.join("\n")).toMatch(/idle_logout_minutes: 10 -> 15/);
  });

  it("finance resync is normal and its reason says what it does, not money", () => {
    const r = route("POST", "/api/projects/1/finance/resync");
    expect(r.tier).toBe("normal");
    expect(r.reason).not.toMatch(/money/);
  });

  it("bodies are usable and tiers are as decided", () => {
    expect(bodyRefusal(route("POST", "/api/scm/payment-vouchers/1/reject"), { note: "ZZTEST wrong amount" })).toBeNull();
    expect(route("POST", "/api/scm/payment-vouchers/line-accounts").tier).toBe("normal");
    expect(bodyRefusal(route("POST", "/api/scm/payment-vouchers/line-accounts"), { payeeName: "ZZTEST", descriptions: ["ZZTEST line"] })).toBeNull();
    const tiers: Array<[string, string, string]> = [
      ["POST", "/api/scm/dead-stock/tags/DS1/condition", "normal"], ["POST", "/api/scm/dead-stock/tags/DS1/rack", "normal"], ["POST", "/api/scm/dead-stock/tags/printed", "normal"],
      ["POST", "/api/scm/dead-stock/tags/DS1/allocate", "high"], ["POST", "/api/scm/dead-stock/tags/DS1/release", "high"], ["POST", "/api/scm/dead-stock/tags/DS1/return-to-supplier", "high"], ["POST", "/api/scm/dead-stock/tags/DS1/value", "high"],
      ["POST", "/api/pos-admin/events/1/push", "high"], ["POST", "/api/projects/1/finance/resync", "normal"], ["POST", "/api/projects/1/sales-reports/resync", "normal"],
      ["POST", "/api/assr/resync-so/SO-1", "normal"], ["POST", "/api/assr/sync-delivery-orders", "normal"],
      ["PUT", "/api/pos-admin/events/1", "high"], ["POST", "/api/scm/delivery-zones/geoapify-plan", "never"], ["PATCH", "/api/meetings/rooms/1", "high"],
      ["POST", "/api/admin/health/autocount/so-pull", "never"], ["POST", "/api/scm/mfg-sales-orders/SO-1/items/1/tbc-update", "high"],
    ];
    for (const [m, p, t] of tiers) expect(route(m, p).tier, `${m} ${p}`).toBe(t);
    const agents = WRITE_CATALOG.filter((r) => r.path.startsWith("/api/agents"));
    expect(agents.length).toBeGreaterThan(10);
    for (const r of agents) expect(r.tier, `${r.method} ${r.path}`).toBe("never");
  });
});
