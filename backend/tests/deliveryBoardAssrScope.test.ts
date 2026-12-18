import { describe, expect, test } from "vitest";
import { assrBoardBandSql, assrBoardUnionSql, assrLegGuardSql, assrBoardLegs, assrLegOpen, assrPickupCrewBackfill, newAssrRunStatus, assrConfirmDateSql } from "../src/scm/lib/assr-board-scope";
import { assrCompanySql } from "../src/routes/assr";

/* THE DELIVERY PLANNING BOARD MUST NOT SHOW ANOTHER COMPANY'S SERVICE CASE.
   Owner ruling 2026-08-21 — 「这个也不可以啊」 — on being shown that the board's
   ASSR union listed cases from companies the caller holds no grant for while
   /api/assr hid those same cases.

   Why these tests exist in this shape. The predicate was missing for months
   because it lived inside a template literal in the middle of a 3,000-line
   request handler, where nothing could assert it and nobody re-read it. Pulling
   the two statements into their own module (scm/lib/assr-board-scope) makes the
   rule checkable without a database, a Worker, or a Hono request.

   What they pin, and what they deliberately do not:
     - The READ (the board union) and the WRITE guard (the schedule endpoint's
       open-case check) BOTH carry the company predicate. Scoping only the read
       would leave the half that consumes a lorry wide open.
     - The predicate is `assrCompanySql` ITSELF, compared by value against the
       helper — not a hand-written " AND company_id IN (...)" string. A literal
       here would be a THIRD copy of the rule, which is precisely the drift that
       made routes/search.ts and /api/assr answer the same rep differently.
     - The three-state sentinel survives: granted-nothing matches nothing,
       unresolved degrades to no predicate (a single-company install must not be
       blanked by a company context that never resolved).

   PROVEN against production 2026-08-21 (run 32467665635): every one of the 72
   board-eligible Service Cases resolves to a real company — `company_id` is
   `bigint NOT NULL` — so this predicate drops rows only from a caller who was
   never granted that company, never from everyone. */

const COMPANIES = [{ id: 1, code: "HOUZS" }, { id: 2, code: "2990" }];
// A fixed recent-closed cutoff (owner 2026-10-21): the board passes `today - 90d`;
// the exact value does not matter to the company-scope assertions below.
const SINCE = "2026-07-01";

/** Minimal context stand-in — the builders need only `.get`. */
function ctx(allowed: number[] | undefined, active?: number) {
  const store: Record<string, unknown> = {
    companies: COMPANIES,
    allowedCompanyIds: allowed,
    companyId: active,
  };
  return { get: (k: string) => store[k] } as never;
}

describe("Delivery Planning board — Service Case rows follow the caller's companies", () => {
  test("a HOUZS-only caller's board union asks only for HOUZS cases", () => {
    const sql = assrBoardUnionSql(ctx([1]), SINCE);
    expect(sql).toContain("FROM assr_cases");
    expect(sql).toContain(assrCompanySql(ctx([1])));
  });

  test("a 2990-only caller's board union asks only for 2990 cases", () => {
    expect(assrBoardUnionSql(ctx([2]), SINCE)).toContain(assrCompanySql(ctx([2])));
  });

  test("a both-company caller still gets the combined queue (widen, not isolate)", () => {
    const sql = assrBoardUnionSql(ctx([1, 2]), SINCE);
    expect(sql).toContain(assrCompanySql(ctx([1, 2])));
    // The whole point of a cross-company view module: a dispatcher granted both
    // sees both. A predicate that pinned the SWITCHER's active company would
    // pass the test above and break this one.
    expect(sql).toContain("1,2");
  });

  test("granted no company matches nothing; unresolved degrades to no predicate", () => {
    expect(assrBoardUnionSql(ctx([]), SINCE)).toContain(" AND 1=0");
    const unresolved = assrBoardUnionSql(ctx(undefined), SINCE);
    expect(unresolved).not.toContain("company_id IN");
    expect(unresolved).not.toContain("1=0");
  });

  test("the union keeps the OPEN-dated arm and ADDS a recent-closed arm", () => {
    // The company predicate must be ADDITIVE — and so must the done-work widening
    // (owner 2026-10-21: the Delivered tab shows every job type). Open dated cases
    // still show; a closed case shows only when a leg is on/after the cutoff, so
    // the whole closed history never floods the board.
    const sql = assrBoardUnionSql(ctx([1]), SINCE);
    expect(sql).toContain("closed_at IS NULL");
    expect(sql).toContain("archived_at IS NULL");
    expect(sql).toContain("customer_pickup_at IS NOT NULL");
    expect(sql).toContain(`>= '${SINCE}'`);
    // closed_at / archived_at are now selected so the row builder can tell a done
    // leg from a pending one.
    expect(sql).toContain("AS closed_at");
    expect(sql).toContain("AS archived_at");
  });
});

