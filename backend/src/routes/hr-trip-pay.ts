// ----------------------------------------------------------------------------
// hr-trip-pay — Employees & Attendance > Trip Pay and Allowances (HC-0125
// phase 5): the driver's commission and the trip allowances of drivers and
// helpers (Nico's "Driver Comm + Worker Allowance" sheet) and the monthly
// allowances. Leave is keyed on the Attendance tab (annual / medical / rest
// day / unpaid). Mounted on /api/hr behind hr.employees.read / .manage.
//
//   GET    /trip-pay?month=YYYY-MM          rows, everyone's pay, unmatched names
//   POST   /trip-pay/import {month, text}   paste the Trip Report (replaces SHEET + PLANNING rows)
//   POST   /trip-pay/pull {month}           read Delivery Planning + project Setup / Dismantle now
//                                           (removes pasted rows; keeps HR's edits, flags gone stops)
//   POST   /trip-pay/rows                   add a row (MANUAL)
//   PATCH  /trip-pay/rows/:id   DELETE /trip-pay/rows/:id   (an edit marks the row HR-edited;
//                                           removing a Planning row keeps it, paid nothing)
// The same read runs every night at 00:05 MYT (lib/hr-trip-sync.ts).
//   POST   /trip-pay/rows/check {month, checked, rows:[{id, rev}]}   HR's tick; a Planning change clears it
//   POST   /trip-pay/rows/:id/planning {use: "planning"|"mine", rev}   settle a row that differs from Planning
//   PUT    /trip-pay/missed {employeeId, month, missedDays|null, note}
//   PUT    /trip-pay/amounts {employeeId, month, commissionSen, jobAllowanceSen, outstationSen,
//                             overnightSen, note}   a person's month amounts set by HR; null = as worked out
//   GET    /trip-rates   POST /trip-rates   DELETE /trip-rates/:id
//   GET    /allowances?period   POST /allowances   PATCH|DELETE /allowances/:id
//
// A trip month (23rd to 22nd) is paid on the payslip month of the same name;
// once that month is approved its rows, missed days and allowances freeze.
// ----------------------------------------------------------------------------
import { Hono } from "hono";
import type { Context } from "hono";
import { and, asc, desc, eq, gt, gte, inArray, isNull, lte, or } from "drizzle-orm";
import type { Env } from "../types";
import { getDb } from "../db/client";
import { hr_allowances, hr_employees, hr_trip_missed_days, hr_trip_month_amounts, hr_trip_rate_versions, hr_trip_row_changes, hr_trip_rows, hr_trip_sync_state, users } from "../db/schema";
import { requireActiveCompanyId } from "../scm/lib/companyScope";
import { todayMyt } from "../scm/lib/my-time";
import { hasPermission } from "../services/permissions";
import { audit } from "../services/audit";
import {
  DEFAULT_TRIP_RATES,
  TRIP_EVENT_TYPES,
  TRIP_JOB_TYPES,
  isFairJob,
  kindOfJobType,
  normalizeTripRates,
  parseTripReport,
  resolveTripRatesAsOf,
  tripMonthBounds,
  tripMonthOf,
  tripRatesProblem,
  type TripAmounts,
  type TripEventType,
  type TripJobType,
  type TripKind,
  type TripRowPay,
} from "../scm/shared/hr-trip-pay";
import { lockedPeriods } from "./lib/hr-payroll-store";
import { ALLOWANCE_KINDS, ALLOWANCE_LABEL, type AllowanceKind } from "./lib/hr-payslip";
import { companyPeople, jobTypeOfRow, loadTripMonth, nameIndex, rowHrEdited, tripMonthLocked, type SourceRow } from "./lib/hr-trip-store";
import { originOf, planningStateOf, rowRev, type FindEmployee } from "./lib/hr-trip-planning";
import { syncTripMonth } from "./lib/hr-trip-sync";

type Ctx = Context<{ Bindings: Env }>;

export const hrTripPay = new Hono<{ Bindings: Env }>();

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const FORBIDDEN = { error: "forbidden", message: "You don't have permission to change HR records." } as const;
const LOCKED = (month: string) => ({ error: "locked", message: `Payroll ${month} is approved, so its trip month is frozen. Set the payroll back to draft first.` }) as const;

