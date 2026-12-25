// ----------------------------------------------------------------------------
// accounting-forecast-performance — what Finance types over the Forecast P&L's
// Performance view (owner 2026-12-15: 「Forecast Performance 要可以手动更改，by amount
// or percentage (for department side那边也是）」, then 「做第 2 点」).
//
//   GET /accounting/forecast/performance    every typed figure of the company: month →
//                                           line → department → { amtSen } or { bp }
//   PUT /accounting/forecast/performance    { month, line, cells: { <department>: { amtSen }
//                                           | { bp } | null } }: one line in one month, all of
//                                           it or none of it; null takes the typed figure off
//
// A typed figure is always a department's: what is typed on All departments is given out
// by the page (shareOut) and sent here as one request. Lines, rules and arithmetic:
// scm/shared/forecast-pnl.ts. scm.acc_forecast_performance is read by the Performance
// view alone; nothing posts. Every read and write carries the company's predicate.
// ----------------------------------------------------------------------------

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId, scopeToCompanyId } from '../lib/companyScope';
import { fairStandIns, loadFairSetup } from '../lib/forecast-fairs';
import { paginateAll } from '../lib/paginate-all';
import { runScmPgCommand } from '../lib/pg-supabase-transaction';
import {
  FORECAST_MONTH_RE, fairColumn, isAmountCell, lineOfId, standInCodes,
  type ForecastAccount, type ForecastCell, type LineRef, type TypedGrid, type TypedLine,
} from '../shared/forecast-pnl';
import { forecastColumns } from './acc-departments';
import { NO_READ, NO_WRITE, READ_PERM, WRITE_PERM, loadForecastAccounts, who } from './accounting-forecast';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type Db = Variables['supabase'];
type Tx = Parameters<Parameters<typeof runScmPgCommand>[1]>[0];

const TABLE = 'acc_forecast_performance';
const COLS = 'month, department, line, amount_sen, pct_bp';
const MAX_SEN = 1_000_000_000_000;
const MAX_BP = 1_000_000;

type TypedRow = { month: string; department: string; line: string; amount_sen: number | string | null; pct_bp: number | string | null };
const cellOfRow = (r: TypedRow): ForecastCell => (r.amount_sen !== null ? { amtSen: Number(r.amount_sen) } : { bp: Number(r.pct_bp) });

/** The company's typed figures; a month or a line with none is not there. */
export async function loadTyped(sb: Db, companyId: number): Promise<{ ok: true; months: TypedGrid } | { ok: false; reason: string }> {
  const { data, error } = await paginateAll<TypedRow>((f, t) =>
    scopeToCompanyId(sb.from(TABLE).select(COLS), companyId).order('month').order('line').order('department').range(f, t));
  if (error) return { ok: false, reason: error.message };
  const months: TypedGrid = {};
  for (const r of data ?? []) ((months[r.month] ??= {})[r.line] ??= {})[r.department] = cellOfRow(r);
  return { ok: true, months };
}

/** GET /accounting/forecast/performance */
export const forecastTypedGetHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, READ_PERM)) return c.json(NO_READ, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const got = await loadTyped(c.get('supabase'), co.companyId);
  return got.ok ? c.json({ months: got.months }) : c.json({ error: 'load_failed', reason: got.reason }, 500);
};

export type TypedChange = { month: string; line: string; cells: Record<string, ForecastCell | null> };
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function cellOfRaw(raw: unknown): ForecastCell | null | undefined {
  if (raw === null) return null;
  if (!isRecord(raw)) return undefined;
  const { amtSen, bp, ...rest } = raw;
  if (Object.keys(rest).length > 0 || (amtSen === undefined) === (bp === undefined)) return undefined;
  if (typeof amtSen === 'number') return Number.isInteger(amtSen) && Math.abs(amtSen) <= MAX_SEN ? { amtSen } : undefined;
  if (typeof bp === 'number') return Math.abs(bp) <= MAX_BP && Math.round(bp * 1e4) / 1e4 === bp ? { bp } : undefined;
  return undefined;
}

/** The change as sent, or what is wrong with it. A cell is an amount in whole sen or a percentage in
    basis points, 4 decimals at most; null takes the figure off. */
export function readTypedChange(raw: unknown): { ok: true; change: TypedChange; ref: LineRef } | { ok: false; message: string } {
  const b = isRecord(raw) ? raw : {};
  if (typeof b.month !== 'string' || !FORECAST_MONTH_RE.test(b.month)) return { ok: false, message: 'Which month? YYYY-MM.' };
  const ref = typeof b.line === 'string' ? lineOfId(b.line) : null;
  if (!ref) return { ok: false, message: 'That is not a line of the forecast.' };
  if (!isRecord(b.cells) || Object.keys(b.cells).length === 0) return { ok: false, message: 'Nothing was typed.' };
  const income = ref.kind === 'fair' && ref.line.block === 'tradingIncome';
  const cells: TypedChange['cells'] = {};
  for (const [department, v] of Object.entries(b.cells)) {
    const cell = cellOfRaw(v);
    if (cell === undefined) return { ok: false, message: 'Enter a number, like 1980 or 45.' };
    if (cell && income && !(isAmountCell(cell) && cell.amtSen >= 0)) return { ok: false, message: `${ref.line.label} takes an amount of 0 or more.` };
    cells[department] = cell;
  }
  return { ok: true, change: { month: b.month, line: String(b.line), cells }, ref };
}

