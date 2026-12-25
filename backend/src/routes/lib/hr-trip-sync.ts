import { and, eq, inArray, sql } from "drizzle-orm";
import type { Env } from "../../types";
import { getDb } from "../../db/client";
import { companies, hr_employees, hr_trip_row_changes, hr_trip_rows, hr_trip_sync_state } from "../../db/schema";
import { tripMonthBounds, tripMonthOf } from "../../scm/shared/hr-trip-pay";
import { dropOutstationAutoOt } from "./hr-ot-outstation";
import { planningDiff, type Comparable, type TripChange, type TripChangeKind } from "./hr-trip-planning";
import { changedSourceDays, planningRows, rowHrEdited, tripMonthLocked, tripPaySisterCompanies, type Person, type SourceRow } from "./hr-trip-store";

type Db = ReturnType<typeof getDb>;
type RowRecord = typeof hr_trip_rows.$inferSelect;

const CONTENT: ReadonlyArray<keyof SourceRow> = [
  "trip_date",
  "doc_no",
  "transfer_to",
  "ref_no",
  "kind",
  "job_type",
  "event_type",
  "local_total_sen",
  "state",
  "postcode",
  "lorry_plate",
  "trip_ref",
  "venue_key",
  "driver_1_name",
  "driver_2_name",
  "helper_1_name",
  "helper_2_name",
  "driver_1_employee_id",
  "driver_2_employee_id",
  "helper_1_employee_id",
  "helper_2_employee_id",
];

export type StoredRow = Pick<RowRecord, "id" | "source" | "source_ref" | "hr_edited" | "created_at" | "updated_at" | "source_missing_at" | "removed_at" | "source_row"> &
  Record<(typeof CONTENT)[number], unknown>;

const sameContent = (a: Partial<Record<keyof SourceRow, unknown>>, b: Partial<Record<keyof SourceRow, unknown>>) => CONTENT.every((k) => String(a[k] ?? "") === String(b[k] ?? ""));

const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

type DayStop = Partial<Record<keyof SourceRow, unknown>> & { source_ref: string | null; trip_date: string };

/** The days of a trip month the nightly read touches: yesterday, the older days
 *  whose source changed (`changed`, or every day when there is no watermark yet),
 *  and the days whose stops, or anything they say, differ from the stored Planning
 *  rows (a service case or a crew name carries no change date). Never today or
 *  later. Pure. */
export function selectSyncDays(input: {
  first: string;
  last: string;
  yesterday: string;
  changed: ReadonlySet<string> | "all";
  stored: ReadonlyArray<DayStop>;
  source: ReadonlyArray<DayStop>;
}): Set<string> {
  const cap = input.last < input.yesterday ? input.last : input.yesterday;
  const days = new Set<string>();
  if (cap < input.first) return days;
  if (input.yesterday >= input.first && input.yesterday <= input.last) days.add(input.yesterday);
  for (let d = input.first; d <= cap; d = addDays(d, 1)) if (input.changed === "all" || input.changed.has(d)) days.add(d);
  const refs = (list: ReadonlyArray<DayStop>) => {
    const m = new Map<string, string[]>();
    for (const r of list) if (r.source_ref) m.set(r.trip_date, [...(m.get(r.trip_date) ?? []), JSON.stringify([r.source_ref, ...CONTENT.map((k) => String(r[k] ?? ""))])]);
    return m;
  };
  const a = refs(input.stored);
  const b = refs(input.source);
  for (const d of new Set([...a.keys(), ...b.keys()])) {
    if (d < input.first || d > cap) continue;
    if ((a.get(d) ?? []).sort().join(",") !== (b.get(d) ?? []).sort().join(",")) days.add(d);
  }
  return days;
}

type Noted = { id: number; row: SourceRow; changes: TripChange[] };
export type SyncPlan = {
  inserts: SourceRow[];
  updates: Noted[];
  noted: Noted[];
  flag: number[];
  unflag: number[];
};

/** What to write so the stored Planning rows match the source on `days` (null =
 *  every day). A stored row and a source row pair up by source_ref, whichever
 *  side's date is in `days`. HR-edited and HR-removed rows are never rewritten;
 *  what Planning says of an HR-edited one is noted beside it. A row never compared
 *  before is noted whatever its day. `noted` writes what Planning says beside the
 *  row and leaves the row as it is. Pure. */
