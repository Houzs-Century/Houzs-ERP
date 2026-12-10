/** "2026-11" -> "November 2026". */
export function periodLabel(period: string): string {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(Date.UTC(y, (m || 1) - 1, 1));
  return Number.isNaN(d.getTime()) ? period : d.toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Why a job's crew cannot change: its trip-pay month is approved. Logistics cannot
 *  reopen payroll, so it is told to contact the Finance team when a change is needed (owner 2026-12-10). */
export function settledLockMessage(period: string): string {
  return `Payroll for ${periodLabel(period)} is approved, so this job's driver, helper and lorry can no longer change. If it needs to change, please contact the Finance team.`;
}

/** The settled-month refusal the database raises (scm.fn_crew_lock_refuse), as the
 *  sentence above, or null for any other error text. */
export function crewLockedText(raw: string): string | null {
  const m = /crew_locked_settled: payroll for (\d{4}-\d{2})/.exec(raw);
  return m ? settledLockMessage(m[1]) : null;
}
