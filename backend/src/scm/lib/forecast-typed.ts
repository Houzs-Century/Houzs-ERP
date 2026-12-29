import { scopeToCompanyId } from './companyScope';
import { paginateAll } from './paginate-all';
import type { ForecastCell, TypedGrid } from '../shared/forecast-pnl';

/* eslint-disable @typescript-eslint/no-explicit-any -- the PostgREST client is untyped here, as in the accounting routes that pass it */

/** What Finance types over the Forecast P&L's Performance view, and its columns as read. */
export const TYPED_TABLE = 'acc_forecast_performance';
export const TYPED_COLS = 'month, department, line, amount_sen, pct_bp';
export type TypedRow = { month: string; department: string; line: string; amount_sen: number | string | null; pct_bp: number | string | null };
export const cellOfRow = (r: TypedRow): ForecastCell => (r.amount_sen !== null ? { amtSen: Number(r.amount_sen) } : { bp: Number(r.pct_bp) });

/** The company's typed figures; a month or a line with none is not there. */
export async function loadTyped(sb: any, companyId: number): Promise<{ ok: true; months: TypedGrid } | { ok: false; reason: string }> {
  const { data, error } = await paginateAll<TypedRow>((f, t) =>
    scopeToCompanyId(sb.from(TYPED_TABLE).select(TYPED_COLS), companyId).order('month').order('line').order('department').range(f, t));
  if (error) return { ok: false, reason: error.message };
  const months: TypedGrid = {};
  for (const r of data ?? []) ((months[r.month] ??= {})[r.line] ??= {})[r.department] = cellOfRow(r);
  return { ok: true, months };
}