function canManage(c: Ctx): boolean {
  const u = c.get("user");
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- tests and scripts build AuthUser without permissions_set
  return hasPermission(u.permissions_set ?? u.permissions, "hr.employees.manage");
}
const intParam = (c: Ctx, k: string) => {
  const n = Number(c.req.param(k));
  return Number.isInteger(n) && n > 0 ? n : null;
};
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
async function readBody(c: Ctx): Promise<Record<string, unknown>> {
  try {
    const b: unknown = await c.req.json();
    return b && typeof b === "object" ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}


type RowRecord = typeof hr_trip_rows.$inferSelect;
const rowOut = (r: RowRecord, employeeOf?: FindEmployee) => ({
  id: r.id,
  source: r.source,
  origin: originOf(r),
  tripDate: r.trip_date,
  docNo: r.doc_no,
  transferTo: r.transfer_to,
  refNo: r.ref_no,
  kind: r.kind,
  jobType: jobTypeOfRow(r),
  eventType: r.event_type,
  localTotalSen: Number(r.local_total_sen),
  allowanceOverrideSen: r.allowance_override_sen == null ? null : Number(r.allowance_override_sen),
  overnightOverrideSen: r.overnight_override_sen == null ? null : Number(r.overnight_override_sen),
  state: r.state,
  postcode: r.postcode,
  lorryPlate: r.lorry_plate,
  hrEdited: rowHrEdited(r),
  sourceMissing: r.source_missing_at != null,
  planning: planningStateOf(r, employeeOf),
  rev: rowRev(r),
  driver1: { name: r.driver_1_name, employeeId: r.driver_1_employee_id },
  driver2: { name: r.driver_2_name, employeeId: r.driver_2_employee_id },
  helper1: { name: r.helper_1_name, employeeId: r.helper_1_employee_id },
  helper2: { name: r.helper_2_name, employeeId: r.helper_2_employee_id },
});

hrTripPay.get("/trip-pay", async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const today = todayMyt();
  const month = c.req.query("month") ?? tripMonthOf(today);
  if (!PERIOD.test(month)) return c.json({ error: "bad_period", message: "Pick a month." }, 400);
  const db = getDb(c.env);
  const inMonth = and(eq(hr_trip_rows.company_id, co.companyId), eq(hr_trip_rows.trip_month, month), isNull(hr_trip_rows.removed_at));
  const [t, locked, changes, checkers, sync] = await Promise.all([
    loadTripMonth(db, co.companyId, month, today),
    tripMonthLocked(db, co.companyId, month),
    db
      .select({ rowId: hr_trip_row_changes.row_id, kind: hr_trip_row_changes.kind, changes: hr_trip_row_changes.changes, at: hr_trip_row_changes.changed_at })
      .from(hr_trip_row_changes)
      .innerJoin(hr_trip_rows, eq(hr_trip_rows.id, hr_trip_row_changes.row_id))
      .where(inMonth)
      .orderBy(desc(hr_trip_row_changes.changed_at), desc(hr_trip_row_changes.id)),
    db.selectDistinct({ id: users.id, name: users.name }).from(users).innerJoin(hr_trip_rows, eq(hr_trip_rows.checked_by, users.id)).where(inMonth),
    db.select({ at: hr_trip_sync_state.last_run_at }).from(hr_trip_sync_state).where(eq(hr_trip_sync_state.company_id, co.companyId)).limit(1),
  ]);
  const checkerName = new Map(checkers.map((u) => [u.id, u.name]));
  const changesOf = new Map<number, { kind: string; changes: unknown; at: string }[]>();
  for (const { rowId, ...ch } of changes) changesOf.set(rowId, [...(changesOf.get(rowId) ?? []), ch]);
  const byName = nameIndex(t.people);
  const who = (id: number) => t.people.find((p) => p.id === id);
  const people = [...t.pay.values()]
    .map((p) => {
      const e = who(p.employeeId);
      const m = t.missed.get(p.employeeId);
      return { ...p, empNo: e?.empNo ?? "", name: e?.name ?? "", missed: p.drove ? (m ?? null) : null, handSet: t.handSet.get(p.employeeId) ?? null };
    })
    .sort((a, b) => Number(b.drove) - Number(a.drove) || a.name.localeCompare(b.name));
  const resolved = (p: { name: string; employeeId: number | null }) => (p.employeeId ?? (p.name ? byName(p.name) : null));
  return c.json({
    month,
    first: t.first,
    last: t.last,
    locked,
    rates: t.rates,
    rows: t.rows.map((r, i) => {
      const o = rowOut(r, byName);
      const pay: TripRowPay = t.rowPay[i];
      return {
        ...o,
        pay,
        checkedAt: r.checked_at,
        checkedBy: r.checked_by == null ? null : (checkerName.get(r.checked_by) ?? null),
        changes: changesOf.get(r.id) ?? [],
        matched: {
          driver1: o.driver1.name || o.driver1.employeeId != null ? resolved(o.driver1) : undefined,
          driver2: o.driver2.name || o.driver2.employeeId != null ? resolved(o.driver2) : undefined,
          helper1: o.helper1.name || o.helper1.employeeId != null ? resolved(o.helper1) : undefined,
          helper2: o.helper2.name || o.helper2.employeeId != null ? resolved(o.helper2) : undefined,
        },
      };
    }),
    people,
    unmatched: t.unmatched,
    totals: {
      commissionSen: people.reduce((s, p) => s + p.commission.amountSen, 0),
      allowanceSen: people.reduce((s, p) => s + p.allowanceSen, 0),
      jobAllowanceSen: people.reduce((s, p) => s + p.jobAllowanceSen, 0),
      outstationSen: people.reduce((s, p) => s + p.outstationSen, 0),
      overnightSen: people.reduce((s, p) => s + p.overnightSen, 0),
    },
    sources: [...new Set(t.rows.map((r) => r.source))],
    planningReadAt: sync.at(0)?.at ?? null,
    canManage: canManage(c),
  });
});

