// ----------------------------------------------------------------------------
// CollectionReport — the Collection & merchant tab (owner 2026-12-07: Collection
// balance = Cash flow settlement amount, Collection Deposit = Cash flow deposit;
// 会根据 sales order 的 method 来分类，然后再分 detail，就分成多个 level; 这个
// collection report 可以改成 collection & merchant，原本的 merchant 可以 remove;
// then 在一个界面要可以 by sales man, 点开 by 大类，然后再 by 小类, and 点开
// collection & merchant 时是先看到 by salesman). Four views, the one shown named in
// the URL (?cview=), By salesman when none is:
//   BY SALESMAN — every salesman's order payments paid in the period, by the day
//     paid. A salesman opens to the methods (the company's own names), a method
//     to its detail — a card or instalment payment's bank with its plan after
//     the name, a transfer's type — and the detail to the payments, each opening
//     its sales order. Deposit and Balance (the Cash Flow's) stand side by side,
//     each with the value of the orders it came in on and its share of that
//     (owner 2026-12-30). Vouchers, moves between orders and AutoCount money
//     are listed under their salesman, greyed, in no total.
//   DEPOSIT / BALANCE — the same money by method: a method opens to its detail —
//     a card or instalment payment's bank, then its plan; a transfer's type —
//     and the detail to the payments; the money in no total is listed under the
//     total. Deposit can pick one salesman.
//   Every line shows what the card money cost and the card payments not matched
//   in Merchant Recon yet. By salesman and Deposit mark the orders paid under
//   the threshold (10%–90% or Other…) by the period's end.
//   BY BANK — the Merchant charges report, moved in unchanged (MerchantChargesTab).
// The figures are the server's: GET /accounting/reports/collection, docs/modules/accounting.md.
// ----------------------------------------------------------------------------

