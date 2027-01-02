import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { fleetDayRoomHandler, fleetDaySummaryRouter, type FleetDayDispatch } from "./fleet-day-summary";
import { RoomReadFailed, type RoomFacts } from "../lib/lorry-room-reads";
import type { Env, Variables } from "../env";
import { DO_ARRIVED_STATES } from "../shared/do-shipped-states";
import { DO_DELIVERED_STATUSES } from "../../../../shared/src/lib/fleet-day/delivery-stop-status";
import type { PlanningOrder, FleetDayTrip } from "../../../../shared/src/lib/fleet-day/types";

const DAY = "2026-12-12";
const NOW = new Date("2026-12-12T02:00:00Z");

function boardRow(n: number, delivered: boolean): PlanningOrder {
  return {
    row_type: "so", so_doc_no: `SO-2612-${String(n).padStart(3, "0")}`, assr_id: null, ref: null, job_kind: null,
    debtor_code: null, debtor_name: `Customer ${n}`, phone: null, branding: null, status: "CONFIRMED",
    delivery_state: delivered ? "DELIVERED" : "PENDING_DELIVERY", delivery_state_override: null,
    delivery_message_status: null, disposal_request: null, dp_remark: null, balance_sen: 0, balance_sen_live: null,
    local_total_sen: 100_00, so_date: null, customer_delivery_date: DAY, amend_date_from_customer: null,
    amended_delivery_date: DAY, amend_reason: null, effective_delivery_date: DAY, processing_date: null, po_locked: null,
    days_left: 0, address: null, postcode: null, building_type: null, possession_date: null, house_type: null,
    replacement_disposal: null, referral: null, time_range: null, time_confirmed: null, arrival_at: null,
    departure_at: null, shipout_date: null, customer_delivered_date: null, eta_arriving_port: null,
    delivery_substatus: null, arrives_em_warehouse_date: null, em_delivery_status: null, consignment_no: null,
    vessel_voyage: null, etd_port_klang: null, bs_delivery_date: null, esb_remarks: null, bs_remarks: null, ctn: null,
    em_delivered_date: null, do_date: null, stock_status: "", stock_remark: "", is_main_ready: true, is_ship_ready: true,
    region: "KV", regions: ["KV"], warehouse_id: null, warehouse_code: null, warehouse_name: null,
    customer_state: "Selangor", customer_country: "Malaysia", delivered_qty: delivered ? 1 : 0, remaining_qty: delivered ? 0 : 1,
    crew: {
      driver: null, helper: null, lorry: null, driver_1_name: "Ali", driver_1_ic: null, driver_1_contact: null,
      driver_2_name: null, helper_1_name: null, helper_2_name: null, lorry_plate: "VXA 4401",
    },
    delivery_orders: [{ id: `do-${n}`, do_number: `DO-2612-${n}`, status: delivered ? "DELIVERED" : "DISPATCHED" }],
    trip_id: null, trip_no: null, trip_date: null, trip_stop_no: null,
  };
}

const TRIP: FleetDayTrip = {
  id: "trip-044", trip_no: "TRIP-2612-044", trip_date: DAY, status: "PLANNED", is_outsourced: false,
  total_distance_km: null, planned_depart_at: null, clock_in_at: null, clock_out_at: null,
  lorry: { id: "lorry-1", plate: "VXA4401" }, driver: { id: "drv-1", name: "Ali" }, helpers: [],
  warehouse: null, depot: null, total_revenue_sen: 0, total_drops: 0, total_delivered: 0, total_with_pod: 0, stops: [],
};

const BOARD = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => boardRow(n, n <= 4));

function fakeApp(overrides: Record<string, number> = {}) {
  const seen: string[] = [];
  const dispatch: FleetDayDispatch = async (_c, req) => {
    const url = new URL(req.url);
    const path = url.pathname.replace("/api/scm", "");
    seen.push(`${path}${url.search}`);
    if (overrides[path]) return new Response("{}", { status: overrides[path] });
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    if (path === "/delivery-planning") {
      const band = Number(url.searchParams.get("band"));
      return json({ orders: band === 1 ? BOARD : [], band: { band, page: 0, page_count: 1 } });
    }
    if (path === "/trips/day") return json({ date: DAY, configured: true, warehouses: [], trips: [TRIP] });
    if (path === "/drivers") return json({ drivers: [{ id: "drv-1", phone: "012", ic_number: null }] });
    if (path === "/lorries") return json({ lorries: [{ id: "lorry-1", plate: "VXA4401", is_internal: true, active: true }] });
    if (path === "/delivery-jobs/progress") return json({ progress: [] });
    return new Response("{}", { status: 404 });
  };
  return { router: fleetDaySummaryRouter(dispatch, () => NOW), dispatch, seen };
}

