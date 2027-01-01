import { sql } from "drizzle-orm";
import type { DB } from "../db/client";

const HOUR_MS = 3_600_000;
const MYT_OFFSET_MS = 8 * HOUR_MS;
export const OPEN_HOUR = 9;
export const CLOSE_HOUR = 18;

export type WorkingDay = { working: boolean; openMs: number; closeMs: number };

export const malaysiaDate = (nowMs: number) => new Date(nowMs + MYT_OFFSET_MS).toISOString().slice(0, 10);

/** Today's office hours in Malaysia, Monday to Friday, 09:00 to 18:00. */
export function workingDay(nowMs: number, holiday: boolean): WorkingDay {
  const midnight = Date.parse(`${malaysiaDate(nowMs)}T00:00:00+08:00`);
  const weekday = new Date(nowMs + MYT_OFFSET_MS).getUTCDay();
  return {
    working: !holiday && weekday >= 1 && weekday <= 5,
    openMs: midnight + OPEN_HOUR * HOUR_MS,
    closeMs: midnight + CLOSE_HOUR * HOUR_MS,
  };
}

/** Whether every company that keeps a holiday list in HR has today on it. */
export async function readHolidayToday(db: DB, nowMs: number): Promise<boolean> {
  const r = await db.get<{ lists: number; off: number }>(sql`
    -- company-scope: deliberately cross-company, one yes or no for the IT lights
    SELECT count(DISTINCT company_id)::int AS lists,
           (count(DISTINCT company_id) FILTER (WHERE holiday_date = ${malaysiaDate(nowMs)}::date))::int AS off
      FROM public.hr_public_holidays`);
  return Number(r.lists) > 0 && Number(r.off) === Number(r.lists);
}