describe("Delivery Planning board — scheduling a Service Case is scoped too", () => {
  test("the open-case guard carries the same company predicate as the read", () => {
    for (const allowed of [[1], [2], [1, 2], []]) {
      expect(assrLegGuardSql(ctx(allowed))).toContain(assrCompanySql(ctx(allowed)));
    }
  });

  test("the guard keeps the exists and archived conditions, and no longer the whole-case closed one (HC-0193)", () => {
    const sql = assrLegGuardSql(ctx([1]));
    expect(sql).toContain("id = ?");
    expect(sql).not.toContain("closed_at IS NULL");
    expect(sql).toContain("archived_at IS NULL");
  });

  test("unresolved company context does not blank the guard", () => {
    // A single-company install (or a cold start) must still be able to schedule.
    expect(assrLegGuardSql(ctx(undefined))).not.toContain("1=0");
  });
});

/* A leg Logistics marks Delivered on the board (owner 2026-11-06) carries its own
   actual_* date, so the leg shows DELIVERED while the CASE stays open — closure
   is a separate ASSR-module action and never fires from a board mark. */
const legCase = (o: Partial<Parameters<typeof assrBoardLegs>[0]> = {}) => ({
  stage: null,
  supplier_pickup_at: null, items_ready_at: null,
  pickup_by: null, pickup_pic: null, customer_pickup_at: null, actual_pickup_at: null, sched_pickup_date: null, pickup_cancelled_at: null,
  inspection_by: null, inspection_visit_at: null, sched_inspection_date: null, actual_inspection_at: null, inspection_cancelled_at: null,
  delivery_by: null, do_date: null, sched_delivery_date: null, actual_delivery_at: null, delivery_cancelled_at: null,
  ...o,
});