describe("GET /fleet-day/summary", () => {
  it("counts board orders assigned to the lorry with no trip stop, as the page does (TRIP-2612-044: 0 stops, 4/8 done)", async () => {
    const { router, seen } = fakeApp();
    const res = await router.request(`/summary?date=${DAY}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      stats: { lorries: number; drops: number; delivered: number };
      toArrangeCount: number;
      lateCount: number;
      unavailable: string[];
      lorries: Array<{ plate: string; tripNo: string | null; tripStatus: string | null; status: string; drops: number; delivered: number; progress: string; docs: Array<{ ref: string; status: string }> }>;
    };
    const lorry = body.lorries.find((l) => l.tripNo === "TRIP-2612-044")!;
    expect(lorry.tripStatus).toBe("PLANNED");
    expect(lorry.drops).toBe(8);
    expect(lorry.delivered).toBe(4);
    expect(lorry.progress).toBe("4/8");
    expect(lorry.status).toBe("ON_THE_WAY");
    expect(lorry.docs.filter((d) => d.status === "done").map((d) => d.ref)).toEqual(["SO-2612-001", "SO-2612-002", "SO-2612-003", "SO-2612-004"]);
    expect(body.stats).toMatchObject({ lorries: 1, drops: 8, delivered: 4 });
    expect(body.toArrangeCount).toBe(0);
    expect(body.lateCount).toBe(0);
    expect(body.unavailable).toEqual([]);
    expect(seen.filter((s) => s.startsWith("/delivery-planning")).sort()).toEqual([1, 2, 3, 4, 5].map((b) => `/delivery-planning?band=${b}&page=0`));
    expect(seen).toContain(`/trips/day?date=${DAY}`);
    expect(seen).toContain("/delivery-jobs/progress?since=2026-10-28");
  });

  it("passes a refused trips/day read through as the same refusal", async () => {
    const { router } = fakeApp({ "/trips/day": 403 });
    const res = await router.request(`/summary?date=${DAY}`);
    expect(res.status).toBe(403);
  });

  it("names an optional read that failed instead of failing the whole summary", async () => {
    const { router } = fakeApp({ "/drivers": 403 });
    const res = await router.request(`/summary?date=${DAY}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { unavailable: string[] }).unavailable).toEqual(["drivers"]);
  });

  it("rejects a malformed date", async () => {
    const { router } = fakeApp();
    expect((await router.request("/summary?date=12-12-2026")).status).toBe(400);
  });

  it("reads a delivered DO the same way the backend does", () => {
    expect([...DO_DELIVERED_STATUSES]).toEqual([...DO_ARRIVED_STATES]);
  });
});

describe("GET /fleet-day/room", () => {
  const roomApp = (overrides: Record<string, number>, facts: Partial<RoomFacts>, allowed: number[]) => {
    const app = new Hono<{ Bindings: Env; Variables: Variables }>();
    app.use("*", async (c, next) => {
      c.set("companies", [{ id: 1, code: "HOUZS", name: "Houzs" }, { id: 2, code: "2990", name: "2990" }]);
      c.set("allowedCompanyIds", allowed);
      await next();
    });
    app.get("/room", fleetDayRoomHandler(fakeApp(overrides).dispatch, () => NOW, {
      goods: async (_c, orders) => new Map(orders.map((o) => [`do:${o.delivery_orders[0]!.id}` as const, [{ category: "SOFA", qty: 1 }]])),
      offRoad: async () => new Set<string>(),
      ...facts,
    }));
    return app;
  };

  it("gives the lorry the board's orders of the day, and says when companies are hidden", async () => {
    const res = await roomApp({}, {}, [1]).request(`/room?date=${DAY}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ date: DAY, someCompaniesHidden: true, lorries: [{ lorryId: "lorry-1", sets: 8, stops: 8, maxSets: 10, maxStops: 6 }] });
    expect(((await (await roomApp({}, {}, [1, 2]).request(`/room?date=${DAY}`)).json()) as { someCompaniesHidden: boolean }).someCompaniesHidden).toBe(false);
  });

  it("fails instead of showing room it could not work out", async () => {
    expect((await roomApp({ "/lorries": 500 }, {}, [1]).request(`/room?date=${DAY}`)).status).toBe(502);
    expect((await roomApp({}, { goods: async () => { throw new RoomReadFailed("x"); } }, [1]).request(`/room?date=${DAY}`)).status).toBe(500);
    expect((await roomApp({}, {}, [1]).request("/room?date=2-1-2027")).status).toBe(400);
  });
});