/** Why a change cannot be typed in this company, null when it can: a department or a line it does not have, an
    account the fairs' lines stand in for, a fairs' line for another department than its own. Taking a typed figure
    off is never refused: its department or line may have gone since. */
export function refusedTyping(
  { cells }: TypedChange, ref: LineRef, columns: Extract<Awaited<ReturnType<typeof forecastColumns>>, { ok: true }>,
  accounts: readonly ForecastAccount[], replaced: ReadonlySet<string>,
): string | null {
  const typedFor = Object.keys(cells).filter((d) => cells[d] !== null);
  if (typedFor.length === 0) return null;
  const stranger = typedFor.find((d) => !columns.keys.includes(d));
  if (stranger !== undefined) return `${stranger} is not a department of this company.`;
  switch (ref.kind) {
    case 'account':
      if (replaced.has(ref.code)) return `${ref.code} is in the fairs' own lines. Type it there.`;
      return accounts.some((a) => a.code === ref.code) ? null : `${ref.code} is not a line of the forecast.`;
    case 'figure':
      return columns.figures.includes(ref.id) ? null : 'That estimate is no longer on the forecast.';
    default:
      return typedFor.every((d) => d === fairColumn(columns, ref.line.key)) ? null : `${ref.line.label} is typed for its own department only.`;
  }
}

const orRollBack = <T>({ data, error }: { data: T; error: { message: string } | null }): T => {
  if (error) throw new Error(error.message);
  return data;
};

/** Writes one change inside the caller's transaction and answers the line as it now stands. A statement
    that failed ends the transaction, so the line is written whole or not at all. */
export async function saveTyped(c: Pick<Ctx, 'json'>, tx: Tx, companyId: number, by: string, { month, line, cells }: TypedChange): Promise<Response> {
  const cleared = Object.keys(cells).filter((d) => cells[d] === null);
  if (cleared.length > 0) {
    orRollBack(await scopeToCompanyId(tx.from(TABLE).delete(), companyId).eq('month', month).eq('line', line).in('department', cleared));
  }
  const updated_at = new Date().toISOString();
  const rows = Object.entries(cells).flatMap(([department, cell]) => (cell ? [{
    company_id: companyId, month, department, line,
    amount_sen: isAmountCell(cell) ? cell.amtSen : null, pct_bp: isAmountCell(cell) ? null : cell.bp, updated_at, updated_by: by,
  }] : []));
  if (rows.length > 0) orRollBack(await tx.from(TABLE).upsert(rows, { onConflict: 'company_id,month,department,line' }));
  const now = orRollBack(await scopeToCompanyId(tx.from(TABLE).select(COLS), companyId).eq('month', month).eq('line', line).order('department'));
  const stored: TypedLine = Object.fromEntries(((now ?? []) as TypedRow[]).map((r) => [r.department, cellOfRow(r)] as const));
  return c.json({ month, line, cells: stored });
}

/** PUT /accounting/forecast/performance */
export const forecastTypedPutHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, WRITE_PERM)) return c.json(NO_WRITE, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let raw: unknown;
  try { raw = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const read = readTypedChange(raw);
  if (!read.ok) return c.json({ error: 'bad_cell', message: read.message }, 400);
  const sb = c.get('supabase');
  const [accs, setup, columns] = await Promise.all([loadForecastAccounts(sb, co.companyId), loadFairSetup(sb, co.companyId), forecastColumns(sb, co.companyId)]);
  if (!accs.ok) return c.json({ error: 'load_failed', reason: accs.reason }, 500);
  if (!setup.ok) return c.json({ error: 'load_failed', reason: setup.reason }, 500);
  if (!columns.ok) return c.json({ error: 'load_failed', reason: columns.reason }, 500);
  if (!setup.sellsAtFairs) return c.json({ error: 'no_performance_view', message: 'This company does not sell at fairs, so its forecast has no Performance view.' }, 409);
  const refused = refusedTyping(read.change, read.ref, columns, accs.accounts, standInCodes(fairStandIns(accs.accounts, setup)));
  if (refused) return c.json({ error: 'bad_line', message: refused }, 400);
  return runScmPgCommand(c, (tx) => saveTyped(c, tx, co.companyId, who(c), read.change));
};