import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { downloadCSV, guardFormula } from '../../lib/csv';
import {
  useCollectionReport, type CollectionLine, type CollectionNode, type CollectionReport, type CollectionView,
} from '../../vendor/scm/lib/collection-report-queries';
import { NumberInput } from '../../vendor/scm/components/NumberInput';
import { AMOUNT_COLUMN, PCT_COLUMN, type ReportSheet, type SheetColumn, type SheetRow, type SheetValue } from '../../vendor/scm/lib/report-sheet';
import { fmtDate, fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { MerchantChargesTab } from './MerchantChargesReport';
import { COLLECTION_VIEW_PARAM } from './reports-catalog';
import { FinanceDocLink } from './finance/FinanceDocLink';
import { useColumnWidths, type ColumnWidthSpec } from './finance/useColumnWidths';
import { FinanceDateRange } from './reports/FinanceDateRange';
import { useReportRange } from './reports/useReportRange';
import {
  ReportExports, ReportHeaderActions, ReportMessage, ReportMore, ReportTiles, ReportTool, ReportToolbar, Segmented, useReportSubtitle,
  type ReportTile,
} from './reports/reportParts';
import co from './reports/Collection.module.css';

export const fmtRm = (sen: number): string => fmtSenPlain(sen);
const pct1 = (pct: number): string => `${pct.toFixed(1)}%`;
const pct2 = (pct: number): string => `${pct.toFixed(2)}%`;

export type MoneyView = 'salesman' | 'deposit' | 'balance';
type View = MoneyView | 'bank';
const VIEWS: ReadonlyArray<{ value: View; label: string }> = [
  { value: 'salesman', label: 'By salesman' }, { value: 'deposit', label: 'Deposit' },
  { value: 'balance', label: 'Balance' }, { value: 'bank', label: 'By bank' },
];
const viewOf = (raw: string | null): View => VIEWS.find((v) => v.value === raw)?.value ?? 'salesman';
const VIEW_NAME: Record<MoneyView, string> = { salesman: 'By salesman', deposit: 'Deposit', balance: 'Balance' };
const MONEY_WORD: Record<MoneyView, string> = { salesman: 'money in', deposit: 'deposit', balance: 'balance' };
const WIDTH_KEY: Record<MoneyView, string> = { salesman: 'cms', deposit: 'cmd', balance: 'cmb' };
const THRESHOLDS = [10, 20, 30, 40, 50, 60, 70, 80, 90] as const;

const marksUnder = (view: MoneyView): boolean => view !== 'balance';
const dataOf = (r: CollectionReport, view: MoneyView): CollectionView => (view === 'salesman' ? r.bySalesman : r[view]);

type Cell = { text: string; under?: boolean; rate?: boolean; sheet: SheetValue };
const BLANK: Cell = { text: '', sheet: null };

type Head = { label: string; group?: string };
const heads = (...labels: string[]): Head[] => labels.map((label) => ({ label }));
const sideHeads = (side: 'Deposit' | 'Balance'): Head[] =>
  ['Sales amount', side, `${side} %`].map((label) => ({ label, group: `${side} collection` }));
const HEADS: Record<MoneyView, readonly Head[]> = {
  salesman: [
    ...heads('Salesman / method / detail / payment', 'Payments'), ...sideHeads('Deposit'), ...sideHeads('Balance'),
    ...heads('Total', 'Charges', 'Charge %', 'Not matched', 'Under N%'),
  ],
  deposit: heads('Method / detail / payment', 'Payments', 'Deposit', 'Charges', 'Charge %', 'Not matched', 'Under N%'),
  balance: heads('Method / detail / payment', 'Payments', 'Balance', 'Charges', 'Charge %', 'Not matched'),
};
const COUNT_HEADS: readonly string[] = ['Payments', 'Not matched', 'Under N%'];
const DEPOSIT_WIDTHS = {
  defaults: ['minmax(340px,1fr)', '80px', '124px', '100px', '84px', '100px', '96px'],
  min: [220, 56, 90, 72, 60, 72, 64],
  fit: [false, true, true, true, true, true, true],
} satisfies ColumnWidthSpec;
const WIDTHS: Record<MoneyView, ColumnWidthSpec> = {
  salesman: {
    defaults: ['minmax(216px,1fr)', '58px', '96px', '96px', '66px', '96px', '92px', '66px', '96px', '76px', '62px', '78px', '68px'],
    min: [200, 56, 84, 84, 60, 84, 84, 60, 90, 72, 60, 72, 64],
    fit: [false, true, true, true, true, true, true, true, true, true, true, true, true],
  },
  deposit: DEPOSIT_WIDTHS,
  balance: { defaults: DEPOSIT_WIDTHS.defaults.slice(0, -1), min: DEPOSIT_WIDTHS.min.slice(0, -1), fit: DEPOSIT_WIDTHS.fit.slice(0, -1) },
};
const headOf = (h: string, thresholdPct: number): string => (h === 'Under N%' ? `Under ${thresholdPct}%` : h);

/** A row as the screen draws it: a group (a salesman, method, bank, plan or transfer type) or a payment, at its depth.
 *  outside: in no total, the group's own mark or the one above it. */
export type Shown =
  | { kind: 'node'; node: CollectionNode; depth: number; path: string; trail: string[]; isOpen: boolean; outside: boolean }
  | { kind: 'line'; line: CollectionLine; depth: number; outside: boolean };

/** Groups as the screen shows them: a group, and under an open one the level below it, then its own payments.
 *  `onlyUnder` keeps the groups and payments under the line. A group's path is its place on the screen. */
export function shownRows(
  nodes: readonly CollectionNode[], base: string, trail: readonly string[], open: ReadonlySet<string>, onlyUnder: boolean, outside: boolean,
): Shown[] {
  const out: Shown[] = [];
  for (const node of nodes) {
    if (onlyUnder && node.under === 0) continue;
    const path = `${base}/${node.key}`;
    const isOpen = open.has(path);
    const at = [...trail, node.label];
    const grey = outside || node.outside;
    out.push({ kind: 'node', node, depth: trail.length, path, trail: at, isOpen, outside: grey });
    if (!isOpen) continue;
    out.push(...shownRows(node.children, path, at, open, onlyUnder, grey));
    for (const line of node.lines) if (!onlyUnder || line.under) out.push({ kind: 'line', line, depth: at.length, outside: grey });
  }
  return out;
}

type NodeRole = 'group' | 'total' | 'outside';
const money = (sen: number): Cell => ({ text: fmtRm(sen), sheet: sen });
const rate = (pct: number | null): Cell => ({ text: pct == null ? '' : pct1(pct), sheet: pct, rate: true });
const nodeMoney = (n: CollectionNode, view: MoneyView, role: NodeRole): Cell[] => {
  if (view !== 'salesman') return [money(n.amountSen)];
  const some = (sen: number): Cell => (sen === 0 && role !== 'total' ? { text: '', sheet: 0 } : money(sen));
  const side = (salesSen: number, sen: number, pct: number | null): Cell[] => [role === 'outside' ? BLANK : some(salesSen), some(sen), rate(pct)];
  return [
    ...side(n.depositSalesSen, n.depositSen, n.depositPct), ...side(n.balanceSalesSen, n.balanceSen, n.balancePct),
    role === 'outside' ? BLANK : money(n.amountSen),
  ];
};
const nodeCells = (n: CollectionNode, view: MoneyView, role: NodeRole): Cell[] => {
  const charged = role !== 'outside';
  return [
    { text: String(n.payments), sheet: String(n.payments) },
    ...nodeMoney(n, view, role),
    charged ? { text: fmtRm(n.chargeSen), sheet: n.chargeSen } : BLANK,
    charged ? { text: pct2(n.chargePct), sheet: n.chargePct } : BLANK,
    n.notMatched > 0 ? { text: String(n.notMatched), under: role === 'group', sheet: String(n.notMatched) } : BLANK,
    ...(marksUnder(view) ? [role === 'outside' ? BLANK : { text: String(n.under), under: role === 'group' && n.under > 0, sheet: String(n.under) }] : []),
  ];
};

const lineMoney = (l: CollectionLine, view: MoneyView): Cell[] => {
  const amount = money(l.amountSen);
  if (view !== 'salesman') return [amount];
  const side = (kind: CollectionLine['kind']): Cell[] =>
    (l.kind === kind ? [l.salesSen == null ? BLANK : money(l.salesSen), amount, rate(l.salesPct)] : [BLANK, BLANK, rate(null)]);
  return [...side('deposit'), ...side('balance'), BLANK];
};
const lineCells = (l: CollectionLine, view: MoneyView): Cell[] => [
  BLANK,
  ...lineMoney(l, view),
  l.chargePct == null ? BLANK : { text: fmtRm(l.chargeSen ?? 0), sheet: l.chargeSen ?? 0 },
  l.chargePct == null ? BLANK : { text: pct2(l.chargePct), sheet: l.chargePct },
  l.chargeSen == null ? { text: 'not matched', under: true, sheet: 'not matched' } : BLANK,
  ...(marksUnder(view) ? [l.under ? { text: 'under', under: true, sheet: 'under' } : BLANK] : []),
];

const linePieces = (l: CollectionLine, view: MoneyView): string[] =>
  [view === 'salesman' ? '' : l.salesperson, fmtDate(l.paidOn), l.orderPaidPct == null ? '' : `order ${pct1(l.orderPaidPct)} paid`, l.note].filter(Boolean);

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The tiles of a view: the money in (the Cash Flow's lines; on By salesman with its share of the orders it came in on),
 *  what the card money cost, the card payments not matched yet and, on By salesman and Deposit, the orders under the line. */
export function collectionTiles(r: CollectionReport, view: MoneyView): ReportTile[] {
  const t = dataOf(r, view).total;
  const rated = (payments: number, salesSen: number, pct: number | null): ReactNode => (
    <span className={co.tileNote}>
      {plural(payments, 'payment')}
      {pct != null && <> <span className={co.piece}>· <b className={co.tileRate}>{pct1(pct)}</b> of {fmtRm(salesSen)}</span></>}
    </span>
  );
  const moneyIn: ReportTile[] = view === 'salesman'
    ? [
      { key: 'deposit', label: 'Deposit in', value: fmtRm(t.depositSen), sub: rated(r.deposit.total.payments, t.depositSalesSen, t.depositPct) },
      { key: 'balance', label: 'Balance in', value: fmtRm(t.balanceSen), sub: rated(r.balance.total.payments, t.balanceSalesSen, t.balancePct) },
    ]
    : [{
      key: 'in', label: view === 'deposit' ? 'Deposit in' : 'Balance in', value: fmtRm(t.amountSen),
      sub: `${plural(t.payments, 'payment')} · the Cash Flow's ${view === 'deposit' ? 'Deposit' : 'Settlement'}`,
    }];
  const tiles: ReportTile[] = [
    ...moneyIn,
    { key: 'charges', label: 'Charges', value: fmtRm(t.chargeSen), sub: `${pct2(t.chargePct)} of the ${MONEY_WORD[view]}` },
    {
      key: 'unmatched', label: 'Not matched', value: String(t.notMatched),
      sub: t.notMatched > 0 ? `card payments · ${fmtRm(t.notMatchedSen)}` : 'card payments all matched', tone: t.notMatched > 0 ? 'late' : 'plain',
    },
  ];
  if (marksUnder(view)) {
    tiles.push({ key: 'under', label: `Under ${r.thresholdPct}%`, value: String(t.under), sub: 'orders paid under the line by the end', tone: t.under > 0 ? 'late' : 'plain' });
  }
  return tiles;
}

const CHARGES_NOTE = 'A card payment costs its share of the merchant report lines it was matched with in Merchant Recon, the statement charge included; '
  + 'one not matched yet has no charge until it is. Charge % is the charges over the money.';
const underNote = (thresholdPct: number): string =>
  `Under ${thresholdPct}% counts the orders paid less than ${thresholdPct}% of their value by the period's end, each once.`;

const noteOf = (view: MoneyView, thresholdPct: number): string => {
  if (view === 'salesman') {
    return 'Every salesman\'s order payments paid in the period, by the day paid. A salesman opens to the methods, under the company\'s own names; '
      + 'a method to its detail — a card or instalment payment\'s bank with its plan after the name, a transfer\'s type — and the detail to the payments. '
      + 'Deposit and Balance are split as the Cash Flow splits them, so their totals are the Cash Flow\'s Deposit and Settlement. '
      + 'Sales amount is the amount of the orders this money came in on, each order once, whatever month they were taken in; '
      + 'a payment for two orders counts both, and an order paid by two methods is under each of them. '
      + 'Deposit % and Balance % are the money over it. '
      + `${CHARGES_NOTE} Vouchers, moves between orders and money recorded in AutoCount are listed under their salesman, greyed, in no total. `
      + underNote(thresholdPct);
  }
  const how = 'By method, under the company\'s own names; a card or instalment payment by its bank and plan, a transfer by its type. '
    + `${CHARGES_NOTE} Vouchers, moves between orders and money recorded in AutoCount are listed under the total, not in it.`;
  return view === 'deposit'
    ? 'The order payments paid in the period, by the day paid, that the Cash Flow counts as Deposit: all but those that bring an order to '
      + `paid in full after its first day. A refund counts here, as on the Cash Flow. ${how} ${underNote(thresholdPct)}`
    : 'The order payments paid in the period, by the day paid, that the Cash Flow counts as Settlement: those that bring an order to paid in '
      + `full after its first day. ${how}`;
};

const esc = (v: string | number | null): string => `"${guardFormula(String(v ?? '')).replace(/"/g, '""')}"`;

/** The view as a CSV: every group at every level and the total, then every payment, whatever is open on the screen. */
export function collectionCsv(r: CollectionReport, view: MoneyView, onlyUnder: boolean): string {
  const v = dataOf(r, view);
  const marks = marksUnder(view);
  const bySeller = view === 'salesman';
  const under = `Under ${r.thresholdPct}%`;
  const first = bySeller ? 'Salesman / method / detail' : 'Method / detail';
  const moneyHeads = bySeller
    ? ['Deposit sales amount', 'Deposit', 'Deposit %', 'Balance sales amount', 'Balance', 'Balance %', 'Total']
    : [VIEW_NAME[view]];
  const pctText = (pct: number | null): string => (pct == null ? '' : pct1(pct));
  const sums = (n: CollectionNode, counted: boolean): string[] => (bySeller
    ? [
      counted ? fmtRm(n.depositSalesSen) : '', fmtRm(n.depositSen), pctText(n.depositPct),
      counted ? fmtRm(n.balanceSalesSen) : '', fmtRm(n.balanceSen), pctText(n.balancePct), counted ? fmtRm(n.amountSen) : '',
    ]
    : [fmtRm(n.amountSen)]);
  const out: string[] = [];
  out.push([first, 'In total', 'Payments', ...moneyHeads, 'Charges', 'Charge %', 'Not matched', ...(marks ? [under] : [])].map(esc).join(','));
  const groups = (nodes: readonly CollectionNode[], trail: readonly string[], inTotal: boolean) => {
    for (const n of nodes) {
      if (onlyUnder && n.under === 0) continue;
      const at = [...trail, n.label];
      const counted = inTotal && !n.outside;
      out.push([at.join(' / '), counted ? 'yes' : 'no', n.payments, ...sums(n, counted), fmtRm(n.chargeSen), pct2(n.chargePct), n.notMatched,
        ...(marks ? [counted ? n.under : ''] : [])].map(esc).join(','));
      groups(n.children, at, counted);
    }
  };
  groups(v.groups, [], true);
  const t = v.total;
  out.push(['Total', 'yes', t.payments, ...sums(t, true), fmtRm(t.chargeSen), pct2(t.chargePct), t.notMatched, ...(marks ? [t.under] : [])].map(esc).join(','));
  groups(v.outside, [], false);
  out.push('');
  out.push([first, 'In total', 'SO', 'Paid on', ...(bySeller ? [] : ['Salesman']), 'Customer', ...(bySeller ? ['Sales amount', 'Deposit', 'Deposit %', 'Balance', 'Balance %'] : ['Amount']),
    'Charges', 'Charge %', 'Not matched', ...(marks ? ['Order paid %', under] : []), 'Note'].map(esc).join(','));
  const payments = (nodes: readonly CollectionNode[], trail: readonly string[], inTotal: boolean) => {
    for (const n of nodes) {
      const at = [...trail, n.label];
      const counted = inTotal && !n.outside;
      payments(n.children, at, counted);
      for (const l of n.lines) {
        if (onlyUnder && !l.under) continue;
        const own = [fmtRm(l.amountSen), pctText(l.salesPct)];
        const amounts = bySeller
          ? [l.salesSen == null ? '' : fmtRm(l.salesSen), ...(l.kind === 'deposit' ? [...own, '', ''] : ['', '', ...own])]
          : [fmtRm(l.amountSen)];
        out.push([at.join(' / '), counted ? 'yes' : 'no', l.docNo, l.paidOn, ...(bySeller ? [] : [l.salesperson]), l.customer, ...amounts,
          l.chargePct == null ? '' : fmtRm(l.chargeSen ?? 0), l.chargePct == null ? '' : pct2(l.chargePct), l.chargeSen == null ? 'not matched' : '',
          ...(marks ? [l.orderPaidPct == null ? '' : pct1(l.orderPaidPct), l.under ? 'under' : ''] : []), l.note].map(esc).join(','));
      }
    }
  };
  payments(v.groups, [], true);
  payments(v.outside, [], false);
  return `${out.join('\n')}\n`;
}

const groupBase = (view: MoneyView): string => view;
const outsideBase = (view: MoneyView): string => `${view}:out`;

/** The view as the screen shows it — the opened groups' levels and payments included — for Excel and PDF. */
export function collectionSheet(r: CollectionReport, view: MoneyView, onlyUnder: boolean, open: ReadonlySet<string>, subtitle: string): ReportSheet {
  const v = dataOf(r, view);
  const columnOf = (h: Head): SheetColumn => {
    const label = headOf(h.label, r.thresholdPct);
    if (COUNT_HEADS.includes(h.label)) return { label, kind: 'text' };
    return h.label.endsWith('%') ? PCT_COLUMN(label) : AMOUNT_COLUMN(label);
  };
  const columns = HEADS[view].slice(1).map((h): SheetColumn => ({ ...columnOf(h), ...(h.group ? { group: h.group } : {}) }));
  const toSheet = (s: Shown): SheetRow => (s.kind === 'node'
    ? { kind: 'row', depth: s.depth, label: s.node.label, cells: nodeCells(s.node, view, s.outside ? 'outside' : 'group').map((c) => c.sheet) }
    : { kind: 'memo', depth: s.depth, label: [s.line.docNo, ...linePieces(s.line, view)].join(' · '), cells: lineCells(s.line, view).map((c) => c.sheet) });
  const rows: SheetRow[] = shownRows(v.groups, groupBase(view), [], open, onlyUnder, false).map(toSheet);
  rows.push({ kind: 'total', depth: 0, label: 'Total', cells: nodeCells(v.total, view, 'total').map((c) => c.sheet) });
  const outside = shownRows(v.outside, outsideBase(view), [], open, onlyUnder, true);
  if (outside.length > 0) {
    rows.push({ kind: 'block', depth: 0, label: 'Not in the total', cells: [] });
    rows.push(...outside.map(toSheet));
  }
  return {
    title: `Collection & merchant · ${VIEW_NAME[view]}`,
    subtitle,
    meta: [{ label: 'Paid', value: `${fmtDate(r.from)} – ${fmtDate(r.to)}` }, ...(marksUnder(view) ? [{ label: 'Threshold', value: `${r.thresholdPct}%` }] : [])],
    tables: [{ columns, rows }],
    notes: [noteOf(view, r.thresholdPct)],
  };
}

/** The tab: the View switch, in the URL, and the view it names. */
export const CollectionTab = () => {
  const [params, setParams] = useSearchParams();
  const view = viewOf(params.get(COLLECTION_VIEW_PARAM));
  const setView = (next: View) => setParams((prev) => {
    const q = new URLSearchParams(prev);
    if (next === 'salesman') q.delete(COLLECTION_VIEW_PARAM); else q.set(COLLECTION_VIEW_PARAM, next);
    return q;
  }, { replace: true });
  const viewTool = <ReportTool label="View"><Segmented options={VIEWS} value={view} onChange={setView} label="View" /></ReportTool>;
  if (view === 'bank') return <MerchantChargesTab viewTool={viewTool} />;
  return <CollectionMoney view={view} viewTool={viewTool} />;
};

const EMPTY_TOTAL: CollectionNode = {
  key: 'total', label: 'Total', outside: false, payments: 0, depositSen: 0, balanceSen: 0, amountSen: 0,
  chargeSen: 0, chargePct: 0, notMatched: 0, notMatchedSen: 0, under: 0,
  depositSalesSen: 0, depositPct: null, balanceSalesSen: 0, balancePct: null, children: [], lines: [],
};
const EMPTY_VIEW: CollectionView = { groups: [], outside: [], total: EMPTY_TOTAL };
const emptyReport = (thresholdPct: number): CollectionReport => ({
  from: '', to: '', thresholdPct, salespeople: [], bySalesman: EMPTY_VIEW, deposit: EMPTY_VIEW, balance: EMPTY_VIEW,
});

const subtitleOf = (view: MoneyView, threshold: number): string => {
  if (view === 'salesman') return `Deposit and Balance as the Cash Flow counts them, orders under ${threshold}% marked`;
  return view === 'deposit' ? `the Cash Flow's Deposit, orders under ${threshold}% marked` : 'the Cash Flow\'s Settlement';
};

const CollectionMoney = ({ view, viewTool }: { view: MoneyView; viewTool: ReactNode }) => {
  const r = useReportRange();
  const [threshold, setThreshold] = useState(50);
  const [other, setOther] = useState(false);
  const [onlyUnderPicked, setOnlyUnder] = useState(false);
  const [salesperson, setSalesperson] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const q = useCollectionReport(r.usable ? r.from : '', r.usable ? r.to : '', threshold, view === 'salesman' ? null : salesperson);
  const d = q.data;
  const salesmanWidths = useColumnWidths(WIDTH_KEY.salesman, WIDTHS.salesman);
  const depositWidths = useColumnWidths(WIDTH_KEY.deposit, WIDTHS.deposit);
  const balanceWidths = useColumnWidths(WIDTH_KEY.balance, WIDTHS.balance);
  const cw = { salesman: salesmanWidths, deposit: depositWidths, balance: balanceWidths }[view];
  const marks = marksUnder(view);
  const onlyUnder = marks && onlyUnderPicked;

  const [sellers, setSellers] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    if (d) setSellers(d.salespeople);
  }, [d]);

  const toggle = (path: string) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(path)) next.delete(path); else next.add(path);
    return next;
  });

  const period = `${fmtDate(r.from)} – ${fmtDate(r.to)}`;
  const subtitle = r.usable ? `${period} · money in by the day paid · ${subtitleOf(view, threshold)}` : 'Pick dates.';
  useReportSubtitle(subtitle);
  const thresholdChoice = other || !(THRESHOLDS as readonly number[]).includes(threshold) ? 'other' : String(threshold);
  const fileBase = `collection-${view}-${r.from}-${r.to}`;

  return (
    <>
      <ReportHeaderActions>
        <ReportExports sheet={() => (d ? collectionSheet(d, view, onlyUnder, open, subtitle) : null)} fileBase={fileBase} />
        <ReportMore items={[{ label: 'CSV', disabled: !d, onClick: () => { if (d) downloadCSV(`${fileBase}.csv`, collectionCsv(d, view, onlyUnder)); } }]} />
      </ReportHeaderActions>
      <ReportToolbar>
        <FinanceDateRange />
        {viewTool}
        {view !== 'salesman' && (
          <ReportTool label="Salesman">
            <select className={co.select} value={salesperson ?? ''} onChange={(e) => setSalesperson(e.target.value || null)} aria-label="Salesman">
              <option value="">Every salesman</option>
              {sellers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </ReportTool>
        )}
        {marks && (
          <ReportTool label="Threshold">
            <select className={co.select} value={thresholdChoice} aria-label="Threshold"
              onChange={(e) => {
                if (e.target.value === 'other') { setOther(true); return; }
                setOther(false);
                setThreshold(Number(e.target.value));
              }}>
              {THRESHOLDS.map((t) => <option key={t} value={String(t)}>{t}%</option>)}
              <option value="other">Other…</option>
            </select>
            {thresholdChoice === 'other' && (
              <NumberInput sign="unsigned" decimal={false} value={threshold} aria-label="Deposit percent to reach" className={`${co.select} ${co.other}`}
                onValueChange={(n) => { if (n != null && n > 0 && n <= 100) setThreshold(n); }} />
            )}
          </ReportTool>
        )}
        {marks && (
          <ReportTool label="Orders">
            <Segmented options={[{ value: 'all', label: 'All' }, { value: 'under', label: `Only under ${threshold}%` }]} value={onlyUnderPicked ? 'under' : 'all'}
              onChange={(v) => setOnlyUnder(v === 'under')} label="Orders" />
          </ReportTool>
        )}
      </ReportToolbar>
      {!r.usable && <ReportMessage>Pick dates.</ReportMessage>}
      {r.usable && q.isError && <ReportMessage tone="error">The report did not load — change the dates to try again.</ReportMessage>}
      {r.usable && !q.isError && (
        <ReportTiles label="Collection figures"
          tiles={d ? collectionTiles(d, view) : collectionTiles(emptyReport(threshold), view).map((t) => ({ ...t, value: '' }))} pending={!d} />
      )}
      {r.usable && q.isLoading && <div className={`skeleton ${co.card}`} style={{ height: 240 }} aria-busy="true" aria-label="Working the period out" />}
      {d && (
        <>
          <MoneyGrid d={d} view={view} onlyUnder={onlyUnder} open={open} onToggle={toggle} template={cw.template} minWidth={cw.minWidth} handle={cw.handle} />
          <div className={co.foot}>
            <p className={co.note}>{noteOf(view, d.thresholdPct)}</p>
            {cw.custom && <button type="button" className={co.reset} onClick={cw.reset}>Reset column widths</button>}
          </div>
        </>
      )}
    </>
  );
};

