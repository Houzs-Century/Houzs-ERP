import { describe, expect, test } from "vitest";
import {
  EXTRA_LEG_TYPES,
  isExtraLegType,
  formatLegKey,
  parseLegKey,
  extraLegSendDate,
  synthExtraLegCase,
  assrExtraLegsSql,
  assrAddExtraLegSql,
  assrNextLegSeqSql,
  assrExtraConfirmDateSql,
  assrExtraMarkSql,
  assrExtraLegDoneSql,
  assrExtraFieldSql,
  EXTRA_FIELD_COL,
  type AssrExtraLegRow,
} from "../src/scm/lib/assr-extra-legs";
import { assrBoardLegs } from "../src/scm/lib/assr-board-scope";
import { assrCompanySql } from "../src/routes/assr";
import { rewriteDialect } from "../src/db/d1-compat";

/* Extra (2nd, 3rd ...) fleet trips of a Service Case on the Delivery Planning
   board (owner 2026-12-08: "可能会有重复的 pickup / inspection / delivery ... 还需要
   分别第几次"). Trip 1 stays in the assr_cases columns untouched; trips 2..N live in
   public.assr_case_legs and each render as their own numbered board row.

   These tests pin the two rules that keep sibling trips and other companies out of
   each other's way WITHOUT a database:
     - the leg key is reversible, and trip 1 keeps the bare jobKind so every
       existing crew job / POD / sheet row is unchanged;
     - an extra trip reshapes into the board's own row shape with ONLY its own leg
       populated, so the one existing leg builder renders it exactly like a first
       trip, only numbered;
     - every write keys a single extra row by (id, assr_id), and the read carries
       the one company predicate (assrCompanySql), never a second copy. */

function ctx(allowed: number[] | undefined) {
  const store: Record<string, unknown> = {
    companies: [{ id: 1, code: "HOUZS" }, { id: 2, code: "2990" }],
    allowedCompanyIds: allowed,
  };
  return { get: (k: string) => store[k] } as never;
}

const SINCE = "2026-09-09";

function legRow(o: Partial<AssrExtraLegRow> = {}): AssrExtraLegRow {
  return {
    leg_id: 7, leg_type: "delivery", seq: 2,
    requested_date: null, sched_date: null, actual_date: null, cancelled_at: null,
    time_range: null, remark: null, amend_reason: null, message_status: null,
    id: 100, assr_no: "ASSR/100", company_id: 1, doc_no: "SO-1",
    status: "OPEN", stage: "DELIVERING", customer_name: "ACME", phone: "011",
    closed_at: null, archived_at: null,
    addr1: null, addr2: null, addr3: null, addr4: null,
    case_postcode: null, case_city: null, case_state: null,
    ref_no: null, delivery_order: null,
    so_state: null, so_postcode: null, so_country: null,
    so_ref_src: null, so_custso_src: null,
    ...o,
  };
}

describe("extra-leg key is reversible and trip 1 keeps the bare kind", () => {
  test("formatLegKey: trip 1 is bare, trips 2..N carry the seq", () => {
    expect(formatLegKey("inspection", 1)).toBe("inspection");
    expect(formatLegKey("inspection", 2)).toBe("inspection#2");
    expect(formatLegKey("delivery", 3)).toBe("delivery#3");
  });

  test("parseLegKey is the inverse; a malformed seq degrades to trip 1", () => {
    expect(parseLegKey("inspection")).toEqual({ jobKind: "inspection", seq: 1 });
    expect(parseLegKey("inspection#2")).toEqual({ jobKind: "inspection", seq: 2 });
    expect(parseLegKey("delivery#x")).toEqual({ jobKind: "delivery", seq: 1 });
    for (const kind of ["customer_pickup", "inspection", "delivery"]) {
      for (const seq of [1, 2, 9]) {
        expect(parseLegKey(formatLegKey(kind, seq))).toEqual({ jobKind: kind, seq });
      }
    }
  });

  test("only the three customer-facing legs can repeat", () => {
    for (const t of EXTRA_LEG_TYPES) expect(isExtraLegType(t)).toBe(true);
    expect(isExtraLegType("supplier_pickup")).toBe(false);
    expect(isExtraLegType("")).toBe(false);
  });

  test("extraLegSendDate prefers the confirmed date, falls back to requested, then null", () => {
    expect(extraLegSendDate({ sched_date: "2026-12-11", requested_date: "2026-12-10" })).toBe("2026-12-11");
    expect(extraLegSendDate({ sched_date: null, requested_date: "2026-12-10" })).toBe("2026-12-10");
    expect(extraLegSendDate({ sched_date: "2026-12-11T00:00:00Z", requested_date: null })).toBe("2026-12-11");
    expect(extraLegSendDate({ sched_date: null, requested_date: null })).toBeNull();
  });
});