async function replaceGenerated(c: Ctx, companyId: number, month: string, rows: Array<Omit<typeof hr_trip_rows.$inferInsert, "company_id" | "trip_month" | "created_by">>) {
  const db = getDb(c.env);
  const by = c.get("user").id;
  await db.delete(hr_trip_rows).where(and(eq(hr_trip_rows.company_id, companyId), eq(hr_trip_rows.trip_month, month), inArray(hr_trip_rows.source, ["SHEET", "PLANNING"])));
  for (let i = 0; i < rows.length; i += 200) {
    await db.insert(hr_trip_rows).values(rows.slice(i, i + 200).map((r) => ({ ...r, company_id: companyId, trip_month: month, created_by: by })));
  }
}

hrTripPay.post("/trip-pay/import", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const body = await readBody(c);
  const month = str(body.month);
  const text = typeof body.text === "string" ? body.text : "";
  if (!PERIOD.test(month)) return c.json({ error: "validation_failed", message: "Pick a month." }, 400);
  if (text.length > 2_000_000) return c.json({ error: "validation_failed", message: "That paste is too large; paste one month's Trip Report." }, 400);
  const db = getDb(c.env);
  if (await tripMonthLocked(db, co.companyId, month)) return c.json(LOCKED(month), 409);
  const { rows, skipped } = parseTripReport(text);
  if (!rows.length) return c.json({ error: "validation_failed", message: "No rows with a delivery date were found. Copy the Trip Report columns Doc. No. to Helper 2." }, 400);
  const { first, last } = tripMonthBounds(month);
  const outside = rows.filter((r) => r.tripDate < first || r.tripDate > last);
  if (outside.length) {
    return c.json({ error: "validation_failed", message: `${outside.length} row(s) fall outside ${first} to ${last}, the first on ${outside[0].tripDate}. Paste only this trip month.` }, 400);
  }
  await replaceGenerated(
    c,
    co.companyId,
    month,
    rows.map((r, i) => ({
      source: "SHEET",
      source_ref: String(i + 1),
      trip_date: r.tripDate,
      doc_no: r.docNo,
      transfer_to: r.transferTo,
      ref_no: r.refNo,
      kind: r.kind,
      job_type: r.jobType,
      event_type: r.eventType,
      local_total_sen: Math.max(0, r.localTotalSen),
      state: r.state,
      lorry_plate: r.lorryPlate,
      driver_1_name: r.drivers[0]?.name ?? "",
      helper_1_name: r.helpers[0]?.name ?? "",
      helper_2_name: r.helpers[1]?.name ?? "",
    })),
  );
  await audit(c, { action: "hr.trip.import", entityType: "hr_trip_month", entityId: month, summary: `Pasted ${rows.length} trip rows for ${month}`, meta: { skipped: skipped.length } });
  return c.json({ ok: true, count: rows.length, skipped });
});

hrTripPay.post("/trip-pay/pull", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const month = str((await readBody(c)).month);
  if (!PERIOD.test(month)) return c.json({ error: "validation_failed", message: "Pick a month." }, 400);
  const db = getDb(c.env);
  if (await tripMonthLocked(db, co.companyId, month)) return c.json(LOCKED(month), 409);
  await db.delete(hr_trip_rows).where(and(eq(hr_trip_rows.company_id, co.companyId), eq(hr_trip_rows.trip_month, month), eq(hr_trip_rows.source, "SHEET")));
  const r = await syncTripMonth(db, co.companyId, month, { mode: "all", yesterday: todayMyt(-1), since: null, by: c.get("user").id });
  await audit(c, {
    action: "hr.trip.pull",
    entityType: "hr_trip_month",
    entityId: month,
    summary: `Read Delivery Planning for ${month}: ${r.added} added, ${r.updated} updated, ${r.flagged} flagged`,
  });
  return c.json({ ok: true, added: r.added, updated: r.updated, flagged: r.flagged });
});

type RowInput = {
  tripDate: string;
  docNo: string;
  transferTo: string;
  refNo: string;
  jobType: TripJobType;
  eventType: TripEventType | null;
  localTotalSen: number;
  allowanceOverrideSen: number | null;
  overnightOverrideSen: number | null | undefined;
  state: string;
  postcode: string;
  lorryPlate: string;
  names: { driver_1_name: string; driver_2_name: string; helper_1_name: string; helper_2_name: string };
};

function optionalSen(v: unknown): number | null | "bad" {
  if (v == null || v === "") return null;
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : "bad";
}

function parseRow(b: Record<string, unknown>): RowInput | string {
  const tripDate = str(b.tripDate);
  if (!YMD.test(tripDate)) return "Pick the date.";
  const jobType = TRIP_JOB_TYPES.includes(b.jobType as TripJobType) ? (b.jobType as TripJobType) : null;
  if (!jobType) return "Pick what the job was.";
  const eventType = isFairJob(jobType) && TRIP_EVENT_TYPES.includes(b.eventType as TripEventType) ? (b.eventType as TripEventType) : null;
  const sen = Number(b.localTotalSen ?? 0);
  if (!Number.isInteger(sen) || sen < 0) return "Local Total must be RM 0.00 or more.";
  const ov = b.allowanceOverrideSen;
  let allowanceOverrideSen: number | null = null;
  if (ov != null && ov !== "") {
    const n = Number(ov);
    if (!Number.isInteger(n) || n < 0) return "Allowance must be RM 0.00 or more, or left blank.";
    allowanceOverrideSen = n;
  }
  const overnightOverrideSen = b.overnightOverrideSen === undefined ? undefined : optionalSen(b.overnightOverrideSen);
  if (overnightOverrideSen === "bad") return "Overnight must be RM 0.00 or more, or left blank.";
  const names = { driver_1_name: str(b.driver1, 80), driver_2_name: str(b.driver2, 80), helper_1_name: str(b.helper1, 80), helper_2_name: str(b.helper2, 80) };
  if (!names.driver_1_name && !names.driver_2_name) return "Name the driver.";
  return {
    tripDate,
    docNo: str(b.docNo),
    transferTo: str(b.transferTo),
    refNo: str(b.refNo),
    jobType,
    eventType,
    localTotalSen: sen,
    allowanceOverrideSen,
    overnightOverrideSen,
    state: str(b.state, 60),
    postcode: str(b.postcode, 10),
    lorryPlate: str(b.lorryPlate, 30),
    names,
  };
}

