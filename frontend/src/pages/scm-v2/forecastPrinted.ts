// ----------------------------------------------------------------------------
// forecastPrinted — a month of the forecast as the P&L's layout prints it (owner
// 2026-12-29: 「PNL 大组拖着大组分类可以做了」, the totals following by themselves). Every
// figure of the forecast is worked out on its line's own block, its chart section's; a
// line the layout has in another one counts there, turned round where that block reads
// the other way (a rebate under Cost of sales takes from the cost), and the blocks'
// totals and the profits between them are added up again. The net profit, and the sales
// every % is of, stay as they were. On a line turned round what is typed is its amount,
// in brackets or not, and it is kept as the line's own. Pure.
// ----------------------------------------------------------------------------

import type { ForecastResponse } from '../../vendor/scm/lib/forecast-queries';
import type { LineProfile } from '../../vendor/shared/forecast-auto';
import {
  FAIR_LINES, LINE_ID, isAmountCell, ownOf,
  type FairLineDef, type FairStandIns, type ForecastBlockKey, type ForecastCell, type SupplierFigure, type TypedLine, type TypedMark,
} from '../../vendor/shared/forecast-pnl';
import { PNL_READS, pnlTotals, senIn, withCharges, type PnlTotals } from '../../vendor/shared/report-laying';
import type { MonthView } from './forecastPerformanceView';
import type { ForecastBlock } from './forecastRows';

type Own = Pick<MonthView, 'fairs' | 'lines' | 'figures'>;
/** A line as it prints: `block` where it stands, `home` the block it is of. */
type Printed<T> = T & { home: ForecastBlockKey };
export type PrintedLines = { [K in keyof Own]: Array<Printed<Own[K][number]>> };
export type PrintedLine = PrintedLines['lines'][number];
/** `soldSen`: the month's own sales, whatever stands among the income. */
export type PrintedMonth = Omit<MonthView, keyof Own> & PrintedLines & { soldSen: number };

/** The amount alone of what is typed. */
export const unsigned = (c: ForecastCell): ForecastCell => (isAmountCell(c) ? { amtSen: Math.abs(c.amtSen) } : { bp: Math.abs(c.bp) });
const turnedCell = (c: ForecastCell): ForecastCell => (isAmountCell(c) ? { amtSen: 0 - c.amtSen } : { bp: 0 - c.bp });
const turnedMark = <T extends TypedMark & { amountSen: number }>(x: T): T => ({ ...x, amountSen: 0 - x.amountSen, systemSen: 0 - x.systemSen, bp: x.bp === null ? null : 0 - x.bp });
const turnedSupplier = (s: SupplierFigure): SupplierFigure => ({ ...s, amountSen: 0 - s.amountSen, shareSen: 0 - s.shareSen, bp: s.bp === null ? null : 0 - s.bp });

/** How the forecast prints on the layout. A line goes by its LINE_ID: `at` the block it stands in, null for one on no layout;
    `turned` whether that reads the other way from its own; `sen`, `cell`, `cells` a figure and what is typed of the line as it
    prints, or as its own back from that; `lines`, `month` everything of a department or of a month. */
export type Printing = {
  at: (id: string) => ForecastBlockKey | null;
  turned: (id: string) => boolean;
  sen: (id: string, sen: number) => number;
  cell: (id: string, cell: ForecastCell) => ForecastCell;
  cells: (id: string, typed: TypedLine) => TypedLine;
  lines: (own: Own) => PrintedLines;
  month: (own: MonthView) => PrintedMonth;
};

/** The accounts each fairs' line stands in for, and what each account comes to lately (`profile`): the line goes with them. */
export type FairsPlaced = { standIns: FairStandIns; profile: LineProfile | null };
/** What the forecast's accounts come to lately; null where the last months could not be read. */
export const profileOf = ({ auto }: Pick<ForecastResponse, 'auto'>): LineProfile | null => (auto?.ok === true ? auto.inputs.profile : null);
/** The block a fairs' line stands in: a cost of the fairs goes where the layout has most of what its accounts come to; the sales
    and the cost of goods, the orders' own, are on no layout. */
