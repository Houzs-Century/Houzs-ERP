import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { fakeSb } from "./fake-postgrest";
import { ownDeliveryIds, ownMoneyOverview, seesOwnMoneyOnly } from "./own-money";
import { serveSwr } from "./kv-swr";
import type { CompanyScopeCtx } from "./companyScope";

const driver = { id: 7, position_name: "Driver", permissions_set: new Set(["scm.transportation"]) };
const storekeeper = { id: 8, position_name: "Storekeeper", permissions_set: new Set<string>() };

const body = () => ({
  doNotClosed: { count: 2, amountSen: 900, over30: 1, over30Sen: 400 },
  weeks: [{ doCount: 2, doAmountSen: 900 }],
  period: {
    doCount: 2,
    doAmountSen: 900,
    byRegion: [{ region: "North", orders: 1, amountSen: 800 }, { region: "South", orders: 3, amountSen: 100 }],
    byCategory: [], byLorry: [], lorryDayList: [],
    doList: [{ id: "do-mine", amountSen: 100 }, { id: "do-other", amountSen: 800 }],
  },
});

describe("money a driver, helper or storekeeper sees", () => {
  it("applies to the crew positions only", () => {
    expect(seesOwnMoneyOnly(driver)).toBe(true);
    expect(seesOwnMoneyOnly(storekeeper)).toBe(true);
    expect(seesOwnMoneyOnly({ id: 1, position_name: "Driver", permissions_set: new Set(["*"]) })).toBe(false);
    expect(seesOwnMoneyOnly({ id: 2, position_name: "Finance Manager", permissions_set: new Set<string>() })).toBe(false);
  });

  it("leaves every total out and keeps the amount on an own delivery only", () => {
    const out = ownMoneyOverview(body(), new Set(["do-mine"]));
    expect(out.moneyScope).toBe("own");
    expect(out.doNotClosed).toEqual({ count: 2, over30: 1 });
    expect(out.weeks).toEqual([{ doCount: 2 }]);
    expect(out.period.doList).toEqual([{ id: "do-mine", amountSen: 100 }, { id: "do-other" }]);
    expect(out.period.byRegion).toEqual([{ region: "South", orders: 3 }, { region: "North", orders: 1 }]);
    expect(JSON.stringify(out)).not.toContain("800");
  });

  it("ranks no list by amount, and keeps own lorries first", () => {
    const b = body();
    const full = {
      ...b,
      period: {
        ...b.period,
        byLorry: [{ lorry: "OUT1", internal: false, trips: 9 }, { lorry: "OWN1", internal: true, trips: 1 }],
        lorryDayList: [{ date: "2026-01-02", lorry: "B", amountSen: 9 }, { date: "2026-01-02", lorry: "A", amountSen: 1 }],
        categoryByRegion: { North: { byCategory: [{ category: "Sofa", orders: 1, amountSen: 9 }, { category: "Mattress", orders: 1, amountSen: 1 }] } },
      },
    };
    const out = ownMoneyOverview(full, new Set()).period;
    expect(out.byLorry.map((l) => l.lorry)).toEqual(["OWN1", "OUT1"]);
    expect(out.lorryDayList.map((l) => l.lorry)).toEqual(["A", "B"]);
    expect(out.categoryByRegion.North.byCategory.map((x) => x.category)).toEqual(["Mattress", "Sofa"]);
  });

  it("owns a delivery the crew or a lorry run names, or the storekeeper's warehouse ships", async () => {
    const sb = fakeSb({
      drivers: [{ id: "drv-7", user_id: 7 }],
      helpers: [{ id: "hlp-8", user_id: 8, warehouse_id: "wh-1" }],
      lorries: [],
      delivery_orders: [{ id: "a", company_id: 1, warehouse_id: "wh-2" }, { id: "b", company_id: 1, warehouse_id: "wh-1" }, { id: "c", company_id: 1, warehouse_id: "wh-2" }],
      delivery_order_crew: [{ id: "1", company_id: 1, do_id: "a", driver_1_id: "drv-7" }],
      trip_stops: [{ id: "1", company_id: 1, do_id: "c", trip_id: "t1" }],
      trips: [{ id: "t1", company_id: 1, driver_id: "drv-7", status: "PLANNED" }],
    });
    const c = { get: () => undefined } as unknown as CompanyScopeCtx;
    expect([...(await ownDeliveryIds(sb, c, driver, ["a", "b", "c"]))].sort()).toEqual(["a", "c"]);
    expect([...(await ownDeliveryIds(sb, c, storekeeper, ["a", "b", "c"]))]).toEqual(["b"]);
  });

  it("owns nothing when the lookup fails", async () => {
    const sb = { from: () => { throw new Error("down"); } };
    expect((await ownDeliveryIds(sb, { get: () => undefined } as unknown as CompanyScopeCtx, driver, ["a"])).size).toBe(0);
  });

  it("a cached copy is cut to each reader and stays whole in the cache", async () => {
    const store = new Map<string, string>();
    const KV = { get: async (k: string, t?: string) => { const v = store.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, put: async (k: string, v: string) => { store.set(k, v); }, delete: async (k: string) => { store.delete(k); } };
    let builds = 0;
    const app = new Hono();
    app.get("/:who", (c) => {
      (c as unknown as { set(k: string, v: unknown): void }).set("companyId", 1);
      return serveSwr(c, {
        family: "t", parts: [], softSeconds: 60, hardSeconds: 120,
        shape: c.req.param("who") === "crew" ? async (b) => ownMoneyOverview(b as ReturnType<typeof body>, new Set()) : null,
        build: async () => { builds += 1; return { ok: true as const, body: body() }; },
      });
    });
    const get = async (who: string) => (await app.request(`/${who}`, {}, { SESSION_CACHE: KV, CACHE: KV })).json() as Promise<{ moneyScope?: string; period: { doAmountSen?: number } }>;
    expect((await get("crew")).period.doAmountSen).toBeUndefined();
    expect((await get("office")).period.doAmountSen).toBe(900);
    expect((await get("crew")).moneyScope).toBe("own");
    expect(builds).toBeGreaterThanOrEqual(1);
  });
});