hrTripPay.post("/trip-pay/rows", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const r = parseRow(await readBody(c));
  if (typeof r === "string") return c.json({ error: "validation_failed", message: r }, 400);
  const month = tripMonthOf(r.tripDate);
  const db = getDb(c.env);
  if (await tripMonthLocked(db, co.companyId, month)) return c.json(LOCKED(month), 409);
  const [row] = await db
    .insert(hr_trip_rows)
    .values({
      company_id: co.companyId,
      trip_month: month,
      source: "MANUAL",
      trip_date: r.tripDate,
      doc_no: r.docNo,
      transfer_to: r.transferTo,
      ref_no: r.refNo,
      kind: kindOfJobType(r.jobType),
      job_type: r.jobType,
      event_type: r.eventType,
      local_total_sen: r.localTotalSen,
      allowance_override_sen: r.allowanceOverrideSen,
      overnight_override_sen: r.overnightOverrideSen ?? null,
      state: r.state,
      postcode: r.postcode,
      lorry_plate: r.lorryPlate,
      ...r.names,
      created_by: c.get("user").id,
    })
    .returning({ id: hr_trip_rows.id });
  await audit(c, { action: "hr.trip.row_add", entityType: "hr_trip_row", entityId: row.id, summary: `Added trip row ${r.tripDate} ${r.jobType}`, meta: r });
  return c.json({ id: row.id, month }, 201);
});

hrTripPay.patch("/trip-pay/rows/:id", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = intParam(c, "id");
  if (!id) return c.json({ error: "bad_id" }, 400);
  const db = getDb(c.env);
  const cur = (await db.select().from(hr_trip_rows).where(and(eq(hr_trip_rows.company_id, co.companyId), eq(hr_trip_rows.id, id))).limit(1)).at(0);
  if (!cur) return c.json({ error: "not_found_in_company" }, 404);
  const r = parseRow(await readBody(c));
  if (typeof r === "string") return c.json({ error: "validation_failed", message: r }, 400);
  if (tripMonthOf(r.tripDate) !== cur.trip_month) return c.json({ error: "validation_failed", message: `The date must stay inside trip month ${cur.trip_month}.` }, 400);
  if (await tripMonthLocked(db, co.companyId, cur.trip_month)) return c.json(LOCKED(cur.trip_month), 409);
  const byName = nameIndex(await companyPeople(db, co.companyId));
  const linkOf = (name: string, was: string, id: number | null) => (name === was ? id : byName(name));
  const kind: TripKind = r.jobType === jobTypeOfRow(cur) ? (cur.kind as TripKind) : kindOfJobType(r.jobType);
  await db
    .update(hr_trip_rows)
    .set({
      trip_date: r.tripDate,
      doc_no: r.docNo,
      transfer_to: r.transferTo,
      ref_no: r.refNo,
      kind,
      job_type: r.jobType,
      event_type: r.eventType,
      local_total_sen: r.localTotalSen,
      allowance_override_sen: r.allowanceOverrideSen,
      overnight_override_sen: r.overnightOverrideSen === undefined ? cur.overnight_override_sen : r.overnightOverrideSen,
      state: r.state,
      postcode: r.postcode,
      lorry_plate: r.lorryPlate,
      ...r.names,
      hr_edited: true,
      source_kept_at: planningStateOf(cur, byName).status === "DIFFERS" ? null : new Date().toISOString(),
      driver_1_employee_id: linkOf(r.names.driver_1_name, cur.driver_1_name, cur.driver_1_employee_id),
      driver_2_employee_id: linkOf(r.names.driver_2_name, cur.driver_2_name, cur.driver_2_employee_id),
      helper_1_employee_id: linkOf(r.names.helper_1_name, cur.helper_1_name, cur.helper_1_employee_id),
      helper_2_employee_id: linkOf(r.names.helper_2_name, cur.helper_2_name, cur.helper_2_employee_id),
      updated_at: new Date().toISOString(),
    })
    .where(eq(hr_trip_rows.id, id));
  await audit(c, { action: "hr.trip.row_edit", entityType: "hr_trip_row", entityId: id, summary: `Edited trip row ${r.tripDate}`, meta: { before: rowOut(cur), after: r } });
  return c.json({ ok: true });
});

const STALE = { error: "stale", message: "This row changed since the page was loaded. Look at it again, then choose." } as const;