function MoneyGrid({ d, view, onlyUnder, open, onToggle, template, minWidth, handle }: {
  d: CollectionReport; view: MoneyView; onlyUnder: boolean; open: ReadonlySet<string>; onToggle: (path: string) => void;
  template: string; minWidth: number; handle: ReturnType<typeof useColumnWidths>['handle'];
}) {
  const v = dataOf(d, view);
  const rows = shownRows(v.groups, groupBase(view), [], open, onlyUnder, false);
  const outside = shownRows(v.outside, outsideBase(view), [], open, onlyUnder, true);
  const none = v.groups.length === 0 && v.outside.length === 0;
  return (
    <div className={co.card}>
      <div data-cw-root={WIDTH_KEY[view]} className={co.grid} style={{ minWidth }} role="table" aria-label={`Collection & merchant · ${VIEW_NAME[view]}`}>
        <GroupHeads heads={HEADS[view]} template={template} />
        <div data-cw-row="" className={`${co.row} ${co.head}`} style={{ gridTemplateColumns: template }} role="row">
          {HEADS[view].map((h, i) => (
            <div key={`${h.group ?? ''}/${h.label}`} data-cw-cell={i} role="columnheader"
              className={`${co.headCell} ${i > 0 ? co.num : ''} ${h.group && h.label.endsWith('%') ? co.rateHead : ''}`}>
              <span data-cw-lbl="">{headOf(h.label, d.thresholdPct)}</span>
              <span className={co.resize} {...handle(i)}><span className={co.resizeLine} /></span>
            </div>
          ))}
        </div>
        {none && <p className={co.empty}>No money came in during the period.</p>}
        {!none && rows.length === 0 && onlyUnder && <p className={co.empty}>No order under the line.</p>}
        {rows.map((s) => <ShownLine key={rowKey(s)} s={s} view={view} template={template} onToggle={onToggle} />)}
        {!none && <Line template={template} className={co.total} cells={nodeCells(v.total, view, 'total')} name="Total" />}
        {outside.length > 0 && (
          <>
            <div className={co.outsideHead} role="row"><span role="cell">Not in the total</span></div>
            {outside.map((s) => <ShownLine key={rowKey(s)} s={s} view={view} template={template} onToggle={onToggle} />)}
          </>
        )}
      </div>
    </div>
  );
}

