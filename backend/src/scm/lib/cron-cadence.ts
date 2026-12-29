/** Office-hours refresh step in minutes. YH 14 Dec 2026: 30 (was 15 under Schedule A); set back to 15 to undo. */
export const OFFICE_HOURS_REFRESH_MIN = 30;

/** The :00 tick of the 15-minute cron. The Procurement Overview rebuilds on it day and night (Supabase egress, 28 Dec 2026), the MRP snapshot at night and on Sunday. */
export const hourlyRefreshDue = (scheduledTime: number): boolean => new Date(scheduledTime).getUTCMinutes() < 15;

function inOfficeHours(ms: number): boolean {
  const t = new Date(ms);
  return t.getUTCDay() !== 0 && t.getUTCHours() < 12;
}

/** Minutes from a planning refresh at `ms` to the next one. */
export const planningRefreshStepMin = (ms: number): number => (inOfficeHours(ms) ? OFFICE_HOURS_REFRESH_MIN : 60);

/**
 * Schedule A (owner, 2 Dec 2026): the MRP snapshot
 * rebuilds every OFFICE_HOURS_REFRESH_MIN in office hours and hourly otherwise. Office hours are
 * Mon-Sat 08:00-20:00 MYT, which is 00:00-12:00 UTC on the same weekday.
 * `scheduledTime` is the cron event's epoch ms; the hourly run is the :00 tick.
 */
export function planningRefreshDue(scheduledTime: number): boolean {
  return (inOfficeHours(scheduledTime) && new Date(scheduledTime).getUTCMinutes() % OFFICE_HOURS_REFRESH_MIN < 15) || hourlyRefreshDue(scheduledTime);
}