hrTripPay.post("/trip-pay/rows/check", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const b = await readBody(c);
  const month = str(b.month);
  const sent = Array.isArray(b.rows) ? (b.rows as unknown[]) : [];
  const revOf = new Map<number, string>();
  for (const x of sent) {
    const { id, rev } = (x ?? {}) as { id?: unknown; rev?: unknown };
    if (Number.isSafeInteger(id) && typeof rev === "string") revOf.set(id as number, rev);
  }
  if (!PERIOD.test(month) || typeof b.checked !== "boolean" || !sent.length || sent.length > 2000 || revOf.size !== sent.length) {
    return c.json({ error: "validation_failed", message: "Pick the rows to check." }, 400);
  }
  const db = getDb(c.env);
  if (await tripMonthLocked(db, co.companyId, month)) return c.json(LOCKED(month), 409);
  const mine = and(eq(hr_trip_rows.company_id, co.companyId), eq(hr_trip_rows.trip_month, month), isNull(hr_trip_rows.removed_at));
  const byName = nameIndex(await companyPeople(db, co.companyId));
  const done = await db.transaction(async (tx) => {
    const rows = await tx.select().from(hr_trip_rows).where(and(mine, inArray(hr_trip_rows.id, [...revOf.keys()]))).for("update");
    const ok = rows.filter((r) => !b.checked || (rowRev(r) === revOf.get(r.id) && planningStateOf(r, byName).status !== "DIFFERS")).map((r) => r.id);
    const set = b.checked ? { checked_at: new Date().toISOString(), checked_by: c.get("user").id } : { checked_at: null, checked_by: null };
    if (ok.length) await tx.update(hr_trip_rows).set(set).where(and(mine, inArray(hr_trip_rows.id, ok)));
    return ok;
  });
  if (done.length) {
    await audit(c, { action: b.checked ? "hr.trip.check" : "hr.trip.uncheck", entityType: "hr_trip_month", entityId: month, summary: `${b.checked ? "Checked" : "Unchecked"} ${done.length} trip row(s) of ${month}`, meta: { rows: done } });
  }
  return c.json({ ok: true, done: done.length, skipped: revOf.size - done.length });
});

hrTripPay.post("/trip-pay/rows/:id/planning", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = intParam(c, "id");
  if (!id) return c.json({ error: "bad_id" }, 400);
  const b = await readBody(c);
  if (b.use !== "planning" && b.use !== "mine") return c.json({ error: "validation_failed", message: "Choose Planning's version or yours." }, 400);
  const db = getDb(c.env);
  const mine = and(eq(hr_trip_rows.company_id, co.companyId), eq(hr_trip_rows.id, id), isNull(hr_trip_rows.removed_at));
  const cur = (await db.select().from(hr_trip_rows).where(mine).limit(1)).at(0);
  if (!cur) return c.json({ error: "not_found_in_company" }, 404);
  if (await tripMonthLocked(db, co.companyId, cur.trip_month)) return c.json(LOCKED(cur.trip_month), 409);
  const { status, differs } = planningStateOf(cur, nameIndex(await companyPeople(db, co.companyId)));
  if (rowRev(cur) !== b.rev || (status !== "DIFFERS" && status !== "KEPT")) return c.json(STALE, 409);
  const now = new Date().toISOString();
  const { source: _s, source_ref: _r, ...content } = cur.source_row as SourceRow;
  const set = b.use === "planning" ? { ...content, hr_edited: false, source_kept_at: null, updated_at: now } : { hr_edited: true, source_kept_at: now, updated_at: now };
  const done = await db.update(hr_trip_rows).set(set).where(and(mine, eq(hr_trip_rows.updated_at, cur.updated_at), eq(hr_trip_rows.source_row_at, cur.source_row_at ?? now))).returning({ id: hr_trip_rows.id });
  if (!done.length) return c.json(STALE, 409);
  await audit(c, {
    action: b.use === "planning" ? "hr.trip.use_planning" : "hr.trip.keep_mine",
    entityType: "hr_trip_row",
    entityId: id,
    summary: `${b.use === "planning" ? "Took Planning's version of" : "Kept HR's version of"} trip row ${cur.trip_date} ${cur.doc_no}`,
    meta: { before: rowOut(cur), differs },
  });
  return c.json({ ok: true });
});

hrTripPay.delete("/trip-pay/rows/:id", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = intParam(c, "id");
  if (!id) return c.json({ error: "bad_id" }, 400);
  const db = getDb(c.env);
  const cur = (await db.select().from(hr_trip_rows).where(and(eq(hr_trip_rows.company_id, co.companyId), eq(hr_trip_rows.id, id))).limit(1)).at(0);
  if (!cur) return c.json({ error: "not_found_in_company" }, 404);
  if (await tripMonthLocked(db, co.companyId, cur.trip_month)) return c.json(LOCKED(cur.trip_month), 409);
  if (cur.source === "PLANNING") {
    const now = new Date().toISOString();
    await db.update(hr_trip_rows).set({ removed_at: now, hr_edited: true, updated_at: now }).where(and(eq(hr_trip_rows.company_id, co.companyId), eq(hr_trip_rows.id, id)));
  } else {
    await db.delete(hr_trip_rows).where(and(eq(hr_trip_rows.company_id, co.companyId), eq(hr_trip_rows.id, id)));
  }
  await audit(c, { action: "hr.trip.row_remove", entityType: "hr_trip_row", entityId: id, summary: `Removed trip row ${cur.trip_date}`, meta: rowOut(cur) });
  return c.json({ ok: true });
});

