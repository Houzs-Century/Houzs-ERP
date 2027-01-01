// ----------------------------------------------------------------------------
// fairForecastMonths.ts — the fairs' forecast by the month each fair starts:
// the Forecast P&L's Performance view (owner 2026-12-03: 我的 forecast P&L 也可能
// 需要分 actual 和 performance， performance 就是根据 project 的).
//
// Each live event of the company (not archived, not cancelled, no Showroom
// project) starting in the range is read the way Project Overview reads it
// (services/eventLayers.ts): its own figures, else its typed forecast, else the
// last same-organiser-venue-and-brand event's actual. Its lines are added up
// under the month it starts in; a fair across two months counts in its first,
// as Project Overview groups them.
// The Department P&L's Performance reads one of those lines here, each fair's
// Setup (boothSetups; owner 2026-12-16).
//
// Reads env.DB (the D1-compatible connection over the same Postgres), as the
// event page and Project Overview do. Company scope: every read names the company.
// ----------------------------------------------------------------------------

import type { Env } from '../types';
import { pnlAndLinesForProjects } from './eventPnlBatch';
import { readForecasts } from './eventForecastLoad';
import { lastEventValues, lastEventsOf, pickLastEvent, type LineSource } from './eventForecast';
import { ORDERS_RECORD_FROM, columnOf, layerEvent, type EventLayered, type LayerProject } from './eventLayers';
import { LEDGER_COST_CATEGORIES } from './projects';
import { notShowroomSql } from '../scm/lib/showroom-project';
import type { FairForecast, FairLineKey, FairMonth } from '../scm/shared/forecast-pnl';

type ProjectRow = LayerProject & { code: string | null; name: string | null; total_sales: number | string | null };

const toSen = (rm: number): number => Math.round(rm * 100);

/** One event's lines in sen, as Project Overview's figures read them (the layered
    lines, the column's own service revenue and cost of other goods). The transport
    fee is no line (owner 2026-12-11: delivery is Operation's and Logistics' own cost,
    shared/forecast-pnl.ts). */
export function fairLinesOf(e: EventLayered<LayerProject>): Record<FairLineKey, number> {
  const v = (k: keyof EventLayered<LayerProject>['layers']['lines']): number => toSen(e.layers.lines[k].amount);
  return {
    sales: v('sales'),
    service: toSen(e.own.col.serviceRevenue),
    cogs_matt_sofa: v('cogs_matt_sofa'),
    cogs_bedframe: v('cogs_bedframe'),
    cogs_accessories: v('cogs_accessories'),
    cogs_other: toSen(e.own.col.cogs.other),
    rental: v('rental'),
    setup: v('setup'),
    transport_setup_dismantle: v('transport_setup_dismantle'),
    commission: v('commission'),
    merchandise: v('merchandise'),
    others: v('others'),
  };
}

/** The month an event counts in: the month it starts, 'YYYY-MM', or null without a start. */
export const startMonthOf = (start: string | null): string | null => {
  const m = String(start ?? '').slice(0, 7);
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : null;
};

/** The events' lines added up by start month, months with no event left out, in order. */
export function addUpFairMonths(events: ReadonlyArray<{ start_date: string | null; lines: Record<FairLineKey, number>; estimated: boolean }>): FairMonth[] {
  const byMonth = new Map<string, FairMonth>();
  for (const e of events) {
    const month = startMonthOf(e.start_date);
    if (!month) continue;
    const m = byMonth.get(month) ?? { month, events: 0, estimated: 0, amounts: {} };
    m.events += 1;
    if (e.estimated) m.estimated += 1;
    for (const [k, sen] of Object.entries(e.lines) as Array<[FairLineKey, number]>) m.amounts[k] = (m.amounts[k] ?? 0) + sen;
    byMonth.set(month, m);
  }
  return [...byMonth.values()].sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
}

async function readLive(env: Env, companyId: number): Promise<ProjectRow[]> {
  const rows = await env.DB.prepare(
    `SELECT p.id, p.company_id, p.code, p.name, p.brand, p.organizer, p.venue, p.start_date, p.end_date,
            (SELECT CAST(f.total_sales AS DOUBLE PRECISION) FROM project_finance f WHERE f.project_id = p.id LIMIT 1) AS total_sales,
            COALESCE((SELECT SUM(CAST(l.amount AS DOUBLE PRECISION)) FROM project_finance_lines l
                       WHERE l.project_id = p.id AND l.archived_at IS NULL AND l.kind = 'income'), 0) AS income
       FROM projects p
      WHERE p.company_id = ? AND p.archived_at IS NULL AND COALESCE(p.status, '') <> 'cancelled' AND ${notShowroomSql('p')}`,
  ).bind(companyId).all<ProjectRow>();
  return rows.results.map((p) => ({ ...p, id: Number(p.id), company_id: p.company_id == null ? null : Number(p.company_id) }));
}