describe("Delivery Planning board — a board-marked Delivered leg is DELIVERED with the case still open", () => {
  test("delivery leg: actual_delivery_at makes it DELIVERED even though caseClosed is false", () => {
    const legs = assrBoardLegs(legCase({ delivery_by: "own", do_date: "2026-11-01", actual_delivery_at: "2026-11-06" }), false);
    expect(legs.find((l) => l.jobKind === "delivery")?.state).toBe("DELIVERED");
  });

  test("delivery leg without an actual date is not Delivered: confirmed => PENDING_DELIVERY, request-only => PENDING_SCHEDULE", () => {
    const confirmed = assrBoardLegs(legCase({ delivery_by: "own", sched_delivery_date: "2026-11-10" }), false);
    expect(confirmed.find((l) => l.jobKind === "delivery")?.state).toBe("PENDING_DELIVERY");
    const requested = assrBoardLegs(legCase({ delivery_by: "own", do_date: "2026-11-10" }), false);
    expect(requested.find((l) => l.jobKind === "delivery")?.state).toBe("PENDING_SCHEDULE");
  });

  test("own inspection leg: actual_inspection_at makes it DELIVERED", () => {
    const legs = assrBoardLegs(legCase({ inspection_by: "own", inspection_visit_at: "2026-11-01", actual_inspection_at: "2026-11-06" }), false);
    expect(legs.find((l) => l.jobKind === "inspection")?.state).toBe("DELIVERED");
  });

  test("a CANCELLED leg is dropped from the board entirely (owner 2026-11-06)", () => {
    // Delivery leg cancelled → no delivery row at all, even though it has a date.
    const cancelled = assrBoardLegs(legCase({ delivery_by: "own", do_date: "2026-11-10", delivery_cancelled_at: "2026-11-06" }), false);
    expect(cancelled.find((l) => l.jobKind === "delivery")).toBeUndefined();
    // The pickup leg of the SAME case is unaffected — cancel is leg-only.
    const mixed = assrBoardLegs(legCase({
      pickup_by: "customer", customer_pickup_at: "2026-11-08",
      delivery_by: "own", do_date: "2026-11-10", delivery_cancelled_at: "2026-11-06",
    }), false);
    expect(mixed.find((l) => l.jobKind === "customer_pickup")).toBeDefined();
    expect(mixed.find((l) => l.jobKind === "delivery")).toBeUndefined();
  });

  test("the union selects the per-leg actual + cancelled columns the row builder reads", () => {
    const sql = assrBoardUnionSql(ctx([1]), SINCE);
    expect(sql).toContain("actual_inspection_at");
    expect(sql).toContain("actual_delivery_at");
    expect(sql).toContain("pickup_cancelled_at");
    expect(sql).toContain("delivery_cancelled_at");
  });

  test("the union selects the case's own ref_no + delivery_order, with the order ref as fallback (owner 2026-11-11)", () => {
    // Ref No. = the case's ref_no (the detail's source); the order ref is only a
    // fallback. DO numbers are NOT resolved in the union any more — the row builder
    // runs the case through attachDeliveryOrders (the detail/board's one resolver).
    const sql = assrBoardUnionSql(ctx([1]), SINCE);
    // doc_no MUST be an output column: the row builder passes it to
    // attachDeliveryOrders, which resolves the DO numbers (without it, every DO
    // No. cell goes blank — regression caught on the live board 2026-11-11).
    expect(sql).toContain("assr_cases.doc_no        AS doc_no");
    expect(sql).toContain("assr_cases.ref_no AS ref_no");
    expect(sql).toContain("assr_cases.delivery_order AS delivery_order");
    expect(sql).toContain("so.ref AS so_ref_src");
    expect(sql).toContain("so.customer_so_no AS so_custso_src");
    expect(sql).not.toContain("related_do_nos");
  });
});

/* Regression (owner 2026-11-10): a case can reach Pending Delivery/Service (e.g. a
   delivery was booked for items taken back) while a NEW inspection is scheduled for
   the future. The board used to call that inspection done purely from the stage, so
   it showed Delivered AND the leg could not be given a driver (the write 404'd).
   An inspection scheduled today-or-later with no actual visit must stay a live,
   writable PENDING leg. A past-dated / already-visited inspection stays done. */
