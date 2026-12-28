// ----------------------------------------------------------------------------
// cashFlowMonthTotal — the running month whole (owner 2026-12-28 「做」: 已经收付的 +
// 月底前还要收付的): the month's Actual and its Upcoming added up, line by line, as one
// more report on the same tree. A line only one of them has stands where that one has
// it; a line splits into Settlement and Deposit where both split it; each % is of the
// sums, as the server reckons one report's (a receipt of the first In category, a
// payment of the payments). What is behind a figure is behind both.
// ----------------------------------------------------------------------------

import { pctOf, type LaidNode, type SettleDeposit } from '../../../vendor/scm/lib/report-layout';
import type { RpReport, RpRow } from '../../../vendor/scm/lib/rp-report-queries';

const COLUMN = { code: 'MONTH', name: 'Month total' };

/** `b`'s items added to `a`'s by id; one `a` lacks is placed after the item before it in `b`. */
function addedById<T>(a: readonly T[], b: readonly T[], idOf: (x: T) => string, add: (x: T, y: T) => T): T[] {
  const out = [...a];
  let last = -1;
  for (const y of b) {
    const at = out.findIndex((x) => idOf(x) === idOf(y));
    if (at >= 0) out[at] = add(out[at]!, y);
    else out.splice(last + 1, 0, y);
    last = at >= 0 ? at : last + 1;
  }
  return out;
}

const addedParts = (a: SettleDeposit | undefined, b: SettleDeposit | undefined): SettleDeposit | undefined =>
  (a && b ? { settlementSen: a.settlementSen + b.settlementSen, depositSen: a.depositSen + b.depositSen } : undefined);
const nodeId = (n: LaidNode): string => n.id;
const addNode = (a: LaidNode, b: LaidNode): LaidNode => ({
  ...a, amountSen: a.amountSen + b.amountSen, sd: addedParts(a.sd, b.sd), children: addedById(a.children, b.children, nodeId, addNode),
});
const addRow = (a: RpRow, b: RpRow): RpRow => ({ ...a, totalSen: a.totalSen + b.totalSen });
const rowKey = (r: RpRow): string => r.key;

/** A line of the one column there is: its share of its side, no figure per bank account. */
const onOneColumn = (n: LaidNode, base: number | null): LaidNode => ({
  ...n, cells: { [COLUMN.code]: n.amountSen }, pct: n.kind === 'subtotal' ? null : pctOf(n.amountSen, base), children: n.children.map((k) => onOneColumn(k, base)),
});

export function monthTotal(actual: RpReport, upcoming: RpReport): RpReport {
  const tree = addedById(actual.layout.tree, upcoming.layout.tree, nodeId, addNode);
  const inBase = tree.find((n) => n.flow === 'in')?.amountSen ?? null;
  const outBase = tree.filter((n) => n.flow === 'out').reduce((sen, n) => sen + n.amountSen, 0);
  const rows = (side: 'receipts' | 'payments'): RpRow[] =>
    addedById(actual[side], upcoming[side], rowKey, addRow).map((r) => ({ ...r, cells: { [COLUMN.code]: r.totalSen } }));
  const opening = actual.totals.openingTotalSen;
  const inSen = actual.totals.receiptsTotalSen + upcoming.totals.receiptsTotalSen;
  const outSen = actual.totals.paymentsTotalSen + upcoming.totals.paymentsTotalSen;
  const closing = opening + inSen - outSen;
  return {
    from: actual.from, to: actual.to, byParty: actual.byParty, columns: [COLUMN],
    opening: { [COLUMN.code]: opening },
    receipts: rows('receipts'), payments: rows('payments'),
    totals: {
      receipts: { [COLUMN.code]: inSen }, payments: { [COLUMN.code]: outSen }, closing: { [COLUMN.code]: closing },
      openingTotalSen: opening, receiptsTotalSen: inSen, paymentsTotalSen: outSen, closingTotalSen: closing,
    },
    entries: [...actual.entries, ...upcoming.entries],
    layout: {
      stored: actual.layout.stored, tree: tree.map((n) => onOneColumn(n, n.flow === 'in' ? inBase : outBase)),
      inSen: actual.layout.inSen + upcoming.layout.inSen, outSen: actual.layout.outSen + upcoming.layout.outSen,
    },
    card: actual.card,
  };
}
