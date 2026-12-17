import { describe, expect, it } from "vitest";
import { alertText, daysLate, enabledSet, fingerprint, freshForPerson, mytDay, overflowText, parseSwitchInput, roomToday, routeAlerts, sentKey, switchesFrom, type AlertItem } from "./mcp-alerts";
import { inCompany, dollarParams, arCutoff } from "./mcp-alerts-store";

const item = (o: Partial<AlertItem> = {}): AlertItem => ({ type: "so_overdue", id: "ZZTEST-SO-1", companyId: 1, ref: "ZZTEST-SO-1", status: "CONFIRMED@2026-12-01", party: "ZZTEST Customer", days: 5, detail: "Delivery date 2026-12-01", api: "/api/scm/mfg-sales-orders/ZZTEST-SO-1", page: "/scm/sales-orders/ZZTEST-SO-1", to: [7], ...o });

describe("routing", () => {
  it("drops types switched off and types the person turned off, and never routes twice", () => {
    const items = [item(), item({ type: "po_late", id: "P1", to: [7, 8] }), item({ id: "ZZTEST-SO-1", to: [7, 7] })];
    const r = routeAlerts(items, new Set(["so_overdue", "po_late"]), new Map([[8, new Set(["po_late" as const])]]));
    expect([...r.keys()]).toEqual([7]);
    expect(r.get(7)?.map((i) => i.id)).toEqual(["ZZTEST-SO-1", "P1"]);
    expect(routeAlerts(items, new Set(["po_late"]), new Map()).get(7)?.map((i) => i.type)).toEqual(["po_late"]);
  });

  it("ignores missing or bad user ids", () => {
    expect(routeAlerts([item({ to: [0, -1, Number.NaN] })], new Set(["so_overdue"]), new Map()).size).toBe(0);
  });
});

describe("dedupe and cap", () => {
  it("skips a document already alerted with the same status and alerts again when the status changes", () => {
    const a = item();
    const b = item({ id: "ZZTEST-SO-2", ref: "ZZTEST-SO-2", days: 9 });
    const last = new Map([[sentKey(7, a), fingerprint(a)]]);
    expect(freshForPerson(7, [a, b], last)).toEqual({ fresh: [b], duplicate: 1 });
    const moved = { ...a, status: "IN_PRODUCTION@2026-12-01" };
    expect(freshForPerson(7, [moved], last).fresh).toEqual([moved]);
  });

  it("sorts most late first and caps at ten a day", () => {
    const { fresh } = freshForPerson(7, [item({ id: "a", ref: "a", days: 1 }), item({ id: "b", ref: "b", days: 4 })], new Map());
    expect(fresh.map((x) => x.id)).toEqual(["b", "a"]);
    expect(roomToday(0)).toBe(10);
    expect(roomToday(8)).toBe(2);
    expect(roomToday(12)).toBe(0);
  });
});

describe("texts", () => {
  it("never carries money and links into the ERP", () => {
    const t = alertText(item(), "https://erp.example");
    expect(t.title).toBe("Sales order ZZTEST-SO-1 is 5 days past the delivery date");
    expect(t.body).toContain("Open: https://erp.example/scm/sales-orders/ZZTEST-SO-1");
    expect(t.body).not.toMatch(/RM|sen/);
    expect(alertText(item({ type: "svc_overdue", ref: "ZZ-1", days: 1 }), "o").title).toBe("Service case ZZ-1 is 1 day past its deadline");
    expect(overflowText(3).title).toBe("3 more alerts wait for tomorrow");
  });
});

describe("switches and input", () => {
  it("reads stored rows, anything missing or odd is off", () => {
    const sw = switchesFrom([{ alert_type: "po_late", on: true }, { alert_type: "so_overdue", on: "t" }, { alert_type: "nope", on: true }, { alert_type: "ar_unpaid", on: "yes" }]);
    expect(sw).toEqual({ so_overdue: true, po_late: true, ar_unpaid: false, svc_overdue: false });
    expect([...enabledSet(sw)]).toEqual(["so_overdue", "po_late"]);
  });

  it("checks a PUT body", () => {
    expect(parseSwitchInput({ type: "po_late", on: false })).toEqual({ ok: true, type: "po_late", on: false });
    expect(parseSwitchInput({ type: "x", on: true }).ok).toBe(false);
    expect(parseSwitchInput({ type: "po_late", on: "yes" }).ok).toBe(false);
    expect(parseSwitchInput(null).ok).toBe(false);
  });
});

describe("time and company", () => {
  it("uses Malaysia time", () => {
    expect(mytDay(Date.parse("2026-12-16T23:30:00Z"))).toEqual({ day: "2026-12-17", hour: 7 });
    expect(daysLate("2026-12-10", "2026-12-17")).toBe(7);
    expect(daysLate("2026-12-20", "2026-12-17")).toBe(0);
    expect(daysLate("", "2026-12-17")).toBe(0);
    expect(arCutoff("2026-12-31")).toBe("2026-12-01");
  });

  it("a person with grants sees only those companies; no grant at all means every company", () => {
    const g = new Map([[7, new Set([1])]]);
    expect(inCompany(g, 7, 1)).toBe(true);
    expect(inCompany(g, 7, 2)).toBe(false);
    expect(inCompany(g, 8, 2)).toBe(true);
  });

  it("numbers placeholders for a plain Postgres read", () => {
    expect(dollarParams("a = ? AND b IN (?, ?)")).toBe("a = $1 AND b IN ($2, $3)");
  });
});