describe("synthExtraLegCase populates ONLY its own leg", () => {
  test("an extra delivery trip maps its dates onto the delivery columns and leaves pickup/inspection empty", () => {
    const row = synthExtraLegCase(legRow({
      leg_type: "delivery", seq: 2,
      requested_date: "2026-12-10", sched_date: "2026-12-11", actual_date: null,
      time_range: "9-12", remark: "call first",
    }));
    expect(row.delivery_by).toBe("own");
    expect(row.do_date).toBe("2026-12-10");
    expect(row.sched_delivery_date).toBe("2026-12-11");
    expect(row.delivery_time_range).toBe("9-12");
    expect(row.delivery_remark).toBe("call first");
    expect(row.customer_pickup_at).toBeNull();
    expect(row.pickup_by).toBeNull();
    expect(row.inspection_visit_at).toBeNull();
    expect(row.inspection_by).toBeNull();
    expect(row.stage).toBeNull();
  });

  test("an extra pickup trip is a customer pickup; an extra inspection is an own visit", () => {
    const pickup = synthExtraLegCase(legRow({ leg_type: "customer_pickup", requested_date: "2026-12-10" }));
    expect(pickup.pickup_by).toBe("customer");
    expect(pickup.customer_pickup_at).toBe("2026-12-10");
    expect(pickup.delivery_by).toBeNull();

    const insp = synthExtraLegCase(legRow({ leg_type: "inspection", requested_date: "2026-12-10" }));
    expect(insp.inspection_by).toBe("own");
    expect(insp.inspection_visit_at).toBe("2026-12-10");
    expect(insp.delivery_by).toBeNull();
  });

  test("the synthesized row renders through the ONE leg builder: confirmed-not-done PENDING_DELIVERY, later actual DELIVERED", () => {
    const pending = assrBoardLegs(synthExtraLegCase(legRow({ leg_type: "delivery", sched_date: "2026-12-11" })), false);
    expect(pending.find((l) => l.jobKind === "delivery")?.state).toBe("PENDING_DELIVERY");

    const done = assrBoardLegs(synthExtraLegCase(legRow({ leg_type: "delivery", requested_date: "2026-12-10", actual_date: "2026-12-12" })), false);
    expect(done.find((l) => l.jobKind === "delivery")?.state).toBe("DELIVERED");
    expect(done.some((l) => l.jobKind === "inspection")).toBe(false);
    expect(done.some((l) => l.jobKind === "pickup")).toBe(false);
  });
});

describe("extra-leg reads are company-scoped once; writes key a single row", () => {
  test("the extra-leg union carries the ONE company predicate and the live-only filter", () => {
    const sql = assrExtraLegsSql(ctx([1]), SINCE);
    expect(sql).toContain("FROM assr_case_legs");
    expect(sql).toContain(assrCompanySql(ctx([1])));
    expect(sql).toContain("l.cancelled_at IS NULL");
    expect(sql).toContain("l.archived_at IS NULL");
    expect(sql).toContain(`>= '${SINCE}'`);
  });

  test("granted no company matches nothing; both-company widens", () => {
    expect(assrExtraLegsSql(ctx([]), SINCE)).toContain(" AND 1=0");
    expect(assrExtraLegsSql(ctx([1, 2]), SINCE)).toContain("1,2");
  });

  test("every single-row write is keyed by (id, assr_id) so a sibling trip is never touched", () => {
    for (const sql of [
      assrExtraConfirmDateSql(),
      assrExtraMarkSql(),
      assrExtraLegDoneSql(),
      assrExtraFieldSql(EXTRA_FIELD_COL.timeRange),
    ]) {
      expect(sql).toContain("id = ?");
      expect(sql).toContain("assr_id = ?");
      expect(sql).toContain("archived_at IS NULL");
    }
  });

  test("every single-row write stamps updated_at with a timestamp, never the text the Postgres shim makes of datetime('now') (owner 2026-12-17: board date and message status on trip 2 failed)", () => {
    for (const sql of [
      assrExtraConfirmDateSql(),
      assrExtraMarkSql(),
      assrExtraLegDoneSql(),
      ...Object.values(EXTRA_FIELD_COL).map((col) => assrExtraFieldSql(col)),
    ]) {
      const pg = rewriteDialect(sql);
      expect(pg).toContain("updated_at = CURRENT_TIMESTAMP");
      expect(pg).not.toContain("to_char");
    }
  });

  test("add-trip mints seq on its own SELECT, then plain-inserts (owner 2026-12-11: the subquery-in-VALUES form 500ed in production)", () => {
    const seqSql = assrNextLegSeqSql();
    expect(seqSql).toContain("COALESCE(MAX(seq), 1) + 1");
    expect(seqSql).toContain("WHERE assr_id = ? AND leg_type = ?");

    const sql = assrAddExtraLegSql();
    expect(sql).toContain("INSERT INTO assr_case_legs");
    expect(sql.toLowerCase()).not.toContain("select");
    expect((sql.match(/\?/g) ?? []).length).toBe(5);
  });

  test("the field-column map only exposes the four editable columns", () => {
    expect(Object.values(EXTRA_FIELD_COL).sort()).toEqual(["amend_reason", "message_status", "remark", "time_range"]);
  });
});
