import { describe, expect, test } from "vitest";
import { assrBoardLegs, assrBoardUnionSql, assrCaseClosed, assrLegBoardState, assrLegDoneSql, assrLegOpen, type AssrBoardCase, type AssrBoardLeg } from "../src/scm/lib/assr-board-scope";
import { closeStampsCleared } from "../src/services/assr";

/* Owner 2026-10-26: a Service Case's own-team leg is a REQUEST until Logistics
   confirms it. Service keys Own team + a date -> Pending Schedule; Logistics sets
   the date on the board (sched_* column) -> Pending Delivery, shown back on the
   case. Supplier legs never reach the board, and a leg the case has moved past
   (already picked up) is done, not left in Pending Delivery. */
const blank: AssrBoardCase = {
  stage: null, supplier_pickup_at: null, items_ready_at: null,
  pickup_by: null, pickup_pic: null, customer_pickup_at: null, actual_pickup_at: null, sched_pickup_date: null,
  inspection_by: null, inspection_visit_at: null, sched_inspection_date: null,
  delivery_by: null, do_date: null, sched_delivery_date: null,
};

describe("Service Case legs on Delivery Planning", () => {
  test("the union reads open cases at the pickup / delivery stages even with no date", () => {
    const sql = assrBoardUnionSql({ get: () => undefined } as never, "2026-07-28");
    expect(sql).toContain("assr_cases.stage IN ('pending_supplier_pickup', 'pending_delivery_service')");
    expect(sql).toContain("sched_delivery_date AS sched_delivery_date");
  });

  test("Own team + Service's date = Pending Schedule; Logistics' date = Pending Delivery", () => {
    const own = { ...blank, stage: "pending_delivery_service", delivery_by: "own", do_date: "2026-10-26" };
    expect(assrBoardLegs(own, false)).toEqual([{ jobKind: "delivery", requested: "2026-10-26", confirmed: null, state: "PENDING_SCHEDULE" }]);
    expect(assrBoardLegs({ ...own, sched_delivery_date: "2026-10-28" }, false)[0]).toMatchObject({ confirmed: "2026-10-28", state: "PENDING_DELIVERY" });
    expect(assrBoardLegs({ ...blank, stage: "pending_supplier_pickup", pickup_by: "customer" }, false))
      .toEqual([{ jobKind: "customer_pickup", requested: null, confirmed: null, state: "PENDING_SCHEDULE" }]);
  });

  test("a supplier delivery leg stays off the board", () => {
    expect(assrBoardLegs({ ...blank, stage: "pending_delivery_service", delivery_by: "supplier", do_date: "2026-10-26" }, false)).toEqual([]);
    expect(assrBoardLegs({ ...blank, stage: "pending_supplier_pickup", pickup_by: "supplier" }, false)).toEqual([]);
  });

  test("a delivery-stage case with no method chosen surfaces as Pending Schedule (owner 2026-12-09)", () => {
    // ~6 of 43 delivery cases used to vanish: delivery_by null + no date dropped the leg.
    expect(assrBoardLegs({ ...blank, stage: "pending_delivery_service" }, false))
      .toEqual([{ jobKind: "delivery", requested: null, confirmed: null, state: "PENDING_SCHEDULE" }]);
    // still gated on the delivery stage: a blank method at another stage with no date stays off.
    expect(assrBoardLegs({ ...blank, stage: "pending_solution" }, false)).toEqual([]);
  });

  test("a pickup the case has moved past is Delivered, not Pending Delivery", () => {
    // At the delivery stage with the pickup done but no method/date chosen, G1 also
    // surfaces the delivery leg as Pending Schedule (owner 2026-12-09); the pickup stays Delivered.
    const moved = { ...blank, stage: "pending_delivery_service", pickup_by: "customer", customer_pickup_at: "2026-10-13" };
    expect(assrBoardLegs(moved, false)).toEqual([
      { jobKind: "customer_pickup", requested: "2026-10-13", confirmed: null, state: "DELIVERED" },
      { jobKind: "delivery", requested: null, confirmed: null, state: "PENDING_SCHEDULE" },
    ]);
    expect(assrBoardLegs({ ...blank, stage: "pending_supplier_pickup", pickup_by: "customer", customer_pickup_at: "2026-10-20", actual_pickup_at: "2026-10-20" }, false)[0].state).toBe("DELIVERED");
  });

  test("a closed case's dated legs are Delivered", () => {
    expect(assrBoardLegs({ ...blank, stage: "completed", delivery_by: "own", do_date: "2026-10-01" }, true)[0].state).toBe("DELIVERED");
  });
});

