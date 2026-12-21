/* Extra (2nd, 3rd ...) customer-facing fleet trips of a Service Case on the
   Delivery Planning board (owner 2026-12-08: "可能会有重复的 pickup / inspection /
   delivery ... 还需要分别第几次"). The FIRST trip of each leg stays in the
   assr_cases columns and is built by assr-board-scope.ts exactly as before; this
   module adds the EXTRA trips, each a row in public.assr_case_legs (seq 2..N) and
   its own numbered board row. Every write keys a single extra row by (id, assr_id)
   so a sibling trip is never touched. Pure SQL + helpers, assertable without a DB. */
import { assrCompanySql } from '../../routes/assr';
import { ASSR_BOARD_LEGS, type AssrBoardUnionRow } from './assr-board-scope';
import type { CompanyScopeCtx } from './companyScope';

/** The leg types that can repeat ARE the board's legs (one home: ASSR_BOARD_LEGS)
 *  — an extra occurrence is only meaningful for a customer-facing board leg. */
export const EXTRA_LEG_TYPES = ASSR_BOARD_LEGS;
export type ExtraLegType = (typeof EXTRA_LEG_TYPES)[number];

export function isExtraLegType(v: string): v is ExtraLegType {
  return (EXTRA_LEG_TYPES as readonly string[]).includes(v);
}

/** One extra-trip row joined with the case context the board row builder needs
 *  (the same context columns assr-board-scope's union returns, so one builder
 *  serves both the column legs and the extra legs). */
export type AssrExtraLegRow = {
  leg_id: number; leg_type: string; seq: number;
  requested_date: string | null; sched_date: string | null; actual_date: string | null; cancelled_at: string | null;
  time_range: string | null; remark: string | null; amend_reason: string | null; message_status: string | null;
  id: number; assr_no: string; company_id: number | null; doc_no: string | null;
  status: string | null; stage: string | null; customer_name: string | null; phone: string | null;
  closed_at: string | null; archived_at: string | null;
  addr1: string | null; addr2: string | null; addr3: string | null; addr4: string | null;
  case_postcode: string | null; case_city: string | null; case_state: string | null;
  ref_no: string | null; delivery_order: string | null;
  so_state: string | null; so_postcode: string | null; so_country: string | null;
  so_ref_src: string | null; so_custso_src: string | null;
};

/** The board's extra-trip union: every non-cancelled extra trip of a case the
 *  caller may see, with its case context. A closed case's trip shows only while
 *  recent (same `recentClosedSince` lexicographic date compare the column union
 *  uses). Company scope is the ONE home — assrCompanySql against assr_cases — never
 *  re-derived here (same rule as assr-board-scope.ts). */
export function assrExtraLegsSql(c: CompanyScopeCtx, recentClosedSince: string): string {
  return `SELECT l.id              AS leg_id,
              l.leg_type       AS leg_type,
              l.seq            AS seq,
              l.requested_date AS requested_date,
              l.sched_date     AS sched_date,
              l.actual_date    AS actual_date,
              l.cancelled_at   AS cancelled_at,
              l.time_range     AS time_range,
              l.remark         AS remark,
              l.amend_reason   AS amend_reason,
              l.message_status AS message_status,
              assr_cases.id            AS id,
              assr_cases.assr_no       AS assr_no,
              assr_cases.company_id    AS company_id,
              assr_cases.doc_no        AS doc_no,
              assr_cases.status        AS status,
              assr_cases.stage         AS stage,
              assr_cases.customer_name AS customer_name,
              assr_cases.phone         AS phone,
              assr_cases.location      AS location,
              assr_cases.closed_at     AS closed_at,
              assr_cases.archived_at   AS archived_at,
              assr_cases.addr1 AS addr1, assr_cases.addr2 AS addr2, assr_cases.addr3 AS addr3, assr_cases.addr4 AS addr4,
              ca.postcode AS case_postcode, ca.city AS case_city, ca.state AS case_state,
              assr_cases.ref_no AS ref_no, assr_cases.delivery_order AS delivery_order,
              so.customer_state AS so_state, so.postcode AS so_postcode, so.customer_country AS so_country,
              so.ref AS so_ref_src, so.customer_so_no AS so_custso_src
         FROM assr_case_legs l
         JOIN assr_cases ON assr_cases.id = l.assr_id
         LEFT JOIN assr_case_address ca ON ca.assr_id = assr_cases.id
         LEFT JOIN LATERAL (
              SELECT o.customer_state, o.postcode, o.customer_country, o.ref, o.customer_so_no
                FROM scm.mfg_sales_orders o
               WHERE o.doc_no = assr_cases.doc_no OR o.linked_ac_docno = assr_cases.doc_no
               ORDER BY (o.doc_no = assr_cases.doc_no) DESC
               LIMIT 1) so ON TRUE
        WHERE l.cancelled_at IS NULL AND l.archived_at IS NULL
          AND assr_cases.archived_at IS NULL
          AND (assr_cases.closed_at IS NULL
               OR COALESCE(l.actual_date, '') >= '${recentClosedSince}'
               OR COALESCE(l.sched_date, l.requested_date, '') >= '${recentClosedSince}')${assrCompanySql(c)}`;
}

