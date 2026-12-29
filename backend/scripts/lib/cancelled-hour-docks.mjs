/** One row to keep for each short-hour dock HR cancelled while cancelling still deleted it.
 *  A day that has a dock row now is left alone, whoever wrote it. */
export function planCancelledDocks(events, takenDays) {
  const latest = new Map();
  let unreadable = 0;
  for (const e of events) {
    const hours = Number(e.hours);
    if (!e.company_id || !e.employee_id || !e.work_date || !(hours > 0 && hours <= 24) || (e.source !== 'AUTO' && e.source !== 'MANUAL')) {
      unreadable++;
      continue;
    }
    const day = `${e.employee_id}|${e.work_date}`;
    const seen = latest.get(day);
    if (!seen || seen.cancelled_at < e.cancelled_at) latest.set(day, { ...e, hours });
  }
  const rows = [...latest].filter(([day]) => !takenDays.has(day)).map(([, row]) => row);
  return { rows, taken: latest.size - rows.length, unreadable };
}