/* G4 (owner 2026-12-08): 24 of 31 Item-Ready cases parked invisibly because the
   factory-trip dates (supplier_pickup_at = sent, items_ready_at = back) live
   off-system. A case AT the Item-Ready stage with NEITHER date surfaces as a
   display-only needs-a-date row — PENDING_SCHEDULE, so it counts in the per-tab
   Pending-Date figure like a delivery leg with no date (#6399) — while one that
   has EITHER date (the round-trip is on the ERP) does not. */
describe("assrBoardLegs — a parked Item-Ready case surfaces as needs-a-date (G4)", () => {
  const parked = { ...blank, stage: "pending_item_ready" };

  test("no sent-to-supplier and no item-returned date → one item_ready Pending-Schedule leg", () => {
    expect(assrBoardLegs(parked, false)).toEqual([
      { jobKind: "item_ready", requested: null, confirmed: null, state: "PENDING_SCHEDULE" },
    ]);
  });

  test("a sent-to-supplier date means the round-trip is tracked → no item_ready row", () => {
    expect(assrBoardLegs({ ...parked, supplier_pickup_at: "2026-12-01" }, false)).toEqual([]);
  });

  test("an item-returned date likewise → no item_ready row", () => {
    expect(assrBoardLegs({ ...parked, items_ready_at: "2026-12-05" }, false)).toEqual([]);
  });

  test("a closed Item-Ready case never gets the needs-a-date row", () => {
    expect(assrBoardLegs(parked, true)).toEqual([]);
  });

  test("the needs-a-date leg has no date, so it stays Pending Schedule, never Overdue", () => {
    const [leg] = assrBoardLegs(parked, false);
    expect(assrLegBoardState(leg, null)).toBe("PENDING_SCHEDULE");
  });

  test("the board union reads a parked Item-Ready case even though it has no date", () => {
    const sql = assrBoardUnionSql({ get: () => undefined } as never, "2026-07-28");
    expect(sql).toContain("assr_cases.stage = 'pending_item_ready' AND assr_cases.supplier_pickup_at IS NULL AND assr_cases.items_ready_at IS NULL");
    expect(sql).toContain("supplier_pickup_at AS supplier_pickup_at");
    expect(sql).toContain("items_ready_at AS items_ready_at");
  });
});

/* 2026-10-26: 56 old cases with status "Closed" but no closed_at stamp showed as
   pending deliveries once the confirmed date was read. */
/* Owner 2026-12-08: a Service-Case leg whose scheduled date has passed must turn
   OVERDUE (red), like a Sales Order. Before this, ASSR legs only ever reached
   PENDING_DELIVERY / PENDING_SCHEDULE / DELIVERED, so 22 of 43 stuck delivery
   cases sat silently "Pending Delivery" with the date long gone. daysLeft is
   daysBetween(today, confirmed ?? requested): negative = the date has passed. */
describe("assrLegBoardState — a passed date turns a live leg Overdue", () => {
  const pendingDelivery: AssrBoardLeg = { jobKind: "delivery", requested: "2026-12-01", confirmed: "2026-12-05", state: "PENDING_DELIVERY" };
  const pendingSchedule: AssrBoardLeg = { jobKind: "delivery", requested: "2026-12-01", confirmed: null, state: "PENDING_SCHEDULE" };

  test("a confirmed date in the past → OVERDUE", () => {
    expect(assrLegBoardState(pendingDelivery, -3)).toBe("OVERDUE");
  });

  test("a requested date in the past, never confirmed → OVERDUE (late, not just needing a date)", () => {
    expect(assrLegBoardState(pendingSchedule, -10)).toBe("OVERDUE");
  });

  test("today (daysLeft 0) or a future date is not overdue — it keeps its own state", () => {
    expect(assrLegBoardState(pendingDelivery, 0)).toBe("PENDING_DELIVERY");
    expect(assrLegBoardState(pendingDelivery, 4)).toBe("PENDING_DELIVERY");
    expect(assrLegBoardState(pendingSchedule, 2)).toBe("PENDING_SCHEDULE");
  });

  test("a leg with no date (daysLeft null) stays as-is — that is a needs-a-date leg, not an overdue one", () => {
    expect(assrLegBoardState({ ...pendingSchedule, requested: null }, null)).toBe("PENDING_SCHEDULE");
  });

  test("a done leg is never overdue, however old its date", () => {
    expect(assrLegBoardState({ jobKind: "delivery", requested: "2026-01-01", confirmed: "2026-01-01", state: "DELIVERED" }, -300)).toBe("DELIVERED");
  });
});

