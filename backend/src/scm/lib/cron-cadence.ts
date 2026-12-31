/** Office-hours refresh step in minutes. YH 14 Dec 2026: 30 (was 15 under Schedule A); set back to 15 to undo. */
export const OFFICE_HOURS_REFRESH_MIN = 30;

/** The :00 tick of the 15-minute cron. The Procurement Overview rebuilds on it day and night (Supabase egress, 28 Dec 2026). */
export const hourlyRefreshDue = (scheduledTime: number): boolean => new Date(scheduledTime).getUTCMinutes() < 15;

const MRP_LEAD_MS = 15 * 60_000;

function inOfficeHours(slot: number): boolean {
  const t = new Date(slot);
  return t.getUTCDay() !== 0 && t.getUTCHours() < 12;
}

/** Minutes from a planning refresh at `ms` to the next one. */
export const planningRefreshStepMin = (ms: number): number => (inOfficeHours(ms + MRP_LEAD_MS) ? OFFICE_HOURS_REFRESH_MIN : 60);

/**
 * Schedule A (owner, 2 Dec 2026): the MRP snapshot
 * rebuilds every OFFICE_HOURS_REFRESH_MIN in office hours and hourly otherwise. Office hours are
 * Mon-Sat 08:00-20:00 MYT, which is 00:00-12:00 UTC on the same weekday. The whole schedule runs
 * MRP_LEAD_MS early, on the :45 and :15 ticks: the Procurement Overview starts at :00 and the
 * half-hourly jobs at :03 and :33.
 * `scheduledTime` is the cron event's epoch ms.
 */
export function planningRefreshDue(scheduledTime: number): boolean {
  const slot = scheduledTime + MRP_LEAD_MS;
  return (inOfficeHours(slot) && new Date(slot).getUTCMinutes() % OFFICE_HOURS_REFRESH_MIN < 15) || hourlyRefreshDue(slot);
}
