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
// Selling at fairs, a typed figure is always a department's: what is typed on All
// departments is given out by the page (shareOut) and sent here as one request. Selling in
// showrooms (owner 2026-12-28: 「performance 要by each showroom + exhibition」) the departments
// are the places, every line is an account's, a sales line is typed for a place that sells
// alone, and what is typed on All departments is kept as typed ('all'). Lines, rules and
// arithmetic: scm/shared/forecast-pnl.ts, forecast-places.ts. Actual's new orders follow the
// sales typed here; nothing posts. Every read and write carries the company's predicate.
// ----------------------------------------------------------------------------

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId, scopeToCompanyId } from '../lib/companyScope';
import { fairStandIns, loadFairSetup } from '../lib/forecast-fairs';
import { TYPED_COLS, TYPED_TABLE, cellOfRow, loadTyped, type TypedRow } from '../lib/forecast-typed';
import { runScmPgCommand } from '../lib/pg-supabase-transaction';
import {
  FORECAST_MONTH_RE, fairColumn, isAmountCell, isSalesAccount, lineOfId, standInCodes,
  type ForecastAccount, type ForecastCell, type LineRef, type TypedLine,
} from '../shared/forecast-pnl';
import { WHOLE_COMPANY } from '../shared/forecast-places';
import { groupAccounts } from '../lib/forecast-place-averages';
import { forecastColumns, placeKeys } from './acc-departments';
import { NO_READ, NO_WRITE, READ_PERM, WRITE_PERM, loadForecastAccounts, who } from './accounting-forecast';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type Db = Variables['supabase'];
type Tx = Parameters<Parameters<typeof runScmPgCommand>[1]>[0];

const MAX_SEN = 1_000_000_000_000;
const MAX_BP = 1_000_000;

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

/** The same where the company sells in its showrooms: a column it has not, a line that is no account's, a sales figure that is
    not an amount for a place that sells on one of the lines (`salesLines`) its products stand on. */
export function refusedPlaceTyping(
  { cells }: TypedChange, ref: LineRef, places: { keys: string[]; sell: string[] }, accounts: readonly ForecastAccount[], salesLines: ReadonlySet<string>,
): string | null {
  const typed = Object.entries(cells).filter((e): e is [string, ForecastCell] => e[1] !== null);
  if (typed.length === 0) return null;
  const stranger = typed.find(([key]) => key !== WHOLE_COMPANY && !places.keys.includes(key));
  if (stranger) return `${stranger[0]} is not a place of this company.`;
  const account = ref.kind === 'account' ? accounts.find((a) => a.code === ref.code) : undefined;
  if (!account) return 'That is not a line of this forecast.';
  if (!isSalesAccount(account)) return null;
  if (!salesLines.has(account.code)) return `${account.name} is no product's sales line. Type the sales on the products' own.`;
  if (typed.some(([key]) => !places.sell.includes(key))) return `${account.name} is typed for Exhibition or a showroom.`;
  return typed.every(([, cell]) => isAmountCell(cell) && cell.amtSen >= 0) ? null : `${account.name} takes an amount of 0 or more.`;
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
    orRollBack(await scopeToCompanyId(tx.from(TYPED_TABLE).delete(), companyId).eq('month', month).eq('line', line).in('department', cleared));
  }
  const updated_at = new Date().toISOString();
  const rows = Object.entries(cells).flatMap(([department, cell]) => (cell ? [{
    company_id: companyId, month, department, line,
    amount_sen: isAmountCell(cell) ? cell.amtSen : null, pct_bp: isAmountCell(cell) ? null : cell.bp, updated_at, updated_by: by,
  }] : []));
  if (rows.length > 0) orRollBack(await tx.from(TYPED_TABLE).upsert(rows, { onConflict: 'company_id,month,department,line' }));
  const now = orRollBack(await scopeToCompanyId(tx.from(TYPED_TABLE).select(TYPED_COLS), companyId).eq('month', month).eq('line', line).order('department'));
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
  const { change, ref } = read;
  const sb = c.get('supabase');
  const [accs, setup] = await Promise.all([loadForecastAccounts(sb, co.companyId), loadFairSetup(sb, co.companyId)]);
  if (!accs.ok) return c.json({ error: 'load_failed', reason: accs.reason }, 500);
  if (!setup.ok) return c.json({ error: 'load_failed', reason: setup.reason }, 500);
  let refused: string | null;
  if (setup.sellsInShowrooms) {
    const at = await placeKeys(c, co.companyId);
    if (!at.ok) return c.json({ error: 'load_failed', reason: at.reason }, 500);
    if (!at.places) return c.json({ error: 'no_performance_view', message: 'This company has no Showroom project yet, so its forecast has no Performance view.' }, 409);
    refused = refusedPlaceTyping(change, ref, at.places, accs.accounts, new Set(Object.values(groupAccounts(setup.groups, accs.accounts)).map((g) => g.sales)));
  } else {
    if (!setup.sellsAtFairs) return c.json({ error: 'no_performance_view', message: 'This company sells neither at fairs nor in showrooms, so its forecast has no Performance view.' }, 409);
    const columns = await forecastColumns(sb, co.companyId);
    if (!columns.ok) return c.json({ error: 'load_failed', reason: columns.reason }, 500);
    refused = refusedTyping(change, ref, columns, accs.accounts, standInCodes(fairStandIns(accs.accounts, setup)));
  }
  if (refused) return c.json({ error: 'bad_line', message: refused }, 400);
  return runScmPgCommand(c, (tx) => saveTyped(c, tx, co.companyId, who(c), change));
};
