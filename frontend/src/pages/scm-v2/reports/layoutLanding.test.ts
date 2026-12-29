/* What the mark says is where a dragged row lands, on every report (owner 2026-12-28: 「我希望houzs的报表特别是cash flow，
   pnl都要能拖」; on the P&L from block to block, and whole blocks, 2026-12-29: 「PNL 大组拖着大组分类可以做了」): each row
   that can be held, over every part of every row of the table, its groups open and folded, is put there and the report laid
   again as the server lays it. Pinned: it stands right above or below the row the mark was at, or last in the group the mark
   was round, as deep as the mark began; one account printed as several rows is one place; nothing of the report is lost or
   printed twice, no row changes its figure, and the net profit stays. Made-up accounts and amounts. */
import { describe, expect, test } from 'vitest';
import {
  PNL_BLOCK_KEYS, eachPnlBlock, laidSum, layOutBlock, layOutCashRows, layOutPnl, pnlPlaces, pnlTotals, type CashFlowRow, type LaidLine, type LaidNode, type PnlBlock,
} from '../../../vendor/shared/report-laying';
import { lineOfId, type ForecastAccount } from '../../../vendor/shared/forecast-pnl';
import { blockShows, itemKey, withMove, type Flow, type Layout, type LayoutItem, type ReportKey } from '../../../vendor/scm/lib/report-layout';
import { balanceSheetLines, pnlLines, rpLines, type FlatLine } from '../../../vendor/scm/lib/report-monthly';
import { forecastBlocks } from '../forecastRows';
import { forecastTableRows } from '../forecastTable';
import { heldRow, laidRows, spotAt, type Chart, type MovableRow, type TableRow } from './layoutDrop';
import { statementLines, type StatementColumn, type StatementLine } from './statementColumns';
import { dropId, gridRows, inLayoutOrder, statementRows, type RowPlace } from './tableRows';

const COMPANY = 1;
const at = (code: string, flow?: Flow): LayoutItem => ({ kind: 'account', code, ...(flow ? { flow } : {}) });
const group = (id: string, children: LayoutItem[], more: { code?: string; hiddenFor?: number[]; flow?: 'in' | 'out' } = {}): LayoutItem => ({ kind: 'category', id, label: `Group ${id}`, children, ...more });
const line = (code: string, amountSen: number, more: Partial<LaidLine> = {}): LaidLine => ({ code, name: `Name ${code}`, amountSen, ...more });

type Figures = ReadonlyMap<string, string>;
type Read = { rows: TableRow[]; totals: string[]; figures: Figures; net: number | null };
type Table = { report: ReportKey; layout: Layout; chart: Chart | null; read: (layout: Layout) => Read };

const COLUMNS: StatementColumn[] = ['2026-12', '2026-11'].map((key) => ({ key, label: key, kind: 'period', from: `${key}-01`, to: `${key}-30`, pct: true }));
const twoMonthsWithLinesOfTheirOwn = (report: ReportKey, layout: Layout, lines: (month: number) => FlatLine[]): StatementLine[] =>
  inLayoutOrder(report, statementLines(COLUMNS, { '2026-12': lines(0), '2026-11': lines(1) }), layout);
const statement = (lines: StatementLine[]): Read => ({
  rows: statementRows(lines),
  totals: lines.filter((l) => l.id.startsWith('tot:')).map(dropId),
  figures: new Map(lines.filter((l) => l.kind === 'row').map((l) => [l.id, JSON.stringify(Object.values(l.cells).map((c) => Math.abs(c!.amountSen)))])),
  net: lines.find((l) => l.id === 'net:net')?.cells['2026-12']?.amountSen ?? null,
});

const SOLD = [line('500-0001', 900), line('500-0002', 100)];
const SPENT: LaidLine[][] = [
  [line('900-A001', 40), line('900-R001', 7), line('900-S000', 5), line('900-S001', 60, { key: 'team:HR', label: 'HR' }), line('900-S001', 30, { key: 'team:IT', label: 'IT' }), line('900-S002', 20), line('900-X001', 3), line('900-X002', 2)],
  [line('900-A001', 41), line('900-R002', 8), line('900-S001', 61, { key: 'team:HR', label: 'HR' }), line('900-S003', 9), line('900-X001', 4)],
];
const PNL: Layout = {
  version: 1,
  blocks: {
    tradingIncome: [at('500-0002')], costOfSales: [], taxation: [],
    otherIncome: [group('sundry', [at('599-0002')])],
    expenses: [
      group('staff', [at('900-S001'), group('extra', [at('900-S002'), at('900-S003')]), at('900-Z001')], { code: '900-S000' }),
      group('unseen', [at('900-X002')], { hiddenFor: [COMPANY] }), group('rent', [at('900-R001'), at('900-R002')]), at('900-A001'), group('empty', []),
    ],
  },
};
const EARNED = [line('599-0001', 1), line('599-0002', 2)];
const layPnl = (layout: Layout, month: number, own: Partial<Record<PnlBlock, LaidLine[]>> = {}) => {
  const lines: Partial<Record<PnlBlock, LaidLine[]>> = { tradingIncome: SOLD, otherIncome: EARNED, expenses: SPENT[month]!, ...own };
  return layOutPnl(eachPnlBlock((b) => ({ lines: lines[b] ?? [], figures: [] })), layout.blocks, COMPANY, null);
};
const pnlRead = (layout: Layout) => statement(twoMonthsWithLinesOfTheirOwn('pnl', layout, (m) => {
  const laid = layPnl(layout, m);
  return pnlLines({ layout: { baseSen: null, ...laid }, totals: pnlTotals((b) => laidSum(laid[b], null)) });
}));

