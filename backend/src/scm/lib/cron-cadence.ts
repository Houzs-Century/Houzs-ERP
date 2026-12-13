/**
 * Schedule A (owner, 2 Dec 2026): the MRP snapshot and the Procurement Overview
 * rebuild every 15 min in office hours and hourly otherwise. Office hours are
 * Mon-Sat 08:00-20:00 MYT, which is 00:00-12:00 UTC on the same weekday.
 * `scheduledTime` is the cron event's epoch ms; the hourly run is the :00 tick.
 */
export function planningRefreshDue(scheduledTime: number): boolean {
  const t = new Date(scheduledTime);
  const officeHours = t.getUTCDay() !== 0 && t.getUTCHours() < 12;
  return officeHours || t.getUTCMinutes() < 15;
}
