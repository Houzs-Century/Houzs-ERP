import { and, eq, gte, isNotNull, sql } from "drizzle-orm";
import type { Env } from "../../types";
import { getDb, type DB } from "../../db/client";
import { hr_attendance, hr_employees } from "../../db/schema";
import { demoCompanyId } from "../../services/demoCompany";
import { asDate } from "./hr-attendance-view";
import { normalizeSegments } from "./hr-attendance-segments";

export const HRIS_ATTENDANCE_URL = "https://api.hrms.houzscentury.com/integrations/erp/attendance";
export const HRIS_MIN_KEY_LENGTH = 32;
export const HRIS_BATCH = 100;
export const HRIS_WINDOW_DAYS = 2;
export const HRIS_TIMEOUT_MS = 30_000;

export type HrisRecord = { employee_no: string; clock_in: string; clock_out?: string };

export type HrisSourceRow = {
  company_id: number;
  emp_no: string;
  clock_in_at: string | null;
  clock_out_at: string | null;
  segments: unknown;
};

export type HrisPushResult = {
  state: "off" | "sent";
  records: number;
  saved: number;
  updated: number;
  duplicates: number;
  rejected: number;
  ambiguous: number;
  reasons: string[];
};

/** The first Malaysia work date the push covers: today and the days before it in the window. */
export function hrisWindowStart(now: Date): string {
  return new Date(now.getTime() + 8 * 3600_000 - HRIS_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
}

/** One HRIS record per clock pair. An employee number used in more than one company is left out, since HRIS matches on the number alone; its clock records come back as `shared`. */
export function buildHrisRecords(rows: ReadonlyArray<HrisSourceRow>): { records: HrisRecord[]; ambiguous: string[]; shared: HrisRecord[] } {
  const companiesByNo = new Map<string, Set<number>>();
  for (const r of rows) {
    const no = r.emp_no.trim().toUpperCase();
    const set = companiesByNo.get(no) ?? new Set<number>();
    set.add(r.company_id);
    companiesByNo.set(no, set);
  }
  const ambiguous = [...companiesByNo].filter(([, set]) => set.size > 1).map(([no]) => no).sort();
  const skip = new Set(ambiguous);
  const iso = (v: string) => (v.includes("T") ? new Date(v) : asDate(v)).toISOString();
  const records: HrisRecord[] = [];
  const shared: HrisRecord[] = [];
  for (const r of rows) {
    const employee_no = r.emp_no.trim().toUpperCase();
    if (!employee_no) continue;
    const into = skip.has(employee_no) ? shared : records;
    const segments = normalizeSegments(r.segments);
    const pairs = segments.length
      ? segments.map((s) => ({ in: s.in.at, out: s.out ? s.out.at : null }))
      : r.clock_in_at
        ? [{ in: r.clock_in_at, out: r.clock_out_at }]
        : [];
    for (const p of pairs) {
      into.push(p.out ? { employee_no, clock_in: iso(p.in), clock_out: iso(p.out) } : { employee_no, clock_in: iso(p.in) });
    }
  }
  return { records, ambiguous, shared };
}

type HrisReply = {
  saved?: number; updated?: number; duplicates?: number;
  rejected?: Array<{ index?: number; employee_no?: string | null; reason?: string }>;
};

export type RefusedClock = { key: string; reason: string };

/** One clock record, the same in every run: the staff number and the clock-in time. */
export const clockKey = (r: Pick<HrisRecord, "employee_no" | "clock_in">) => `${r.employee_no}|${r.clock_in}`;

const SHARED_NUMBER = "This staff number is used in more than one company, so HR cannot tell whose clock record it is";

/** The records HRIS said no to, each with its own reason. */
export function refusedClocks(batch: ReadonlyArray<HrisRecord>, rejected: HrisReply["rejected"]): RefusedClock[] {
  return (rejected ?? []).map((r) => {
    const record = r.index == null ? undefined : batch[r.index];
    return { key: record ? clockKey(record) : String(r.employee_no ?? "unknown"), reason: r.reason ?? "HR gave no reason" };
  });
}

/** What to do with the open refused records after a full run: taken by HR now, or gone because the clock time was corrected.
 *  A record from before the days this run sent, or one without a clock-in, stays open for a person. */
export function settleRefused(
  openKeys: ReadonlyArray<string>,
  run: { sentKeys: ReadonlySet<string>; refusedKeys: ReadonlySet<string>; coveredFrom: string },
): { taken: string[]; gone: string[] } {
  const taken: string[] = [];
  const gone: string[] = [];
  for (const key of openKeys) {
    if (run.refusedKeys.has(key)) continue;
    const clockIn = key.split("|").at(1);
    if (run.sentKeys.has(key)) taken.push(key);
    else if (clockIn !== undefined && clockIn >= run.coveredFrom) gone.push(key);
  }
  return { taken, gone };
}

async function saveRefused(db: DB, refused: RefusedClock[], sentKeys: ReadonlySet<string>, coveredFrom: string): Promise<void> {
  // company-scope: the clock push is cross-company; one row per staff number and clock-in
  const open = await db.execute<{ item_key: string }>(sql`
    SELECT item_key FROM scm.transfer_log WHERE transfer = 'hris_clock' AND status = 'refused'`);
  const { taken, gone } = settleRefused([...open].map((r) => r.item_key), { sentKeys, refusedKeys: new Set(refused.map((r) => r.key)), coveredFrom });
  const list = (keys: string[]) => sql.join(keys.map((k) => sql`${k}`), sql`, `);
  if (taken.length) {
    // company-scope: the clock push is cross-company; the staff number and clock-in name one record
    await db.execute(sql`UPDATE scm.transfer_log SET status = 'sent', sent_at = now(), updated_at = now()
      WHERE transfer = 'hris_clock' AND status = 'refused' AND item_key IN (${list(taken)})`);
  }
  if (gone.length) {
    // company-scope: the clock push is cross-company; the staff number and clock-in name one record
    await db.execute(sql`UPDATE scm.transfer_log SET status = 'closed', closed_at = now(), updated_at = now()
      WHERE transfer = 'hris_clock' AND status = 'refused' AND item_key IN (${list(gone)})`);
  }
  for (const r of refused) {
    // company-scope: the clock push is cross-company; the staff number and clock-in name one record
    await db.execute(sql`INSERT INTO scm.transfer_log (transfer, item_key, status, reason)
      VALUES ('hris_clock', ${r.key}, 'refused', ${r.reason.slice(0, 300)})
      ON CONFLICT (transfer, item_key) DO UPDATE
        SET status = 'refused', reason = excluded.reason, updated_at = now(), sent_at = NULL, closed_at = NULL, closed_by = NULL
        WHERE transfer_log.reason IS DISTINCT FROM excluded.reason OR transfer_log.status NOT IN ('refused', 'closed')`);
  }
}

/** Sends the clock records of the last days to HRIS (Houzs-HRIS docs/erp-attendance.md). Off until HRIS_ATTENDANCE_KEY is set. Resending is safe: HRIS answers "duplicate".
 *  Each record HRIS refuses is kept with its reason until HRIS takes it or a person deals with it. */
export async function runHrisAttendancePush(env: Env, now: Date, fetchFn: typeof fetch): Promise<HrisPushResult> {
  const result: HrisPushResult = { state: "off", records: 0, saved: 0, updated: 0, duplicates: 0, rejected: 0, ambiguous: 0, reasons: [] };
  const key = (env.HRIS_ATTENDANCE_KEY ?? "").trim();
  if (key.length < HRIS_MIN_KEY_LENGTH) return result;
  const url = (env.HRIS_ATTENDANCE_URL ?? "").trim() || HRIS_ATTENDANCE_URL;
  const demo = await demoCompanyId(env);
  if (demo === "unknown") throw new Error("the demo company could not be read, so nothing was sent to HRIS");

  const db = getDb(env);
  const rows = await db
    .select({
      company_id: hr_attendance.company_id,
      emp_no: hr_employees.emp_no,
      clock_in_at: hr_attendance.clock_in_at,
      clock_out_at: hr_attendance.clock_out_at,
      segments: hr_attendance.segments,
    })
    .from(hr_attendance)
    .innerJoin(hr_employees, and(eq(hr_employees.id, hr_attendance.employee_id), eq(hr_employees.company_id, hr_attendance.company_id)))
    .where(and(gte(hr_attendance.work_date, hrisWindowStart(now)), isNotNull(hr_attendance.clock_in_at)));

  const { records, ambiguous, shared } = buildHrisRecords(rows.filter((r) => r.company_id !== demo));
  result.state = "sent";
  result.records = records.length;
  result.ambiguous = ambiguous.length;
  const reasons = new Map<string, number>();
  const refused: RefusedClock[] = shared.map((r) => ({ key: clockKey(r), reason: SHARED_NUMBER }));
  for (let i = 0; i < records.length; i += HRIS_BATCH) {
    const batch = records.slice(i, i + HRIS_BATCH);
    const res = await fetchFn(url, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ records: batch }),
      signal: AbortSignal.timeout(HRIS_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HRIS answered HTTP ${res.status}${res.status === 401 ? " (the key does not match HRIS)" : res.status === 503 ? " (HRIS has no key set)" : ""}`);
    const reply: HrisReply = await res.json();
    result.saved += Number(reply.saved ?? 0);
    result.updated += Number(reply.updated ?? 0);
    result.duplicates += Number(reply.duplicates ?? 0);
    for (const r of refusedClocks(batch, reply.rejected)) {
      result.rejected += 1;
      refused.push(r);
      reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1);
    }
  }
  const coveredFrom = new Date(Date.parse(`${hrisWindowStart(now)}T00:00:00+08:00`) + 86_400_000).toISOString();
  await saveRefused(db, refused, new Set(records.map(clockKey)), coveredFrom);
  result.reasons = [...reasons].map(([reason, n]) => `${n}x ${reason}`);
  return result;
}