async function readFairs(
  env: Env, companyId: number, wanted: (startMonth: string) => boolean, today: string,
): Promise<{ ok: true; live: ProjectRow[]; fairs: Array<{ p: ProjectRow; got: EventLayered<ProjectRow> }> } | { ok: false; reason: string }> {
  try {
    const live = await readLive(env, companyId);
    const asked = live.filter((p) => {
      const m = startMonthOf(p.start_date);
      return m != null && wanted(m);
    });
    if (asked.length === 0) return { ok: true, live, fairs: [] };
    const lastOf = lastEventsOf(live);
    const needed = new Map<number, ProjectRow>();
    for (const p of asked) {
      needed.set(p.id, p);
      const last = lastOf.get(p.id);
      if (last) needed.set(last.id, last);
    }
    const [read, forecasts] = await Promise.all([
      pnlAndLinesForProjects(env, [...needed.values()].map((p) => ({ id: p.id, brand: p.brand, total_sales: p.total_sales })), companyId, LEDGER_COST_CATEGORIES),
      readForecasts(env.DB, asked.map((p) => p.id), companyId),
    ]);
    if (!read.ok) return { ok: false, reason: `the fairs' figures: ${read.reason}` };
    const fairs: Array<{ p: ProjectRow; got: EventLayered<ProjectRow> }> = [];
    for (const p of asked) {
      const got = layerEvent(p, { pnls: read.byId, forecasts, lastOf, today });
      if (!got) return { ok: false, reason: `no figures for event ${p.code ?? p.id}` };
      fairs.push({ p, got });
    }
    return { ok: true, live, fairs };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

/** The company's fairs starting from `from` to `to` (YYYY-MM, both included), by month, and each of them on its own,
    in the order they start. A failed read says why. */
export async function fairForecastByMonth(
  env: Env, companyId: number, from: string, to: string, today: string,
): Promise<{ ok: true; months: FairMonth[]; fairs: FairForecast[] } | { ok: false; reason: string }> {
  const read = await readFairs(env, companyId, (m) => m >= from && m <= to, today);
  if (!read.ok) return read;
  return {
    ok: true,
    months: addUpFairMonths(read.fairs.map(({ p, got }) => ({ start_date: p.start_date, lines: fairLinesOf(got), estimated: got.layers.estimated }))),
    fairs: read.fairs.map(({ p, got }): FairForecast => {
      const start = String(p.start_date).slice(0, 10);
      const layered: Partial<Record<string, { source: LineSource }>> = got.layers.lines;
      return {
        id: p.id, name: p.name ?? p.code ?? `Fair ${p.id}`, start, month: start.slice(0, 7),
        lines: Object.fromEntries(Object.entries(fairLinesOf(got)).filter(([, sen]) => sen !== 0).map(([key, sen]) => [key, { sen, source: layered[key]?.source ?? 'actual' }])),
      };
    }).sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name)),
  };
}

/** What the fairs starting in `month` were expected to sell as at `asAt`, its 1st (owner 2026-12-22, his A: a month gone
    by rebuilt as its forecast would have stood that day): each live fair at the actual sales of the last same organiser,
    venue and brand fair that had started before that day. Nothing typed counts (the fairs' forecasts were first typed
    later) and no service charges (a fair's own, none yet). `priced`: the fairs a last same fair priced. */
export async function fairSalesAsAt(
  env: Env, companyId: number, month: string, asAt: string,
): Promise<{ ok: true; sen: number; events: number; priced: number } | { ok: false; reason: string }> {
  try {
    const live = await readLive(env, companyId);
    const asked = live.filter((p) => startMonthOf(p.start_date) === month);
    const earlier = live.filter((p) => String(p.start_date ?? '').slice(0, 10) < asAt);
    const lasts = asked.flatMap((p) => { const last = pickLastEvent(p, earlier); return last ? [last] : []; });
    if (lasts.length === 0) return { ok: true, sen: 0, events: asked.length, priced: 0 };
    const read = await pnlAndLinesForProjects(env, lasts.map((p) => ({ id: p.id, brand: p.brand, total_sales: p.total_sales })), companyId, LEDGER_COST_CATEGORIES);
    if (!read.ok) return { ok: false, reason: `the fairs' figures: ${read.reason}` };
    let sen = 0;
    let priced = 0;
    for (const last of lasts) {
      const col = columnOf(last, read.byId);
      if (!col) return { ok: false, reason: `no figures for event ${last.code ?? last.id}` };
      const sales = lastEventValues(col.col, col.booksRows).sales;
      if (sales === undefined) continue;
      sen += toSen(sales);
      priced += 1;
    }
    return { ok: true, sen, events: asked.length, priced };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

/** One fair's Setup in sen, as Project Overview reads it, in the month it starts; `source`: its own figure, its typed
    Forecast, or the last same fair's. */
export type BoothSetup = { id: number; name: string; start: string; month: string; sen: number; source: LineSource };
export type BoothSetups = { fairs: BoothSetup[]; counted: ReadonlySet<number> };

/** The Setup of the company's fairs starting from `from` to `to` (YYYY-MM, both included), and every fair it is kept for
    (`counted`, whatever the range): the live ones starting since the orders became the record. One with nothing in
    Setup is left out, and so is an estimate for a fair starting after the running month. A failed read says why. */
export async function boothSetups(env: Env, companyId: number, from: string, to: string, today: string): Promise<({ ok: true } & BoothSetups) | { ok: false; reason: string }> {
  const since = ORDERS_RECORD_FROM.slice(0, 7);
  const read = await readFairs(env, companyId, (m) => m >= since && m >= from && m <= to, today);
  if (!read.ok) return read;
  return {
    ok: true,
    counted: new Set(read.live.filter((p) => (startMonthOf(p.start_date) ?? '') >= since).map((p) => p.id)),
    fairs: read.fairs.flatMap(({ p, got }): BoothSetup[] => {
      const start = String(p.start_date).slice(0, 10);
      const month = start.slice(0, 7);
      const { amount, source } = got.layers.lines.setup;
      if (amount === 0 || (source !== 'actual' && month > today.slice(0, 7))) return [];
      return [{ id: p.id, name: p.name ?? p.code ?? `Fair ${p.id}`, start, month, sen: toSen(amount), source }];
    }),
  };
}