const BALANCES: Layout = { version: 1, blocks: { assets: [group('bank', [at('310-0010'), at('310-0020')]), at('320-0000')], liabilities: [], equity: [at('100-0000'), at('110-0000')] } };
const balanceRead = (layout: Layout) => statement(twoMonthsWithLinesOfTheirOwn('balance_sheet', layout, () => {
  const block = (key: string, codes: string[]) => layOutBlock(layout.blocks[key] ?? [], codes.map((c, i) => line(c, i + 1)), COMPANY, null);
  return balanceSheetLines({
    layout: { baseSen: null, assets: block('assets', ['310-0010', '310-0020', '320-0000', '330-0000']), liabilities: block('liabilities', ['400-0000', '410-0000']), equity: block('equity', ['100-0000', '110-0000']) },
    totals: { assetsSen: 0, liabilitiesSen: 0, equitySen: 0, earningsSen: 0, checkSen: 0 },
  });
}));

const CASH: Layout = {
  version: 1,
  blocks: {
    accounts: [
      group('in', [group('customers', [at('300-0000', 'in')]), at('590-0000', 'in')], { flow: 'in' }),
      group('out', [group('pay', [at('900-S001', 'out'), group('hq', [at('900-S002', 'out'), at('900-S003', 'out')])], { code: '900-S000' }), at('900-A001', 'out'), at('300-0000', 'out')], { flow: 'out' }),
      { kind: 'subtotal', id: 'operation', label: 'Net operation' },
      group('unseen', [at('901-0000', 'net')], { flow: 'in', hiddenFor: [COMPANY] }),
      group('funding', [at('350-0000', 'net'), at('330-0000', 'in')], { flow: 'in' }),
      { kind: 'subtotal', id: 'net', label: 'Net cash' },
    ],
  },
};
const money = (key: string, totalSen: number, more: Partial<CashFlowRow> = {}): CashFlowRow => ({ key, code: key, name: `Name ${key}`, cells: { BANK: totalSen }, totalSen, ...more });
const customers = (part: string, totalSen: number, more: Partial<CashFlowRow> = {}) => money(`300-0000:${part}`, totalSen, { code: '300-0000', ...more });
const PAID = ['900-S000', '900-S001', '900-S002', '900-A001', '350-0000', '901-0000', '900-X001', '351-0000'].map((code, i) => money(code, 10 + i));
const BY_KIND = {
  receipts: [
    customers('DEP:CASH', 70, { group: { id: 'DEP', label: 'Deposit' } }), customers('DEP:CARD', 30, { group: { id: 'DEP', label: 'Deposit' } }), customers('BAL:CASH', 50, { group: { id: 'BAL', label: 'Balance' } }),
    customers('REFUND', -5), money('330-0000', 21), money('350-0000', 22), money('351-0000', 23), money('590-0000', 24), money('591-0000', 25), money('901-0000', 26), money('XFER:310-0099', 27, { code: '310-0099' }),
  ],
  payments: [...PAID, money('OPENING-BILLS:pay', 9, { code: null, category: 'pay' }), money('900-S003', 6)],
};
const BY_PARTY = { receipts: [customers('C1', 60), customers('C2', 90), ...BY_KIND.receipts.slice(4)], payments: [customers('C3', 4), ...PAID, money('900-S003', 6)] };
const cashRead = (rows: { receipts: CashFlowRow[]; payments: CashFlowRow[] }) => (layout: Layout) => statement(twoMonthsWithLinesOfTheirOwn('rp', layout, (m) => {
  const only = (list: CashFlowRow[]) => list.filter((r) => m === 0 ? r.key !== '900-S003' : r.key !== '900-S002');
  const { nodes, inSen, outSen } = layOutCashRows(layout.blocks.accounts!, { columns: [{ code: 'BANK' }], receipts: only(rows.receipts), payments: only(rows.payments) }, COMPANY);
  return rpLines({
    columns: [{ code: 'BANK', name: 'Bank' }], opening: { BANK: 0 }, layout: { tree: nodes, inSen, outSen },
    totals: { openingTotalSen: 0, receiptsTotalSen: 0, paymentsTotalSen: 0, closingTotalSen: 0, closing: { BANK: 0 } },
  });
}));