function GroupHeads({ heads: columns, template }: { heads: readonly Head[]; template: string }) {
  const runs: Array<{ at: number; group: string | undefined; columns: number }> = [];
  for (const [at, h] of columns.entries()) {
    const last = runs.at(-1);
    if (last && last.at > 0 && last.group === h.group) last.columns += 1; else runs.push({ at, group: h.group, columns: 1 });
  }
  if (!runs.some((r) => r.group)) return null;
  return (
    <div data-cw-row="" className={`${co.row} ${co.groups}`} style={{ gridTemplateColumns: template }} role="row">
      {runs.map((r) => (r.group
        ? <div key={r.at} role="columnheader" aria-colspan={r.columns} className={co.group} style={{ gridColumn: `span ${r.columns}` }}>{r.group}</div>
        : <div key={r.at} style={{ gridColumn: `span ${r.columns}` }} />))}
    </div>
  );
}

const rowKey = (s: Shown): string => (s.kind === 'node' ? s.path : `${s.outside ? 'out' : 'in'}#${s.line.id}`);
const INDENT = 18;

function ShownLine({ s, view, template, onToggle }: { s: Shown; view: MoneyView; template: string; onToggle: (path: string) => void }) {
  const muted = s.outside ? co.outside : '';
  if (s.kind === 'line') {
    const l = s.line;
    return (
      <Line template={template} className={`${co.order} ${muted}`} cells={lineCells(l, view)} data={{ 'data-payment': l.id }} name={(
        <span className={co.lineName} style={{ paddingLeft: s.depth * INDENT }}>
          <FinanceDocLink to={`/scm/sales-orders/${encodeURIComponent(l.docNo)}`}>{l.docNo}</FinanceDocLink>
          {linePieces(l, view).map((piece) => <Fragment key={piece}>{' '}<span className={co.piece}>· {piece}</span></Fragment>)}
        </span>
      )} />
    );
  }
  const top = s.depth === 0;
  const look = top ? `${co.seller} ${s.isOpen ? co.sellerOpen : ''}` : co.method;
  return (
    <Line template={template} className={`${look} ${muted}`} cells={nodeCells(s.node, view, s.outside ? 'outside' : 'group')} data={{ 'data-node': s.path }} name={(
      <span className={top ? co.nodeName : co.methodName} style={{ paddingLeft: s.depth * INDENT }}>
        <button type="button" className={co.toggle} onClick={() => onToggle(s.path)} aria-expanded={s.isOpen}
          aria-label={`${s.isOpen ? 'Hide' : 'Show'} ${s.trail.join(' · ')}`}>
          {s.isOpen ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
          <span>{s.node.label}</span>
        </button>
        {s.outside && view === 'salesman' && <span className={co.sub}> · in no total</span>}
      </span>
    )} />
  );
}

function Line({ template, className, name, cells, data }: {
  template: string; className: string; name: ReactNode; cells: Cell[]; data?: Record<string, string>;
}) {
  return (
    <div data-cw-row="" className={`${co.row} ${className}`} style={{ gridTemplateColumns: template }} role="row" {...data}>
      <div role="cell" className={co.cell}>{name}</div>
      {cells.map((c, i) => (
        <div key={i} role="cell" className={`${co.cell} ${co.num} ${c.under ? co.under : ''} ${c.rate ? co.rate : ''}`}><span data-cw-lbl="">{c.text}</span></div>
      ))}
    </div>
  );
}