describe("assrCaseClosed", () => {
  const open = { closed_at: null, archived_at: null, stage: "pending_delivery_service", status: "Open" };
  test("a Closed status, a terminal stage or a stamp all close the case", () => {
    expect(assrCaseClosed(open)).toBe(false);
    expect(assrCaseClosed({ ...open, status: "Closed" })).toBe(true);
    expect(assrCaseClosed({ ...open, stage: "completed" })).toBe(true);
    expect(assrCaseClosed({ ...open, stage: "voided" })).toBe(true);
    expect(assrCaseClosed({ ...open, stage: null, closed_at: "2026-03-01" })).toBe(true);
  });

  test("a stale closed stamp on a working stage does not close the case (ASSR/2611-057)", () => {
    const sentBack = { ...open, status: "In Progress", closed_at: "2026-11-18T04:15:14.719Z" };
    expect(assrCaseClosed(sentBack)).toBe(false);
    const leg = { ...blank, stage: "pending_delivery_service", delivery_by: "own", do_date: "2026-11-27" };
    expect(assrBoardLegs(leg, assrCaseClosed(sentBack))).toEqual([{ jobKind: "delivery", requested: "2026-11-27", confirmed: null, state: "PENDING_SCHEDULE" }]);
    expect(assrLegOpen({ stage: "pending_delivery_service", actual_pickup_at: null, closed_at: sentBack.closed_at, status: "In Progress" }, "delivery")).toBe(true);
  });
});

describe("a crew POD on a Service Case leg stamps the leg's actual date", () => {
  test("each leg writes its own actual column, keeps an earlier date and clears the cancel stamp", () => {
    const delivery = assrLegDoneSql("delivery");
    expect(delivery).toContain("actual_delivery_at = COALESCE(actual_delivery_at, ?)");
    expect(delivery).toContain("delivery_cancelled_at = NULL");
    expect(delivery).not.toContain("pickup_status");
    expect(assrLegDoneSql("inspection")).toContain("actual_inspection_at = COALESCE(actual_inspection_at, ?)");
    expect(assrLegDoneSql("customer_pickup")).toContain("pickup_status = 'completed'");
  });

  test("a stamped leg shows Delivered on the board while the case stays at its stage", () => {
    const inspected = { ...blank, stage: "under_verification", inspection_by: "own", sched_inspection_date: "2026-12-07", actual_inspection_at: "2026-12-07" };
    expect(assrBoardLegs(inspected, false, "2026-12-07")[0].state).toBe("DELIVERED");
    const pickedUp = { ...blank, stage: "pending_supplier_pickup", pickup_by: "customer", sched_pickup_date: "2026-12-07", actual_pickup_at: "2026-12-07" };
    expect(assrBoardLegs(pickedUp, false, "2026-12-07")[0].state).toBe("DELIVERED");
  });
});

describe("closeStampsCleared", () => {
  test("leaving Completed / Voided for a working stage clears the closed stamps", () => {
    expect(closeStampsCleared("completed", "pending_delivery_service")).toBe(true);
    expect(closeStampsCleared("voided", "under_verification")).toBe(true);
    expect(closeStampsCleared("completed", "voided")).toBe(false);
    expect(closeStampsCleared("pending_solution", "completed")).toBe(false);
    expect(closeStampsCleared("pending_review", "pending_solution")).toBe(false);
  });
});
