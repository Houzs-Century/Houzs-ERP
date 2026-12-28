// ----------------------------------------------------------------------------
// forecast-past — what is typed on the Forecast P&L's months gone by, stored (owner
// 2026-12-23: 「为什么9月到11月不能改吗」, then 「要」 to typing them). A row of
// scm.acc_forecast_past per month with anything typed on it; the forecast kept for the
// month stays under it (shared/forecast-past.ts puts the two together). Forecast only,
// nothing posts.
// ----------------------------------------------------------------------------

import { anyTyped, pastTyped, type PastForecast } from '../shared/forecast-past';
import {
  validateDepartments, validateGrid, validateSuppliers,
  type DepartmentLines, type ForecastAccount, type ForecastLines, type SupplierLines,
} from '../shared/forecast-pnl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client is untyped here, as in the accounting routes that pass it
type Sb = any;

const TABLE = 'acc_forecast_past';
const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** What the company has typed on its months gone by. */
export async function loadPast(sb: Sb, companyId: number): Promise<{ ok: true; past: PastForecast } | { ok: false; reason: string }> {
  const { data, error } = await sb.from(TABLE).select('month, lines, suppliers, departments').eq('company_id', companyId);
  if (error) return { ok: false, reason: `what is typed on the months gone by: ${error.message}` };
  const past: PastForecast = { months: {}, suppliers: {}, departments: {} };
  for (const r of (data ?? []) as Array<{ month: string; lines: ForecastLines; suppliers: SupplierLines; departments: DepartmentLines }>) {
    if (Object.keys(r.lines).length > 0) past.months[r.month] = r.lines;
    if (Object.keys(r.suppliers).length > 0) past.suppliers[r.month] = r.suppliers;
    if (Object.keys(r.departments).length > 0) past.departments[r.month] = r.departments;
  }
  return { ok: true, past };
}

/** What is typed on accounts the forecast still lists. One made inactive since counts nowhere, as on the grid, and has no row
    to take the figure off on; the figure counts again when the account is back. */
export function onListed(past: PastForecast, accounts: readonly ForecastAccount[]): PastForecast {
  const listed = new Set(accounts.map((a) => a.code));
  const only = <T,>(g: Record<string, Record<string, T>>): Record<string, Record<string, T>> => Object.fromEntries(Object.entries(g).flatMap(([m, lines]) => {
    const own = Object.entries(lines).filter(([code]) => listed.has(code));
    return own.length > 0 ? [[m, Object.fromEntries(own)] as const] : [];
  }));
  return { months: only(past.months), suppliers: only(past.suppliers), departments: only(past.departments) };
}

/** What a save sends for the months gone by, checked as the grid is: every month in `months` whole (none of it typed: the
    month goes back to its forecast as kept), each before `current`. The first bad cell is named. */
export function validatePast(
  raw: unknown, current: string, accounts: ForecastAccount[], supplierIds: ReadonlySet<string>, departments: ReadonlySet<string>,
): { ok: true; past: PastForecast } | { ok: false; cell: string; reason: string } {
  if (!isPlainObject(raw)) return { ok: false, cell: 'past', reason: 'past must be an object of months, suppliers and departments' };
  const lines = validateGrid(raw.months, accounts);
  if (!lines.ok) return lines;
  const ahead = Object.keys(lines.grid).find((m) => m >= current);
  if (ahead !== undefined) return { ok: false, cell: ahead, reason: 'not a month gone by' };
  const sup = validateSuppliers(raw.suppliers, lines.grid, accounts, supplierIds);
  if (!sup.ok) return sup;
  const dept = validateDepartments(raw.departments, lines.grid, accounts, departments);
  if (!dept.ok) return dept;
  return { ok: true, past: { months: lines.grid, suppliers: sup.suppliers, departments: dept.departments } };
}

/** Keeps the months `past` names as it has them, one with nothing typed gone; the company's other months stay as they are. */
export async function savePast(sb: Sb, companyId: number, past: PastForecast, by: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const months = Object.keys(past.months).sort();
  const typed = months.filter((m) => anyTyped(pastTyped(past, m)));
  const emptied = months.filter((m) => !typed.includes(m));
  if (emptied.length > 0) {
    const { error } = await sb.from(TABLE).delete().eq('company_id', companyId).in('month', emptied);
    if (error) return { ok: false, reason: error.message };
  }
  if (typed.length > 0) {
    const at = new Date().toISOString();
    const { error } = await sb.from(TABLE).upsert(
      typed.map((m) => ({ company_id: companyId, month: m, ...pastTyped(past, m), updated_at: at, updated_by: by })), { onConflict: 'company_id,month' },
    );
    if (error) return { ok: false, reason: error.message };
  }
  return { ok: true };
}