describe("Delivery Planning board — an upcoming inspection past the inspection stage is not Delivered/locked", () => {
  const TODAY = "2026-11-10";
  const pds = { stage: "pending_delivery_service", inspection_by: "own" as const };

  test("future inspection date at pending_delivery_service stays a PENDING leg", () => {
    const legs = assrBoardLegs(legCase({ ...pds, sched_inspection_date: "2026-11-11" }), false, TODAY);
    expect(legs.find((l) => l.jobKind === "inspection")?.state).toBe("PENDING_DELIVERY");
  });

  test("a PAST inspection date at the same stage is still DELIVERED (no regression)", () => {
    const legs = assrBoardLegs(legCase({ ...pds, sched_inspection_date: "2026-11-01" }), false, TODAY);
    expect(legs.find((l) => l.jobKind === "inspection")?.state).toBe("DELIVERED");
  });

  test("without a board date the legacy stage-only behaviour holds (still DELIVERED)", () => {
    const legs = assrBoardLegs(legCase({ ...pds, sched_inspection_date: "2026-11-11" }), false);
    expect(legs.find((l) => l.jobKind === "inspection")?.state).toBe("DELIVERED");
  });

  test("assrLegOpen: an upcoming inspection is writable; a past / done / dateless one is locked", () => {
    const base = { stage: "pending_delivery_service", actual_pickup_at: null, closed_at: null, status: "In Progress" };
    // Scheduled for tomorrow, no actual visit → writable (the fix).
    expect(assrLegOpen({ ...base, sched_inspection_date: "2026-11-11", actual_inspection_at: null }, "inspection", TODAY)).toBe(true);
    // Scheduled in the past, no actual stamp → done by stage, locked.
    expect(assrLegOpen({ ...base, sched_inspection_date: "2026-11-01", actual_inspection_at: null }, "inspection", TODAY)).toBe(false);
    // Already visited → locked even if a stale future date lingers.
    expect(assrLegOpen({ ...base, sched_inspection_date: "2026-11-11", actual_inspection_at: "2026-11-09" }, "inspection", TODAY)).toBe(false);
    // No board date (legacy caller) → stage-only lock.
    expect(assrLegOpen({ ...base, sched_inspection_date: "2026-11-11", actual_inspection_at: null }, "inspection")).toBe(false);
  });
});

/* Owner 2026-12-09 (option A): a pickup with an Actual Pickup Date typed on the case
   locked its board row with no driver ever recorded. The board may still fill in the
   crew while the leg has no driver; dates stay locked, and a driver locks it again. */
describe("Delivery Planning board — a done pickup with no driver can still take its crew", () => {
  const done = { actual_pickup_at: "2026-12-07" };
  test("done pickup, crew-only write, no driver yet: allowed", () => {
    expect(assrPickupCrewBackfill(done, "customer_pickup", true, false)).toBe(true);
  });
  test("once the run has a driver the leg locks again", () => {
    expect(assrPickupCrewBackfill(done, "customer_pickup", true, true)).toBe(false);
  });
  test("a date change on a done pickup stays refused", () => {
    expect(assrPickupCrewBackfill(done, "customer_pickup", false, false)).toBe(false);
  });
  test("other legs and open pickups are not widened", () => {
    expect(assrPickupCrewBackfill(done, "delivery", true, false)).toBe(false);
    expect(assrPickupCrewBackfill(done, "inspection", true, false)).toBe(false);
    expect(assrPickupCrewBackfill({ actual_pickup_at: null }, "customer_pickup", true, false)).toBe(false);
  });
});

/* HC-0246: Logistics cancelled a pickup leg, then scheduled the pickup again three
   times from New DP Order. Each time the date saved and "Job scheduled" showed, but
   the cancel stamp stayed, so the leg stayed off the board. Confirming a date now
   clears that leg's cancel stamp (and only that leg's). */
describe("Delivery Planning board — a new date on a cancelled leg books it again (HC-0246)", () => {
  test("the confirm-date write clears the same leg's cancel stamp and no other leg's", () => {
    const sql = assrConfirmDateSql("customer_pickup");
    expect(sql).toContain("sched_pickup_date = ?");
    expect(sql).toContain("pickup_cancelled_at = NULL");
    expect(sql).not.toMatch(/inspection_cancelled_at|delivery_cancelled_at/);
    expect(assrConfirmDateSql("delivery")).toContain("delivery_cancelled_at = NULL");
    expect(assrConfirmDateSql("inspection")).toContain("inspection_cancelled_at = NULL");
  });

  test("the HC-0246 case: hidden while cancelled, a Pending Delivery pickup once the stamp is cleared", () => {
    const shape = { stage: "pending_supplier_pickup", pickup_by: "customer", pickup_pic: "Logistic", customer_pickup_at: "2026-11-19", sched_pickup_date: "2026-11-19" };
    const before = assrBoardLegs(legCase({ ...shape, pickup_cancelled_at: "2026-11-19" }), false);
    expect(before.find((l) => l.jobKind === "customer_pickup")).toBeUndefined();
    const after = assrBoardLegs(legCase(shape), false);
    expect(after.find((l) => l.jobKind === "customer_pickup")?.state).toBe("PENDING_DELIVERY");
  });
});