hrTripPay.put("/trip-pay/missed", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const b = await readBody(c);
  const month = str(b.month);
  const employeeId = Number(b.employeeId);
  const clear = b.missedDays === null;
  const days = Number(b.missedDays);
  if (!PERIOD.test(month) || !Number.isInteger(employeeId) || employeeId <= 0) return c.json({ error: "validation_failed", message: "Pick a driver and a month." }, 400);
  if (!clear && (!Number.isInteger(days) || days < 0 || days > 31)) return c.json({ error: "validation_failed", message: "Missed days: a whole number from 0 to 31." }, 400);
  const db = getDb(c.env);
  const emp = (await db.select({ id: hr_employees.id, emp_no: hr_employees.emp_no }).from(hr_employees).where(and(eq(hr_employees.company_id, co.companyId), eq(hr_employees.id, employeeId))).limit(1)).at(0);
  if (!emp) return c.json({ error: "not_found_in_company" }, 404);
  if (await tripMonthLocked(db, co.companyId, month)) return c.json(LOCKED(month), 409);
  if (clear) {
    await db.delete(hr_trip_missed_days).where(and(eq(hr_trip_missed_days.employee_id, employeeId), eq(hr_trip_missed_days.trip_month, month)));
  } else {
    const note = str(b.note) || null;
    const set = { missed_days: days, note, updated_at: new Date().toISOString(), updated_by: c.get("user").id };
    await db
      .insert(hr_trip_missed_days)
      .values({ company_id: co.companyId, employee_id: employeeId, trip_month: month, ...set })
      .onConflictDoUpdate({ target: [hr_trip_missed_days.employee_id, hr_trip_missed_days.trip_month], set });
  }
  await audit(c, { action: "hr.trip.missed", entityType: "hr_employee", entityId: employeeId, summary: `${emp.emp_no} missed days ${month}: ${clear ? "from punches" : days}` });
  return c.json({ ok: true });
});

const AMOUNT_LABEL = { commissionSen: "Commission", jobAllowanceSen: "Job allowances", outstationSen: "Outstation", overnightSen: "Overnight" } as const;

hrTripPay.put("/trip-pay/amounts", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const b = await readBody(c);
  const month = str(b.month);
  const employeeId = Number(b.employeeId);
  if (!PERIOD.test(month) || !Number.isInteger(employeeId) || employeeId <= 0) return c.json({ error: "validation_failed", message: "Pick a person and a month." }, 400);
  const sent = { commissionSen: b.commissionSen, jobAllowanceSen: b.jobAllowanceSen, outstationSen: b.outstationSen, overnightSen: b.overnightSen };
  const set: TripAmounts = { commissionSen: null, jobAllowanceSen: null, outstationSen: null, overnightSen: null };
  for (const k of Object.keys(AMOUNT_LABEL) as (keyof TripAmounts)[]) {
    const v = sent[k] === undefined ? "bad" : optionalSen(sent[k]);
    if (v === "bad") return c.json({ error: "validation_failed", message: `${AMOUNT_LABEL[k]} must be RM 0.00 or more, or left blank.` }, 400);
    set[k] = v;
  }
  const db = getDb(c.env);
  const emp = (await db.select({ emp_no: hr_employees.emp_no }).from(hr_employees).where(and(eq(hr_employees.company_id, co.companyId), eq(hr_employees.id, employeeId))).limit(1)).at(0);
  if (!emp) return c.json({ error: "not_found_in_company" }, 404);
  if (await tripMonthLocked(db, co.companyId, month)) return c.json(LOCKED(month), 409);
  const mine = and(eq(hr_trip_month_amounts.company_id, co.companyId), eq(hr_trip_month_amounts.employee_id, employeeId), eq(hr_trip_month_amounts.trip_month, month));
  const before = (await db.select().from(hr_trip_month_amounts).where(mine).limit(1)).at(0) ?? null;
  const note = str(b.note) || null;
  const clear = Object.values(set).every((v) => v == null);
  if (clear) {
    await db.delete(hr_trip_month_amounts).where(mine);
  } else {
    const values = {
      commission_sen: set.commissionSen,
      job_allowance_sen: set.jobAllowanceSen,
      outstation_sen: set.outstationSen,
      overnight_sen: set.overnightSen,
      note,
      updated_at: new Date().toISOString(),
      updated_by: c.get("user").id,
    };
    await db
      .insert(hr_trip_month_amounts)
      .values({ company_id: co.companyId, employee_id: employeeId, trip_month: month, ...values })
      .onConflictDoUpdate({ target: [hr_trip_month_amounts.company_id, hr_trip_month_amounts.employee_id, hr_trip_month_amounts.trip_month], set: values });
  }
  await audit(c, { action: "hr.trip.amounts", entityType: "hr_employee", entityId: employeeId, summary: `${emp.emp_no} trip pay amounts ${month}: ${clear ? "as worked out" : "set by HR"}`, meta: { before, after: { ...set, note } } });
  return c.json({ ok: true });
});