/** Reshape an extra-trip row into the board's column-union row shape, with ONLY
 *  this trip's leg populated (its dates under that leg's columns, its own-team
 *  marker set, stage cleared so the stage-past shortcuts stay out of the way — the
 *  trip is done only when it has an actual date or the case is closed). The board
 *  then builds its row through the one existing builder, so an extra trip renders
 *  exactly like a first trip, only numbered. */
export function synthExtraLegCase(row: AssrExtraLegRow): AssrBoardUnionRow {
  const base: AssrBoardUnionRow = {
    id: row.id, assr_no: row.assr_no, company_id: row.company_id, doc_no: row.doc_no,
    status: row.status, stage: null, customer_name: row.customer_name, phone: row.phone, location: null,
    customer_pickup_at: null, inspection_visit_at: null, inspection_by: null, do_date: null,
    supplier_pickup_at: null, items_ready_at: null,
    delivery_by: null, pickup_by: null, pickup_pic: null, actual_pickup_at: null,
    actual_inspection_at: null, actual_delivery_at: null,
    pickup_cancelled_at: null, inspection_cancelled_at: null, delivery_cancelled_at: null,
    sched_pickup_date: null, sched_inspection_date: null, sched_delivery_date: null,
    pickup_time_range: null, inspection_time_range: null, delivery_time_range: null,
    pickup_remark: null, inspection_remark: null, delivery_remark: null,
    pickup_amend_reason: null, inspection_amend_reason: null, delivery_amend_reason: null,
    closed_at: row.closed_at, archived_at: row.archived_at,
    delivery_message_status: null, pickup_message_status: null, inspection_message_status: null,
    addr1: row.addr1, addr2: row.addr2, addr3: row.addr3, addr4: row.addr4,
    case_postcode: row.case_postcode, case_city: row.case_city, case_state: row.case_state,
    so_state: row.so_state, so_postcode: row.so_postcode, so_country: row.so_country,
    so_ref_src: row.so_ref_src, so_custso_src: row.so_custso_src,
    ref_no: row.ref_no, delivery_order: row.delivery_order,
  };
  if (row.leg_type === 'customer_pickup') {
    return { ...base, pickup_by: 'customer', customer_pickup_at: row.requested_date, sched_pickup_date: row.sched_date,
      actual_pickup_at: row.actual_date, pickup_cancelled_at: row.cancelled_at,
      pickup_time_range: row.time_range, pickup_remark: row.remark, pickup_amend_reason: row.amend_reason, pickup_message_status: row.message_status };
  }
  if (row.leg_type === 'inspection') {
    return { ...base, inspection_by: 'own', inspection_visit_at: row.requested_date, sched_inspection_date: row.sched_date,
      actual_inspection_at: row.actual_date, inspection_cancelled_at: row.cancelled_at,
      inspection_time_range: row.time_range, inspection_remark: row.remark, inspection_amend_reason: row.amend_reason, inspection_message_status: row.message_status };
  }
  return { ...base, delivery_by: 'own', do_date: row.requested_date, sched_delivery_date: row.sched_date,
    actual_delivery_at: row.actual_date, delivery_cancelled_at: row.cancelled_at,
    delivery_time_range: row.time_range, delivery_remark: row.remark, delivery_amend_reason: row.amend_reason, delivery_message_status: row.message_status };
}