export function planSync(stored: ReadonlyArray<StoredRow>, source: ReadonlyArray<SourceRow>, days: ReadonlySet<string> | null): SyncPlan {
  const inDays = (d: unknown) => days == null || days.has(String(d));
  const plan: SyncPlan = { inserts: [], updates: [], noted: [], flag: [], unflag: [] };
  const storedBy = new Map<string, StoredRow>();
  for (const r of stored) if (r.source === "PLANNING" && r.source_ref && !storedBy.has(r.source_ref)) storedBy.set(r.source_ref, r);
  const sourceRefs = new Set(source.map((s) => s.source_ref));
  for (const s of source) {
    const cur = storedBy.get(s.source_ref);
    if (!cur) {
      if (inDays(s.trip_date)) plan.inserts.push(s);
      continue;
    }
    const removed = cur.removed_at != null;
    const edited = rowHrEdited({ ...cur, job_type: cur.job_type as string | null });
    const same = sameContent(cur, s);
    const before = cur.source_row as SourceRow | null;
    if (!inDays(s.trip_date) && !inDays(cur.trip_date)) {
      if (!removed && before == null && (edited || same)) plan.noted.push({ id: cur.id, row: s, changes: [] });
      continue;
    }
    if (!removed && !edited && !same) {
      plan.updates.push({ id: cur.id, row: s, changes: planningDiff(cur as Comparable, s) });
      continue;
    }
    if (!removed && (before == null || !sameContent(before, s))) plan.noted.push({ id: cur.id, row: s, changes: before == null ? [] : planningDiff(before, s) });
    if (cur.source_missing_at != null) plan.unflag.push(cur.id);
  }
  for (const [ref, cur] of storedBy) {
    if (sourceRefs.has(ref) || cur.source_missing_at != null || cur.removed_at != null || !inDays(cur.trip_date)) continue;
    plan.flag.push(cur.id);
  }
  return plan;
}

export type SyncResult = { month: string; skipped: "locked" | "pasted" | null; days: number; added: number; updated: number; flagged: number };

async function companyPeople(db: Db, companyId: number): Promise<Person[]> {
  return db
    .select({
      id: hr_employees.id,
      empNo: hr_employees.emp_no,
      name: hr_employees.name,
      tripNames: hr_employees.trip_names,
      userId: hr_employees.user_id,
      joinDate: hr_employees.join_date,
      resignedOn: hr_employees.resigned_on,
    })
    .from(hr_employees)
    .where(eq(hr_employees.company_id, companyId));
}

async function writeSyncPlan(db: Db, companyId: number, month: string, plan: SyncPlan, by: number | null): Promise<void> {
  const now = new Date().toISOString();
  const mine = (ids: number[]) => and(eq(hr_trip_rows.company_id, companyId), inArray(hr_trip_rows.id, ids));
  const unchecked = { checked_at: null, checked_by: null };
  const log: { row_id: number; kind: TripChangeKind; changes: TripChange[] }[] = [
    ...plan.updates.filter((u) => u.changes.length).map((u) => ({ row_id: u.id, kind: "APPLIED" as const, changes: u.changes })),
    ...plan.noted.filter((n) => n.changes.length).map((n) => ({ row_id: n.id, kind: "HELD" as const, changes: n.changes })),
    ...plan.flag.map((id) => ({ row_id: id, kind: "GONE" as const, changes: [] })),
    ...plan.unflag.map((id) => ({ row_id: id, kind: "BACK" as const, changes: [] })),
  ];
  await db.transaction(async (tx) => {
    for (let i = 0; i < plan.inserts.length; i += 200) {
      await tx.insert(hr_trip_rows).values(plan.inserts.slice(i, i + 200).map((r) => ({ ...r, company_id: companyId, trip_month: month, created_by: by, source_row: r, source_row_at: now })));
    }
    for (const u of plan.updates) {
      const { source: _s, source_ref: _r, ...set } = u.row;
      await tx
        .update(hr_trip_rows)
        .set({ ...set, source_row: u.row, source_row_at: now, source_kept_at: null, source_missing_at: null, updated_at: now, ...(u.changes.length ? unchecked : {}) })
        .where(mine([u.id]));
    }
    for (let i = 0; i < plan.noted.length; i += 200) {
      const batch = plan.noted.slice(i, i + 200).map((n) => ({ id: n.id, changed: n.changes.length > 0, source_row: n.row }));
      await tx.execute(sql`
        UPDATE public.hr_trip_rows t
           SET source_row = v.source_row, source_row_at = ${now}::timestamptz,
               source_kept_at = CASE WHEN v.changed THEN NULL ELSE t.source_kept_at END,
               checked_at = CASE WHEN v.changed THEN NULL ELSE t.checked_at END,
               checked_by = CASE WHEN v.changed THEN NULL ELSE t.checked_by END
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::text::jsonb) AS v(id bigint, changed boolean, source_row jsonb)
         WHERE t.id = v.id AND t.company_id = ${companyId}`);
    }
    if (plan.flag.length) await tx.update(hr_trip_rows).set({ source_missing_at: now, ...unchecked }).where(mine(plan.flag));
    if (plan.unflag.length) await tx.update(hr_trip_rows).set({ source_missing_at: null, ...unchecked }).where(mine(plan.unflag));
    for (let i = 0; i < log.length; i += 200) {
      await tx.insert(hr_trip_row_changes).values(log.slice(i, i + 200).map((l) => ({ ...l, company_id: companyId, changed_at: now })));
    }
  });
}