const FORECAST_ACCOUNTS: ForecastAccount[] = [
  ...['500-0001', '500-0002'].map((code) => ({ code, name: code, section: 'SALES', type: 'INCOME' })),
  ...['900-A001', '900-R001', '900-S000', '900-S001', '900-S002', '900-S003', '900-X001', '900-X002'].map((code) => ({ code, name: code, section: 'EXPENSES', type: 'EXPENSE' })),
];
const homeOf = (code: string): PnlBlock => (code.startsWith('500') ? 'tradingIncome' : code.startsWith('599') ? 'otherIncome' : 'expenses');
const forecastRead = (layout: Layout): Read => {
  const rows = forecastTableRows({
    dept: null, scopes: new Map([['2026-12', ['2026-12']]]), views: {}, blocks: forecastBlocks(FORECAST_ACCOUNTS, [], layout.blocks, COMPANY),
    showCodes: false, shows: () => true, line: () => ({ cells: {} }), figure: (id) => ({ id: `fig:${id}`, label: id, cells: {} }),
    apart: (block) => ({ first: block === 'expenses' ? [{ id: 'fair:rental', label: 'Rental', cells: {} }] : [], last: [] }),
    teams: { list: [], usual: () => 0, detail: () => undefined, parts: () => ({}) }, source: null, averaged: '', groupDetail: () => undefined, chargeDetail: () => undefined,
  });
  const places = pnlPlaces(layout.blocks, COMPANY);
  const table = gridRows(rows, (id): RowPlace | null => {
    const l = lineOfId(id);
    if (l?.kind !== 'account') return null;
    const home = homeOf(l.code);
    return { code: l.code, home: (places.get(l.code) ?? home) === home ? null : home };
  });
  return { rows: table, totals: table.filter((r) => r.depth === 0).map((r) => `total:${r.id}`), figures: new Map(), net: null };
};
const departmentRead = (layout: Layout): Read => {
  const placed = new Map<string, RowPlace>();
  const flat = (block: string, nodes: LaidNode[]) => nodes.map((n): Parameters<typeof gridRows>[0][number] => {
    if (n.kind === 'account') placed.set(`${block}:${n.id}`, { code: n.code!, home: n.home ?? null });
    return { id: `${block}:${n.id}`, label: n.label, cells: {}, ...(n.kind === 'account' ? {} : { kids: flat(block, n.children) }) };
  });
  const laid = layPnl(layout, 0, { tradingIncome: [] });
  const blocks = PNL_BLOCK_KEYS.filter((b) => blockShows(laid, b)).map((b) => ({ id: b, label: b, cells: {}, kids: flat(b, laid[b]) }));
  const rows = [...blocks, { id: 'between', label: 'Charges', cells: {}, kids: [{ id: 'between:x', label: 'X', cells: {} }] }];
  return { rows: gridRows(rows, (id) => placed.get(id) ?? null), totals: blocks.map((b) => `total:${b.id}`), figures: new Map(), net: pnlTotals((b) => laidSum(laid[b], null)).netProfitSen };
};

const names = (parties: boolean): Chart => ({ names: new Map([['300-0000', 'CUSTOMERS'], ['900-S001', 'SALARIES']]), parties });
const TABLES: Record<string, Table> = {
  'the Forecast P&L': { report: 'pnl', layout: PNL, chart: null, read: forecastRead },
  'the P&L by month': { report: 'pnl', layout: PNL, chart: names(false), read: pnlRead },
  "a department's page": { report: 'pnl', layout: PNL, chart: names(false), read: departmentRead },
  'the Balance Sheet': { report: 'balance_sheet', layout: BALANCES, chart: names(false), read: balanceRead },
  'the Cash Flow': { report: 'rp', layout: CASH, chart: names(false), read: cashRead(BY_KIND) },
  'the Cash Flow by debtor / creditor': { report: 'rp', layout: CASH, chart: names(true), read: cashRead(BY_PARTY) },
};