hrTripPay.get("/trip-rates", async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const rows = await getDb(c.env).select().from(hr_trip_rate_versions).where(eq(hr_trip_rate_versions.company_id, co.companyId)).orderBy(desc(hr_trip_rate_versions.effective_from));
  const versions = rows.map((r) => ({ id: r.id, effectiveFrom: r.effective_from, rates: normalizeTripRates(r.rates), note: r.note, createdAt: r.created_at }));
  const today = todayMyt();
  return c.json({ versions, defaults: DEFAULT_TRIP_RATES, effectiveToday: resolveTripRatesAsOf(versions, today), today, canManage: canManage(c) });
});

async function firstOpenDate(db: ReturnType<typeof getDb>, companyId: number): Promise<string | null> {
  const locked = [...(await lockedPeriods(db, companyId))].sort();
  return locked.length ? tripMonthBounds(locked[locked.length - 1]).last : null;
}

hrTripPay.post("/trip-rates", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const body = await readBody(c);
  const effectiveFrom = str(body.effectiveFrom);
  if (!YMD.test(effectiveFrom)) return c.json({ error: "validation_failed", message: "Pick the date the rates take effect." }, 400);
  if ((body.rates as { schema?: unknown } | null)?.schema !== 2) return c.json({ error: "validation_failed", message: "Reload the page: the rates form is out of date." }, 400);
  const rates = { ...normalizeTripRates(body.rates), legacy: null };
  const problem = tripRatesProblem(rates);
  if (problem) return c.json({ error: "validation_failed", message: problem }, 400);
  const db = getDb(c.env);
  const frozenThrough = await firstOpenDate(db, co.companyId);
  if (frozenThrough && effectiveFrom <= frozenThrough) return c.json({ error: "locked", message: `Payroll is approved through ${frozenThrough}; start the rates after it.` }, 409);
  const note = str(body.note) || null;
  const by = c.get("user").id;
  const [row] = await db
    .insert(hr_trip_rate_versions)
    .values({ company_id: co.companyId, effective_from: effectiveFrom, rates, note, created_by: by })
    .onConflictDoUpdate({ target: [hr_trip_rate_versions.company_id, hr_trip_rate_versions.effective_from], set: { rates, note, created_by: by, created_at: new Date().toISOString() } })
    .returning({ id: hr_trip_rate_versions.id });
  await audit(c, { action: "hr.trip_rates.schedule", entityType: "hr_trip_rate_version", entityId: row.id, summary: `Trip rates from ${effectiveFrom}`, meta: rates });
  return c.json({ id: row.id, effectiveFrom, rates }, 201);
});

hrTripPay.delete("/trip-rates/:id", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = intParam(c, "id");
  if (!id) return c.json({ error: "bad_id" }, 400);
  const db = getDb(c.env);
  const frozenThrough = (await firstOpenDate(db, co.companyId)) ?? "0000-00-00";
  const done = await db
    .delete(hr_trip_rate_versions)
    .where(and(eq(hr_trip_rate_versions.company_id, co.companyId), eq(hr_trip_rate_versions.id, id), gt(hr_trip_rate_versions.effective_from, frozenThrough)))
    .returning({ effective_from: hr_trip_rate_versions.effective_from });
  if (!done.length) return c.json({ error: "in_force", message: "Rates an approved payroll was worked out with cannot be removed." }, 409);
  await audit(c, { action: "hr.trip_rates.remove", entityType: "hr_trip_rate_version", entityId: id, summary: `Removed trip rates from ${done[0].effective_from}` });
  return c.json({ ok: true });
});


hrTripPay.get("/allowances", async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const period = c.req.query("period") ?? todayMyt().slice(0, 7);
  if (!PERIOD.test(period)) return c.json({ error: "bad_period", message: "Pick a month." }, 400);
  const rows = await getDb(c.env)
    .select({ a: hr_allowances, emp_no: hr_employees.emp_no, name: hr_employees.name })
    .from(hr_allowances)
    .innerJoin(hr_employees, eq(hr_employees.id, hr_allowances.employee_id))
    .where(and(eq(hr_allowances.company_id, co.companyId), lte(hr_allowances.from_period, period), or(isNull(hr_allowances.until_period), gte(hr_allowances.until_period, period))))
    .orderBy(asc(hr_employees.emp_no), asc(hr_allowances.id));
  const out = rows.map(({ a, emp_no, name }) => ({
    id: a.id,
    employeeId: a.employee_id,
    empNo: emp_no,
    name,
    kind: a.kind,
    label: ALLOWANCE_LABEL[a.kind as AllowanceKind],
    amountSen: Number(a.amount_sen),
    fromPeriod: a.from_period,
    untilPeriod: a.until_period,
    note: a.note,
  }));
  return c.json({
    period,
    allowances: out,
    paidSen: out.filter((a) => a.kind !== "BACKPAY").reduce((s, a) => s + a.amountSen, 0),
    deductedSen: out.filter((a) => a.kind === "BACKPAY").reduce((s, a) => s + a.amountSen, 0),
    locked: (await lockedPeriods(getDb(c.env), co.companyId)).has(period),
    canManage: canManage(c),
  });
});