/* Owner 2026-12-09 (option A): a run the backfill opens for a done pickup is born
   completed on the actual pickup day; every other new run still starts PLANNED. */
describe("Delivery Planning board — a run opened by a pickup backfill is born completed", () => {
  test("a bare actual pickup date closes the run at Malaysia midnight that day", () => {
    expect(newAssrRunStatus("2026-12-07")).toEqual({ status: "COMPLETED", clock_out_at: "2026-12-07T00:00:00+08:00" });
  });
  test("a timestamp actual pickup is kept as the clock-out", () => {
    expect(newAssrRunStatus("2026-12-07T10:15:00+08:00")).toEqual({ status: "COMPLETED", clock_out_at: "2026-12-07T10:15:00+08:00" });
  });
  test("not a backfill: the new run starts PLANNED with no clock-out", () => {
    expect(newAssrRunStatus(null)).toEqual({ status: "PLANNED", clock_out_at: null });
    expect(newAssrRunStatus("  ")).toEqual({ status: "PLANNED", clock_out_at: null });
  });
});

/* The band narrowing is what keeps a band read off the other four bands' service
   cases. It must be a SUPERSET of bandRows: a case whose leg bandRows would keep
   has to survive the predicate, or that leg silently vanishes from the board. */
describe("Delivery Planning board — a band read asks only for its own band's cases", () => {
  const today = "2026-11-10";
  test("no band (the whole board) adds nothing", () => {
    expect(assrBoardBandSql("UNION", null, today)).toEqual({ sql: "UNION", binds: [] });
  });

  test("band 1 asks for all three legs on both sides of today, by confirmed ?? requested", () => {
    const { sql, binds } = assrBoardBandSql("UNION", 1, today);
    for (const [confirmed, requested] of [["sched_pickup_date", "customer_pickup_at"], ["sched_inspection_date", "inspection_visit_at"], ["sched_delivery_date", "do_date"]]) {
      expect(sql).toContain(`substr(COALESCE(assr_cases.${confirmed}, assr_cases.${requested}), 1, 10) BETWEEN ? AND ?`);
    }
    expect(binds).toEqual(["2026-10-26", "2026-11-25", "2026-10-26", "2026-11-25", "2026-10-26", "2026-11-25"]);
  });

  test("band 2 carries both of its ranges, the overdue side and the upcoming side", () => {
    expect(assrBoardBandSql("UNION", 2, today).binds).toEqual([
      "2026-10-11", "2026-10-25", "2026-10-11", "2026-10-25", "2026-10-11", "2026-10-25",
      "2026-11-26", "2026-12-10", "2026-11-26", "2026-12-10", "2026-11-26", "2026-12-10",
    ]);
  });

  test("band 5 is the complement, plus the dateless legs it is the only band to hold", () => {
    const { sql, binds } = assrBoardBandSql("UNION", 5, today);
    expect(sql).toContain("assr_cases.stage IN ('pending_supplier_pickup', 'pending_delivery_service')");
    expect(sql).toContain("NOT BETWEEN ? AND ?");
    expect(binds).toEqual(["2026-08-12", "2027-02-08", "2026-08-12", "2027-02-08", "2026-08-12", "2027-02-08"]);
  });

  test("every band's ? count matches its bind count", () => {
    for (const band of [1, 2, 3, 4, 5] as const) {
      const { sql, binds } = assrBoardBandSql("UNION", band, today);
      expect([band, (sql.match(/\?/g) ?? []).length]).toEqual([band, binds.length]);
    }
  });
});
