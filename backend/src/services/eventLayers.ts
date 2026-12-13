// ----------------------------------------------------------------------------
// eventLayers.ts — one event's figures with the three layers (the rules are
// services/eventForecast.ts, owner 2026-11-18) over the P&L column Project
// Overview reads. Project Overview and the Forecast P&L's Performance view
// (owner 2026-12-03) both read an event through here, so a fair counts the
// same in both.
// ----------------------------------------------------------------------------

import type { PnlColumn } from './eventPnl';
import type { PnlWithLines } from './eventPnlBatch';
import {
  lastEventValues, layerPnl, usesLastEvent,
  type BaselineCandidate, type ForecastLayers, type ForecastLine,
} from './eventForecast';

/** The day the ERP's own orders became the record of a fair's sales (owner 2026-11-05:
    8 月的要 … all up to August). Before it the orders were opened in AutoCount and only
    one or two reached the ERP, so an event that ended before this day and has the team's
    typed figures reads them (By Total Sales), not its few ERP orders (By Sales Orders). */
export const ORDERS_RECORD_FROM = '2026-09-01';
export const readsTypedFirst = (p: { start_date: string | null; end_date: string | null; income: unknown }): boolean => {
  const end = String(p.end_date ?? p.start_date ?? '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(end) && end < ORDERS_RECORD_FROM && Number(p.income) > 0;
};

export type LayerProject = BaselineCandidate & { code?: string | null; end_date: string | null; income: unknown };
export type EventColumn = { col: PnlColumn; fromOrders: boolean; booksRows: Set<string> };

/** The column an event reads. One with an order opened reads By Sales Orders; one with
    none (most events before August, whose orders were never linked to the fair) reads
    its books - By Total Sales - so the history is not blank (owner 2026-10-20). Null
    when the event has no P&L (its read failed). */
export function columnOf(p: LayerProject, pnls: ReadonlyMap<number, PnlWithLines>): EventColumn | null {
  const e = pnls.get(Number(p.id));
  if (!e) return null;
  const col: PnlColumn = readsTypedFirst(p) ? e.pnl.by_sales : e.pnl.by_so ?? e.pnl.by_sales;
  return { col, fromOrders: col === e.pnl.by_so, booksRows: new Set(e.booksRows) };
}

export type LayerContext<P extends LayerProject> = {
  pnls: ReadonlyMap<number, PnlWithLines>;
  forecasts: ReadonlyMap<number, Partial<Record<ForecastLine, number>>>;
  lastOf: ReadonlyMap<number, P>;
  today: string;
};
export type EventLayered<P extends LayerProject> = { own: EventColumn; layers: ForecastLayers; last: P | null };

/** The event's own figure, else its typed Forecast, else - while it has not ended -
    the last same-organiser-venue-and-brand event's actual, from that event's same column. */
export function layerEvent<P extends LayerProject>(p: P, ctx: LayerContext<P>): EventLayered<P> | null {
  const own = columnOf(p, ctx.pnls);
  if (!own) return null;
  const last = ctx.lastOf.get(Number(p.id)) ?? null;
  const lastCol = last ? columnOf(last, ctx.pnls) : null;
  const layers = layerPnl({
    col: own.col,
    booksRows: own.booksRows,
    forecast: ctx.forecasts.get(p.id) ?? {},
    lastEvent: lastCol ? lastEventValues(lastCol.col, lastCol.booksRows) : null,
    useLastEvent: usesLastEvent(p, ctx.today),
  });
  return { own, layers, last };
}
