import { sql } from "drizzle-orm";
import type { DB } from "../../db/client";
import { hrisWindowStart } from "./hr-hris-push";

export type RefusedClockRecord = {
  id: string;
  empNo: string;
  name: string | null;
  clockIn: string | null;
  workDate: string | null;
  why: string;
  next: string;
};

type Said = { why: string; next: string; fixHere: boolean };

const SAYS: ReadonlyArray<readonly [RegExp, Said]> = [
  [/longer than (\d+) hours/i, { why: "The shift is longer than 16 hours, so Houzs HR did not take it.", next: "Ask when they left and correct the clock-out of that day.", fixHere: true }],
  [/clock_out must be after|clock_out is in the future/i, { why: "The clock-out time is wrong.", next: "Correct the clock-out of that day.", fixHere: true }],
  [/clock_in is in the future/i, { why: "The clock-in time is in the future.", next: "Correct the clock-in of that day.", fixHere: true }],
  [/had left or is archived/i, { why: "Houzs HR shows this person as left, but they clocked in here.", next: "If they still work here, make them active again in Houzs HR. If they left, switch off their access here and press Dealt with.", fixHere: false }],
  [/more than one company/i, { why: "Two companies use the same staff number, so Houzs HR cannot tell whose record it is.", next: "Give one of them a new staff number, here and in Houzs HR.", fixHere: false }],
  [/belongs to another company|in this company in HRMS/i, { why: "In Houzs HR this staff number belongs to another company.", next: "Check the person's company and staff number here and in Houzs HR. They must be the same.", fixHere: false }],
  [/no employee with this number/i, { why: "Houzs HR has nobody with this staff number.", next: "Add the person in Houzs HR, or correct the staff number here.", fixHere: false }],
  [/different clock-out/i, { why: "Houzs HR already has another clock-out time for this shift.", next: "Ask which time is right and correct the wrong one.", fixHere: false }],
  [/recorded another way|overlaps a record/i, { why: "Houzs HR already has a record for the same hours.", next: "Check the day in Houzs HR. If it is right there, press Dealt with.", fixHere: false }],
  [/still open/i, { why: "Houzs HR has an earlier record of that day with no clock-out.", next: "Close that record in Houzs HR.", fixHere: false }],
  [/days old/i, { why: "The record is too old for Houzs HR to take.", next: "Enter the day in Houzs HR by hand, then press Dealt with.", fixHere: false }],
  [/employee_no is missing|not valid/i, { why: "The staff number is missing or not written correctly.", next: "Correct the staff number here.", fixHere: false }],
];
const OTHER: Said = { why: "Houzs HR could not save this record.", next: "Check the day here and in Houzs HR.", fixHere: false };
const BY_HAND = /\b(by hand|press Dealt with)\b/;

export function refusedClockReason(raw: string | null, stillSent: boolean): { why: string; next: string } {
  const text = (raw ?? "").trim();
  const said = SAYS.find(([re]) => re.test(text))?.[1] ?? OTHER;
  if (BY_HAND.test(said.next)) return { why: said.why, next: said.next };
  const after = stillSent
    ? "It is then sent again by itself and this line goes away."
    : "This day is too far back to be sent again, so check or enter it in Houzs HR too, then press Dealt with.";
  return { why: said.why, next: `${said.next} ${after}` };
}

type Row = { id: string; item_key: string; reason: string | null; name: string | null };

export function refusedClockOf(r: Row, now: Date): RefusedClockRecord {
  const [empNo = "", clockIn] = r.item_key.split("|");
  const at = clockIn ? Date.parse(clockIn) : NaN;
  const workDate = Number.isNaN(at) ? null : new Date(at + 8 * 3_600_000).toISOString().slice(0, 10);
  return {
    id: r.id, empNo, name: r.name, clockIn: Number.isNaN(at) ? null : new Date(at).toISOString(), workDate,
    ...refusedClockReason(r.reason, workDate !== null && workDate >= hrisWindowStart(now)),
  };
}

const empNoOf = sql`split_part(t.item_key, '|', 1)`;
const inThisCompany = (companyId: number) => sql`(
  EXISTS (SELECT 1 FROM hr_employees e WHERE e.company_id = ${companyId} AND upper(trim(e.emp_no)) = ${empNoOf})
  OR NOT EXISTS (SELECT 1 FROM hr_employees e WHERE upper(trim(e.emp_no)) = ${empNoOf}))`;

export async function readRefusedClocks(db: DB, companyId: number, now: Date): Promise<RefusedClockRecord[]> {
  // company-scope: a row carries no company; inThisCompany keeps it to the staff of the open one
  const rows = await db.execute<Row>(sql`
    SELECT t.id::text AS id, t.item_key, t.reason,
           (SELECT CASE WHEN count(DISTINCT e.company_id) = 1 THEN min(e.name) END FROM hr_employees e WHERE upper(trim(e.emp_no)) = ${empNoOf}) AS name
      FROM scm.transfer_log t
     WHERE t.transfer = 'hris_clock' AND t.status = 'refused' AND ${inThisCompany(companyId)}
     ORDER BY t.queued_at DESC LIMIT 200`);
  return [...rows].map((r) => refusedClockOf(r, now));
}

export async function closeRefusedClock(db: DB, companyId: number, id: string, userId: number): Promise<string | null> {
  // company-scope: a row carries no company; inThisCompany keeps it to the staff of the open one
  const rows = await db.execute<{ item_key: string }>(sql`
    UPDATE scm.transfer_log t SET status = 'closed', closed_at = now(), closed_by = ${userId}, updated_at = now()
     WHERE t.id = ${id}::uuid AND t.transfer = 'hris_clock' AND t.status = 'refused' AND ${inThisCompany(companyId)}
    RETURNING t.item_key`);
  return [...rows].at(0)?.item_key ?? null;
}