function fairLineAt(line: FairLineDef, { standIns, profile }: FairsPlaced, at: (id: string) => ForecastBlockKey | undefined): ForecastBlockKey {
  if (line.block !== 'expenses') return line.block;
  const comesTo = (code: string): number => Math.abs(ownOf(profile?.averageSen, code) ?? ownOf(profile?.bp, code) ?? 0);
  const most = new Map<ForecastBlockKey, number>([[line.block, 0]]);
  for (const code of standIns[line.standsIn] ?? []) {
    const block = at(LINE_ID.account(code));
    if (block) most.set(block, (most.get(block) ?? 0) + Math.max(1, comesTo(code)));
  }
  return [...most].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

/** A period's totals once its lines stand where they print: each figure, as printed (`amountSen`), is out of the block it is of
    and in the one it stands in. */
export function printedTotals(own: Omit<PnlTotals, 'grossProfitSen' | 'profitBeforeTaxSen' | 'netProfitSen'>, lines: Iterable<{ block: ForecastBlockKey; home: ForecastBlockKey; amountSen: number }>): PnlTotals {
  const sums = { tradingIncome: own.tradingIncomeSen, costOfSales: own.costOfSalesSen, otherIncome: own.otherIncomeSen, expenses: own.expensesSen, taxation: own.taxationSen };
  for (const { block, home, amountSen } of lines) {
    sums[home] -= senIn(amountSen, block, home);
    sums[block] += amountSen;
  }
  return pnlTotals((b) => sums[b]);
}

/** The forecast on the rows it is laid on (`blocks`); `fairs`: null where it has no fairs' lines. */
export function printingOf(blocks: readonly ForecastBlock[], fairs: FairsPlaced | null): Printing {
  const places = new Map<string, { at: ForecastBlockKey; home: ForecastBlockKey }>();
  for (const b of blocks) {
    for (const r of b.rows) if (r.kind !== 'category') places.set(r.kind === 'account' ? r.id : LINE_ID.figure(r.id), { at: b.key, home: r.home });
  }
  if (fairs) for (const l of FAIR_LINES) places.set(LINE_ID.fair(l.key), { at: fairLineAt(l, fairs, (id) => places.get(id)?.at), home: l.block });

  const turned = (id: string): boolean => { const p = places.get(id); return p !== undefined && PNL_READS[p.at] !== PNL_READS[p.home]; };
  const cell = (id: string, c: ForecastCell): ForecastCell => (turned(id) ? turnedCell(c) : c);
  const standing = <T extends TypedMark & { block: ForecastBlockKey; amountSen: number }>(id: string, x: T, turn: (x: T) => T): Printed<T> => {
    const at = places.get(id)?.at ?? x.block;
    return { ...(PNL_READS[at] === PNL_READS[x.block] ? x : turn(x)), block: at, home: x.block };
  };
  const lines = (own: Own): PrintedLines => ({
    fairs: own.fairs.map((x) => standing(LINE_ID.fair(x.key), x, turnedMark)),
    lines: own.lines.map((x) => standing(LINE_ID.account(x.code), x, (l) => ({ ...turnedMark(l), bySupplier: l.bySupplier.map(turnedSupplier) }))),
    figures: own.figures.map((x) => standing(LINE_ID.figure(x.id), x, turnedMark)),
  });
  return {
    at: (id) => places.get(id)?.at ?? null,
    turned, cell, lines,
    sen: (id, sen) => (turned(id) ? 0 - sen : sen),
    cells: (id, typed) => Object.fromEntries(Object.entries(typed).map(([key, c]) => [key, cell(id, c)])),
    month: (own) => {
      const on = lines(own);
      const { tradingIncomeSen, betweenSen } = own.totals;
      return { ...own, ...on, soldSen: tradingIncomeSen, totals: withCharges(printedTotals(own.totals, [...on.fairs, ...on.lines, ...on.figures]), betweenSen) };
    },
  };
}