/** Read the month's source and apply the non-destructive rules. `mode: "all"`
 *  (the button) covers every day of the month; "nightly" only selectSyncDays,
 *  with `since` the company's watermark (null = never run). */
export async function syncTripMonth(
  db: Db,
  companyId: number,
  month: string,
  opts: { mode: "all" | "nightly"; yesterday: string; since: string | null; by: number | null },
): Promise<SyncResult> {
  const none = (skipped: SyncResult["skipped"]): SyncResult => ({ month, skipped, days: 0, added: 0, updated: 0, flagged: 0 });
  if (await tripMonthLocked(db, companyId, month)) return none("locked");
  const stored = await db.select().from(hr_trip_rows).where(and(eq(hr_trip_rows.company_id, companyId), eq(hr_trip_rows.trip_month, month)));
  if (opts.mode === "nightly" && stored.some((r) => r.source === "SHEET")) return none("pasted");
  const people = await companyPeople(db, companyId);
  const companies = [companyId, ...tripPaySisterCompanies(companyId)];
  const source = (await Promise.all(companies.map((cid) => planningRows(db, cid, month, people)))).flat();
  const { first, last } = tripMonthBounds(month);
  let days: Set<string> | null = null;
  if (opts.mode === "nightly") {
    let changed: ReadonlySet<string> | "all" = "all";
    if (opts.since) {
      const since = opts.since;
      const sets = await Promise.all(companies.map((cid) => changedSourceDays(db, cid, first, last, since)));
      changed = new Set(sets.flatMap((s) => [...s]));
    }
    days = selectSyncDays({ first, last, yesterday: opts.yesterday, changed, stored: stored.filter((r) => r.source === "PLANNING"), source });
  }
  const plan = planSync(stored, source, days);
  await writeSyncPlan(db, companyId, month, plan, opts.by);
  return { month, skipped: null, days: days ? days.size : -1, added: plan.inserts.length, updated: plan.updates.length, flagged: plan.flag.length };
}

/** The open trip months the nightly read looks at: yesterday's and the one before. */
export function nightlyMonths(yesterday: string): string[] {
  const m = tripMonthOf(yesterday);
  const [y, mm] = m.split("-").map(Number);
  const prev = mm === 1 ? `${y - 1}-12` : `${y}-${String(mm - 1).padStart(2, "0")}`;
  return [prev, m];
}

/** The 00:05 MYT run, every company. One company's failure does not stop the rest. */
export async function runNightlyTripSync(env: Env, scheduledTime: number): Promise<{ companies: number; results: string[] }> {
  const db = getDb(env);
  const startedAt = new Date().toISOString();
  const yesterday = new Date(scheduledTime + 8 * 3600000 - 86400000).toISOString().slice(0, 10);
  const ids = (await db.select({ id: companies.id }).from(companies)).map((c) => Number(c.id));
  const results: string[] = [];
  for (const companyId of ids) {
    try {
      const state = (await db.select().from(hr_trip_sync_state).where(eq(hr_trip_sync_state.company_id, companyId)).limit(1)).at(0);
      const out: SyncResult[] = [];
      for (const month of nightlyMonths(yesterday)) out.push(await syncTripMonth(db, companyId, month, { mode: "nightly", yesterday, since: state?.watermark ?? null, by: null }));
      const withdrawn = await dropOutstationAutoOt(db, companyId, yesterday);
      const summary = out.map((r) => (r.skipped ? `${r.month} ${r.skipped}` : `${r.month} ${r.days}d +${r.added} ~${r.updated} !${r.flagged}`)).join("; ");
      const set = { watermark: startedAt, last_run_at: startedAt, last_summary: summary, updated_at: startedAt };
      await db.insert(hr_trip_sync_state).values({ company_id: companyId, ...set }).onConflictDoUpdate({ target: hr_trip_sync_state.company_id, set });
      results.push(`${companyId}: ${summary}${withdrawn ? `; outstation OT withdrawn ${withdrawn}` : ""}`);
    } catch (e) {
      results.push(`${companyId}: failed ${String((e as Error).message).slice(0, 160)}`);
    }
  }
  return { companies: ids.length, results };
}
