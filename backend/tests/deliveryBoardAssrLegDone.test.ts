import { describe, expect, test } from "vitest";
import { synthExtraLegCase, type AssrExtraLegRow } from "../src/scm/lib/assr-extra-legs";
import { kickOffSubBoardReads } from "../src/scm/lib/delivery-planning-board-reads";
import { assrBoardLegs, assrBoardUnionSql, assrLegOpen, pickupLegDone, stampDone, type AssrBoardCase } from "../src/scm/lib/assr-board-scope";

/* Owner 2026-12-08: Service Case legs showed Delivered on Delivery Planning while the
   case was still waiting for that pickup, and pickups the case had already moved past
   stayed pending. */
const blank: AssrBoardCase = {
  stage: null, sub_status: null, pickup_by: null, pickup_pic: null, customer_pickup_at: null, actual_pickup_at: null, sched_pickup_date: null, pickup_cancelled_at: null,
  inspection_by: null, inspection_visit_at: null, sched_inspection_date: null, actual_inspection_at: null, inspection_cancelled_at: null,
  delivery_by: null, do_date: null, sched_delivery_date: null, actual_delivery_at: null, delivery_cancelled_at: null,
};
const today = "2026-12-08";

describe("a leg is Delivered only when its own completion happened", () => {
  test("an actual pickup date typed ahead of the trip keeps the leg pending", () => {
    const c = { ...blank, stage: "pending_supplier_pickup", sub_status: "pending_customer_pickup", customer_pickup_at: "2026-11-25",
      sched_pickup_date: "2026-12-09", actual_pickup_at: "2026-12-09", pickup_pic: "LOGISTIC" };
    expect(assrBoardLegs(c, false, today)).toEqual([{ jobKind: "customer_pickup", requested: "2026-11-25", confirmed: "2026-12-09", state: "PENDING_DELIVERY" }]);
    expect(assrBoardLegs(c, false, "2026-12-09")[0].state).toBe("DELIVERED");
    expect(assrLegOpen({ stage: c.stage, actual_pickup_at: c.actual_pickup_at, closed_at: null, status: "In Progress" }, "customer_pickup", today)).toBe(true);
  });

  test("a future delivery or inspection stamp is not done either", () => {
    const d = { ...blank, stage: "pending_delivery_service", delivery_by: "own", do_date: "2026-12-10", actual_delivery_at: "2026-12-10" };
    expect(assrBoardLegs(d, false, today)[0].state).toBe("PENDING_SCHEDULE");
    const i = { ...blank, stage: "under_verification", inspection_by: "own", sched_inspection_date: "2026-12-10", actual_inspection_at: "2026-12-10" };
    expect(assrBoardLegs(i, false, today)[0].state).toBe("PENDING_DELIVERY");
    expect(stampDone("2026-12-08", today)).toBe(true);
    expect(stampDone("2026-12-08T09:00:00Z", today)).toBe(true);
    expect(stampDone(null, today)).toBe(false);
    expect(stampDone("2026-12-09", "")).toBe(true);
  });

  test("a case moved on to Pending Supplier Pickup / Return has its customer pickup done", () => {
    const noDate = { ...blank, stage: "pending_supplier_pickup", sub_status: "pending_supplier_pickup", pickup_by: "customer" };
    expect(assrBoardLegs(noDate, false, today)).toEqual([]);
    const dated = { ...noDate, sched_pickup_date: "2026-11-28", pickup_pic: "LOGISTIC" };
    expect(assrBoardLegs(dated, false, today)).toEqual([{ jobKind: "customer_pickup", requested: null, confirmed: "2026-11-28", state: "DELIVERED" }]);
    expect(pickupLegDone({ stage: "pending_supplier_pickup", sub_status: "pending_supplier_return", actual_pickup_at: null }, today)).toBe(true);
    expect(pickupLegDone({ stage: "pending_supplier_pickup", sub_status: "pending_customer_pickup", actual_pickup_at: null }, today)).toBe(false);
  });

  test("a customer pickup still waiting stays in Pending Schedule with the case's date", () => {
    const waiting = { ...blank, stage: "pending_supplier_pickup", sub_status: "pending_customer_pickup", pickup_by: "customer", customer_pickup_at: "2026-12-08" };
    expect(assrBoardLegs(waiting, false, today)).toEqual([{ jobKind: "customer_pickup", requested: "2026-12-08", confirmed: null, state: "PENDING_SCHEDULE" }]);
  });

  test("a blank Pickup By with Logistic as PIC counts as own team whatever the letter case", () => {
    const c = { ...blank, stage: "pending_supplier_pickup", sub_status: "pending_customer_pickup", pickup_pic: "LOGISTIC" };
    expect(assrBoardLegs(c, false, today)).toEqual([{ jobKind: "customer_pickup", requested: null, confirmed: null, state: "PENDING_SCHEDULE" }]);
  });

  test("the board reads the Pickup / Return sub-step", () => {
    expect(assrBoardUnionSql({ get: () => undefined } as never, "2026-11-08")).toContain("assr_cases.sub_status    AS sub_status");
  });

  test("an extra trip is not finished by the case's own sub-step", () => {
    const extra = synthExtraLegCase({ leg_type: "customer_pickup", requested_date: "2026-12-10", sched_date: null, actual_date: null } as AssrExtraLegRow);
    expect(assrBoardLegs(extra, false, today)).toEqual([{ jobKind: "customer_pickup", requested: "2026-12-10", confirmed: null, state: "PENDING_SCHEDULE" }]);
  });

  test("the tab-count read carries the sub-step too, so counts match the rows", async () => {
    const seen: string[] = [];
    const c = { get: () => undefined, env: { DB: { prepare: (sql: string) => {
      seen.push(sql);
      const stmt = { bind: () => stmt, all: async () => ({ results: [] }) };
      return stmt;
    } } } };
    const sb = { from: () => { throw new Error("not read here"); } };
    await kickOffSubBoardReads(c as never, sb, "2026-11-08", false, null, today, false, null).assrCasesP;
    expect(seen.find((q) => q.includes("FROM (SELECT assr_cases.id"))).toMatch(/^SELECT assr_no, status, stage, sub_status,/);
  });

});