/** The leg identity a crew job / POD carries for an extra trip: "inspection#2".
 *  Trip 1 keeps the bare jobKind ("inspection"), so every existing job is unchanged. */
export function formatLegKey(jobKind: string, seq: number): string {
  return seq > 1 ? `${jobKind}#${seq}` : jobKind;
}

/** Split a crew job leg back into its kind and trip number. "inspection" -> seq 1;
 *  "inspection#2" -> seq 2. */
export function parseLegKey(leg: string): { jobKind: string; seq: number } {
  const hash = leg.indexOf('#');
  if (hash < 0) return { jobKind: leg, seq: 1 };
  const seq = Number(leg.slice(hash + 1));
  return { jobKind: leg.slice(0, hash), seq: Number.isFinite(seq) && seq >= 1 ? seq : 1 };
}

/** An extra trip's date for a WhatsApp send: the date Logistics confirmed
 *  (sched_date), else the one Service requested. Trip 1's date lives in the
 *  assr_cases columns (assrLegDate); an extra trip's is on its own row here.
 *  ISO yyyy-mm-dd, or null. */
export function extraLegSendDate(row: { sched_date: string | null; requested_date: string | null }): string | null {
  const s = String(row.sched_date ?? row.requested_date ?? '').slice(0, 10);
  return s || null;
}

/** Logistics confirms an extra trip's date (board "Set job date"); clears its
 *  cancel stamp so a re-booked trip comes back. Scoped by (id, assr_id): the route
 *  has already company-checked the case via assrLegGuardSql. */
export function assrExtraConfirmDateSql(): string {
  return `UPDATE assr_case_legs SET sched_date = ?, cancelled_at = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND assr_id = ? AND archived_at IS NULL`;
}

/** The board's Delivered / Cancelled / pending dropdown on an extra trip. */
export function assrExtraMarkSql(): string {
  return `UPDATE assr_case_legs SET actual_date = ?, cancelled_at = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND assr_id = ? AND archived_at IS NULL`;
}

/** The crew completed an extra trip (POD): stamp its actual date, keep one already
 *  there, clear any cancel stamp. */
export function assrExtraLegDoneSql(): string {
  return `UPDATE assr_case_legs SET actual_date = COALESCE(actual_date, ?), cancelled_at = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND assr_id = ? AND archived_at IS NULL`;
}

/** The board's inline field edits (time slot / remark / amend reason / message
 *  status) on an extra trip. `col` is one of the typed columns below. */
export const EXTRA_FIELD_COL = {
  timeRange: 'time_range', remark: 'remark', amendReason: 'amend_reason', messageStatus: 'message_status',
} as const;

export function assrExtraFieldSql(col: (typeof EXTRA_FIELD_COL)[keyof typeof EXTRA_FIELD_COL]): string {
  return `UPDATE assr_case_legs SET ${col} = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND assr_id = ? AND archived_at IS NULL`;
}

/** The next trip number for a leg: MAX(seq)+1 with a floor of 2 (the first EXTRA
 *  trip is #2, trip 1 being the assr_cases columns). Computed on its OWN statement,
 *  not as a SELECT subquery inside the INSERT's VALUES: that subquery form 500'd
 *  every board "Add another trip" in production (owner 2026-12-11), while a plain
 *  insert — the form every other board write uses — goes through. Binds: assr_id,
 *  leg_type. */
export function assrNextLegSeqSql(): string {
  return `SELECT COALESCE(MAX(seq), 1) + 1 AS seq FROM assr_case_legs WHERE assr_id = ? AND leg_type = ?`;
}

/** Insert one extra trip with its pre-computed seq. requested_date is optional —
 *  staff may add the trip now and date it later. Binds in order: assr_id, leg_type,
 *  seq, requested_date, created_by. */
export function assrAddExtraLegSql(): string {
  return `INSERT INTO assr_case_legs (assr_id, leg_type, seq, requested_date, created_by)
          VALUES (?, ?, ?, ?, ?)`;
}