function parseAllowance(b: Record<string, unknown>): { employeeId: number; kind: AllowanceKind; amountSen: number; fromPeriod: string; untilPeriod: string | null; note: string | null } | string {
  const employeeId = Number(b.employeeId);
  if (!Number.isInteger(employeeId) || employeeId <= 0) return "Pick the employee.";
  const kind = ALLOWANCE_KINDS.includes(b.kind as AllowanceKind) ? (b.kind as AllowanceKind) : null;
  if (!kind) return "Pick the kind of allowance.";
  const amountSen = Number(b.amountSen);
  if (!Number.isInteger(amountSen) || amountSen <= 0) return "The amount must be above RM 0.00.";
  const fromPeriod = str(b.fromPeriod);
  if (!PERIOD.test(fromPeriod)) return "Pick the first month.";
  const untilPeriod = b.untilPeriod === null || b.untilPeriod === "" || b.untilPeriod === undefined ? null : str(b.untilPeriod);
  if (untilPeriod !== null && (!PERIOD.test(untilPeriod) || untilPeriod < fromPeriod)) return "The last month cannot be before the first.";
  return { employeeId, kind, amountSen, fromPeriod, untilPeriod, note: str(b.note) || null };
}

async function lockedIn(c: Ctx, companyId: number, from: string, until: string | null): Promise<string | null> {
  const locked = [...(await lockedPeriods(getDb(c.env), companyId))].sort();
  return locked.find((p) => p >= from && (until === null || p <= until)) ?? null;
}

hrTripPay.post("/allowances", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const a = parseAllowance(await readBody(c));
  if (typeof a === "string") return c.json({ error: "validation_failed", message: a }, 400);
  const db = getDb(c.env);
  const emp = (await db.select({ emp_no: hr_employees.emp_no }).from(hr_employees).where(and(eq(hr_employees.company_id, co.companyId), eq(hr_employees.id, a.employeeId))).limit(1)).at(0);
  if (!emp) return c.json({ error: "not_found_in_company" }, 404);
  const hit = await lockedIn(c, co.companyId, a.fromPeriod, a.untilPeriod);
  if (hit) return c.json(LOCKED(hit), 409);
  const [row] = await db
    .insert(hr_allowances)
    .values({ company_id: co.companyId, employee_id: a.employeeId, kind: a.kind, amount_sen: a.amountSen, from_period: a.fromPeriod, until_period: a.untilPeriod, note: a.note, created_by: c.get("user").id })
    .returning({ id: hr_allowances.id });
  await audit(c, { action: "hr.allowance.create", entityType: "hr_employee", entityId: a.employeeId, summary: `${emp.emp_no} ${ALLOWANCE_LABEL[a.kind]} from ${a.fromPeriod}`, meta: a });
  return c.json({ id: row.id }, 201);
});

hrTripPay.patch("/allowances/:id", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = intParam(c, "id");
  if (!id) return c.json({ error: "bad_id" }, 400);
  const db = getDb(c.env);
  const cur = (await db.select().from(hr_allowances).where(and(eq(hr_allowances.company_id, co.companyId), eq(hr_allowances.id, id))).limit(1)).at(0);
  if (!cur) return c.json({ error: "not_found_in_company" }, 404);
  const a = parseAllowance({ ...(await readBody(c)), employeeId: cur.employee_id });
  if (typeof a === "string") return c.json({ error: "validation_failed", message: a }, 400);
  const hit = (await lockedIn(c, co.companyId, cur.from_period, cur.until_period)) ?? (await lockedIn(c, co.companyId, a.fromPeriod, a.untilPeriod));
  if (hit) {
    const onlyEndMoves = a.kind === cur.kind && a.amountSen === Number(cur.amount_sen) && a.fromPeriod === cur.from_period && a.untilPeriod !== null && a.untilPeriod >= hit;
    const lockedAfter = await lockedIn(c, co.companyId, a.untilPeriod ?? "9999-12", null);
    if (!onlyEndMoves || lockedAfter) return c.json({ error: "locked", message: `Payroll ${hit} is approved and paid this allowance. Set its last month instead, or add a new line.` }, 409);
  }
  await db
    .update(hr_allowances)
    .set({ kind: a.kind, amount_sen: a.amountSen, from_period: a.fromPeriod, until_period: a.untilPeriod, note: a.note, updated_at: new Date().toISOString() })
    .where(eq(hr_allowances.id, id));
  await audit(c, { action: "hr.allowance.edit", entityType: "hr_employee", entityId: cur.employee_id, summary: `Allowance ${id} edited`, meta: a });
  return c.json({ ok: true });
});

hrTripPay.delete("/allowances/:id", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = intParam(c, "id");
  if (!id) return c.json({ error: "bad_id" }, 400);
  const db = getDb(c.env);
  const cur = (await db.select().from(hr_allowances).where(and(eq(hr_allowances.company_id, co.companyId), eq(hr_allowances.id, id))).limit(1)).at(0);
  if (!cur) return c.json({ error: "not_found_in_company" }, 404);
  const hit = await lockedIn(c, co.companyId, cur.from_period, cur.until_period);
  if (hit) return c.json({ error: "locked", message: `Payroll ${hit} is approved and paid this allowance. Set its last month instead.` }, 409);
  await db.delete(hr_allowances).where(eq(hr_allowances.id, id));
  await audit(c, { action: "hr.allowance.remove", entityType: "hr_employee", entityId: cur.employee_id, summary: `Allowance ${id} removed` });
  return c.json({ ok: true });
});