/** What a row is in the layout: a whole block, once it is moved, the group it became. */
const keyOfItem = (item: MovableRow['item']): string => (item.kind === 'block' ? `block:${item.key}` : itemKey(item));
type Unit = { key: string; depth: number; parent: string | null; known: boolean };
function eachItemOnce({ report, chart }: Table, rows: readonly TableRow[], layout: Layout): { units: Unit[]; keyOf: (id: string) => string } {
  const laid = laidRows(report, rows, layout, chart);
  const keyOf = (id: string): string => { const r = laid.get(id); return r && 'item' in r && r.kind !== 'block' ? itemKey(r.item) : id; };
  const units = new Map<string, Unit>();
  const over: Array<{ key: string; depth: number }> = [];
  for (const { id, depth } of rows) {
    while (over.length > 0 && over.at(-1)!.depth >= depth) over.pop();
    const key = keyOf(id);
    const parent = over.at(-1)?.key ?? null;
    over.push({ key, depth });
    if (key !== parent && !units.has(key)) units.set(key, { key, depth, parent, known: laid.has(id) });
  }
  return { units: [...units.values()], keyOf };
}
const printed = (rows: readonly TableRow[]): string[] => [...new Set(rows.flatMap((r) => (r.line && !r.id.includes(':grp:') ? [r.id.replace(/^(in|out|net|[a-z]+):(?=acc:)/i, '')] : [])))].sort();

describe.each(Object.entries(TABLES))('%s', (_name, table) => {
  const { report, layout, chart, read } = table;
  const now = read(layout);
  const laid = laidRows(report, now.rows, layout, chart);
  const { units, keyOf } = eachItemOnce(table, now.rows, layout);
  const held = [...new Map(now.rows.filter((r) => heldRow(laid, r.id)).map((r) => [keyOf(r.id), r.id])).values()];
  const overs = [...now.rows.map((r) => r.id), ...now.totals, ...now.rows.filter((r) => ['group', 'unassigned'].includes(laid.get(r.id)?.kind ?? '')).map((r) => `total:${r.id}`)];

  test.each(held)('%s lands where the mark says', (id) => {
    const from = heldRow(laid, id)!;
    const key = keyOfItem(from.item);
    let landed = 0;
    const laidAt = new Map<string, Read & { after: Unit[] }>();
    const readAt = (to: string, moved: Layout) => {
      const then = laidAt.get(to) ?? { ...read(moved), after: [] };
      if (!laidAt.has(to)) laidAt.set(to, { ...then, after: eachItemOnce(table, then.rows, moved).units });
      return laidAt.get(to)!;
    };
    for (const over of overs) for (const part of [0.05, 0.4, 0.6, 0.95]) for (const open of [true, false]) {
      const spot = spotAt(report, laid, layout, from, over, part, () => open);
      if (!spot) continue;
      landed += 1;
      const said = `${over} at ${part}, ${open ? 'open' : 'folded'}: ${JSON.stringify(spot)}`;
      const moved = withMove(layout, { block: spot.block, item: from.item, to: spot.to })!;
      const { after, ...then } = readAt(JSON.stringify([spot.block, spot.to]), moved);
      expect(printed(then.rows), said).toEqual(printed(now.rows));
      expect(then.net, said).toBe(now.net);
      const changed = [...then.figures].filter(([row, sen]) => now.figures.has(row) && now.figures.get(row) !== sen);
      expect(changed, said).toEqual([]);
      const total = over.startsWith('total:');
      const row = keyOf(total ? over.slice('total:'.length) : over);
      const kind = laid.get(total ? over.slice('total:'.length) : over)!.kind;
      if (spot.to === 'unassigned') {
        const code = from.item.kind === 'account' ? from.item.code : '';
        const home = after.filter((u) => u.key === key || u.key === `a:in:${code}` || u.key === `a:out:${code}`).map((u) => u.parent);
        expect(home.length, said).toBeGreaterThan(0);
        expect(home.every((p) => p?.includes('unassigned')), said).toBe(true);
        continue;
      }
      const there = after.find((u) => u.key === key)!;
      expect(there.depth, said).toBe(spot.mark === 'on' ? spot.depth + 1 : spot.depth);
      const beside = after.filter((u) => u.parent === there.parent && u.known && !u.key.includes('unassigned')).map((u) => u.key);
      const prev = beside[beside.indexOf(key) - 1] ?? null;
      const next = beside[beside.indexOf(key) + 1] ?? null;
      const own = units.find((u) => u.parent === there.parent && laid.get(u.key)?.kind === 'own')?.key ?? null;
      if (!after.some((u) => u.key === row) && kind !== 'unassigned') continue;
      if (spot.mark === 'on') expect([there.parent, next], said).toEqual([row, null]);
      else if (kind === 'unassigned') expect(next, said).toBeNull();
      else if (spot.mark === 'above') expect(total ? [there.parent, next] : next, said).toEqual(total && kind !== 'subtotal' ? [row, null] : row);
      else if (there.parent === row) expect([null, own], said).toContain(prev);
      else expect(prev, said).toBe(row);
    }
    expect(landed).toBeGreaterThan(2);
  });
});
