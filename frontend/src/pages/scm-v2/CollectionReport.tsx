// ----------------------------------------------------------------------------
// CollectionReport — the Collection & merchant tab (owner 2026-12-07: Collection
// balance = Cash flow settlement amount, Collection Deposit = Cash flow deposit;
// 会根据 sales order 的 method 来分类，然后再分 detail，就分成多个 level; 这个
// collection report 可以改成 collection & merchant，原本的 merchant 可以 remove).
// Four views, the one shown named in the URL (?cview=):
//   DEPOSIT / BALANCE — the order payments paid in the period, by the day paid,
//     split as the Cash Flow splits them, so a view's total is the Cash Flow's
//     Deposit or Settlement. A method (the company's own name) opens to its
//     detail — a card or instalment payment's bank, then its plan; a transfer's
//     type — and the detail to the payments, each opening its sales order. Every
//     line shows what the card money cost and the card payments not matched in
//     Merchant Recon yet. Vouchers, moves between orders and money recorded in
//     AutoCount are listed under the total, not in it. Deposit marks the orders
//     paid under the threshold (10%–90% or Other…) by the period's end.
//   BY SALESMAN — the money in per salesman (CollectionMethods, owner 2026-12-04).
//   BY BANK — the Merchant charges report, moved in unchanged (MerchantChargesTab).
// The figures are the server's: GET /accounting/reports/collection, docs/modules/accounting.md.
// ----------------------------------------------------------------------------

import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { downloadCSV, guardFormula } from '../../lib/csv';
import {
  useCollectionReport, type CollectionLine, type CollectionNode, type CollectionReport, type CollectionView,
} from '../../vendor/scm/lib/collection-report-queries';
import { NumberInput } from '../../vendor/scm/components/NumberInput';
import { AMOUNT_COLUMN, PCT_COLUMN, type ReportSheet, type SheetColumn, type SheetRow, type SheetValue } from '../../vendor/scm/lib/report-sheet';
import { fmtDate, fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { CollectionMethods } from './CollectionMethods';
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

export type MoneyView = 'deposit' | 'balance';
type View = MoneyView | 'salesman' | 'bank';
const VIEWS: ReadonlyArray<{ value: View; label: string }> = [
  { value: 'deposit', label: 'Deposit' }, { value: 'balance', label: 'Balance' },
  { value: 'salesman', label: 'By salesman' }, { value: 'bank', label: 'By bank' },
];
const viewOf = (raw: string | null): View => VIEWS.find((v) => v.value === raw)?.value ?? 'deposit';
const VIEW_NAME: Record<MoneyView, string> = { deposit: 'Deposit', balance: 'Balance' };
const THRESHOLDS = [10, 20, 30, 40, 50, 60, 70, 80, 90] as const;

type Cell = { text: string; under?: boolean; sheet: SheetValue };
const BLANK: Cell = { text: '', sheet: null };

const HEADS: Record<MoneyView, readonly string[]> = {
  deposit: ['Method / detail / payment', 'Payments', 'Deposit', 'Charges', 'Charge %', 'Not matched', 'Under N%'],
  balance: ['Method / detail / payment', 'Payments', 'Balance', 'Charges', 'Charge %', 'Not matched'],
};
const DEPOSIT_WIDTHS = {
  defaults: ['minmax(340px,1fr)', '80px', '124px', '100px', '84px', '100px', '96px'],
  min: [220, 56, 90, 72, 60, 72, 64],
  fit: [false, true, true, true, true, true, true],
} satisfies ColumnWidthSpec;
const WIDTHS: Record<MoneyView, ColumnWidthSpec> = {
  deposit: DEPOSIT_WIDTHS,
  balance: { defaults: DEPOSIT_WIDTHS.defaults.slice(0, -1), min: DEPOSIT_WIDTHS.min.slice(0, -1), fit: DEPOSIT_WIDTHS.fit.slice(0, -1) },
};
const headOf = (h: string, thresholdPct: number): string => (h === 'Under N%' ? `Under ${thresholdPct}%` : h);

/** A row as the screen draws it: a group (a method, bank, plan or transfer type) or a payment, at its depth. */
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
    out.push({ kind: 'node', node, depth: trail.length, path, trail: at, isOpen, outside });
    if (!isOpen) continue;
    out.push(...shownRows(node.children, path, at, open, onlyUnder, outside));
    for (const line of node.lines) if (!onlyUnder || line.under) out.push({ kind: 'line', line, depth: at.length, outside });
  }
  return out;
}

type NodeRole = 'group' | 'total' | 'outside';
const nodeCells = (n: CollectionNode, view: MoneyView, role: NodeRole): Cell[] => {
  const charged = role !== 'outside';
  return [
    { text: String(n.payments), sheet: String(n.payments) },
    { text: fmtRm(n.amountSen), sheet: n.amountSen },
    charged ? { text: fmtRm(n.chargeSen), sheet: n.chargeSen } : BLANK,
    charged ? { text: pct2(n.chargePct), sheet: n.chargePct } : BLANK,
    n.notMatched > 0 ? { text: String(n.notMatched), under: role === 'group', sheet: String(n.notMatched) } : BLANK,
    ...(view === 'deposit' ? [role === 'outside' ? BLANK : { text: String(n.under), under: role === 'group' && n.under > 0, sheet: String(n.under) }] : []),
  ];
};

const lineCells = (l: CollectionLine, view: MoneyView): Cell[] => [
  BLANK,
  { text: fmtRm(l.amountSen), sheet: l.amountSen },
  l.chargePct == null ? BLANK : { text: fmtRm(l.chargeSen ?? 0), sheet: l.chargeSen ?? 0 },
  l.chargePct == null ? BLANK : { text: pct2(l.chargePct), sheet: l.chargePct },
  l.chargeSen == null ? { text: 'not matched', under: true, sheet: 'not matched' } : BLANK,
  ...(view === 'deposit' ? [l.under ? { text: 'under', under: true, sheet: 'under' } : BLANK] : []),
];

const lineSub = (l: CollectionLine): string =>
  [l.salesperson, fmtDate(l.paidOn), l.orderPaidPct == null ? '' : `order ${pct1(l.orderPaidPct)} paid`, l.note].filter(Boolean).join(' · ');

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The tiles of a view: the money in (the Cash Flow's line), what the card money cost, the card payments not matched
 *  yet and, on Deposit, the orders under the line. */
export function collectionTiles(r: CollectionReport, view: MoneyView): ReportTile[] {
  const t = r[view].total;
  const tiles: ReportTile[] = [
    {
      key: 'in', label: view === 'deposit' ? 'Deposit in' : 'Balance in', value: fmtRm(t.amountSen),
      sub: `${plural(t.payments, 'payment')} · the Cash Flow's ${view === 'deposit' ? 'Deposit' : 'Settlement'}`,
    },
    { key: 'charges', label: 'Charges', value: fmtRm(t.chargeSen), sub: `${pct2(t.chargePct)} of the ${view === 'deposit' ? 'deposit' : 'balance'}` },
    {
      key: 'unmatched', label: 'Not matched', value: String(t.notMatched),
      sub: t.notMatched > 0 ? `card payments · ${fmtRm(t.notMatchedSen)}` : 'card payments all matched', tone: t.notMatched > 0 ? 'late' : 'plain',
    },
  ];
  if (view === 'deposit') {
    tiles.push({ key: 'under', label: `Under ${r.thresholdPct}%`, value: String(t.under), sub: 'orders paid under the line by the end', tone: t.under > 0 ? 'late' : 'plain' });
  }
  return tiles;
}

const noteOf = (view: MoneyView, thresholdPct: number): string => {
  const how = 'By method, under the company\'s own names; a card or instalment payment by its bank and plan, a transfer by its type. '
    + 'A card payment costs its share of the merchant report lines it was matched with in Merchant Recon, the statement charge included; '
    + 'one not matched yet has no charge until it is. Charge % is the charges over the money. '
    + 'Vouchers, moves between orders and money recorded in AutoCount are listed under the total, not in it.';
  return view === 'deposit'
    ? 'The order payments paid in the period, by the day paid, that the Cash Flow counts as Deposit: all but those that bring an order to '
      + `paid in full after its first day. A refund counts here, as on the Cash Flow. ${how} Under ${thresholdPct}% counts the orders paid less `
      + `than ${thresholdPct}% of their value by the period's end, each once.`
    : 'The order payments paid in the period, by the day paid, that the Cash Flow counts as Settlement: those that bring an order to paid in '
      + `full after its first day. ${how}`;
};

const esc = (v: string | number | null): string => `"${guardFormula(String(v ?? '')).replace(/"/g, '""')}"`;

/** The view as a CSV: every group at every level and the total, then every payment, whatever is open on the screen. */
export function collectionCsv(r: CollectionReport, view: MoneyView, onlyUnder: boolean): string {
  const v = r[view];
  const deposit = view === 'deposit';
  const under = `Under ${r.thresholdPct}%`;
  const out: string[] = [];
  out.push(['Method / detail', 'In total', 'Payments', VIEW_NAME[view], 'Charges', 'Charge %', 'Not matched', ...(deposit ? [under] : [])].map(esc).join(','));
  const groups = (nodes: readonly CollectionNode[], trail: readonly string[], inTotal: boolean) => {
    for (const n of nodes) {
      if (onlyUnder && n.under === 0) continue;
      const at = [...trail, n.label];
      out.push([at.join(' / '), inTotal ? 'yes' : 'no', n.payments, fmtRm(n.amountSen), fmtRm(n.chargeSen), pct2(n.chargePct), n.notMatched,
        ...(deposit ? [inTotal ? n.under : ''] : [])].map(esc).join(','));
      groups(n.children, at, inTotal);
    }
  };
  groups(v.groups, [], true);
  const t = v.total;
  out.push(['Total', 'yes', t.payments, fmtRm(t.amountSen), fmtRm(t.chargeSen), pct2(t.chargePct), t.notMatched, ...(deposit ? [t.under] : [])].map(esc).join(','));
  groups(v.outside, [], false);
  out.push('');
  out.push(['Method / detail', 'In total', 'SO', 'Paid on', 'Salesman', 'Customer', 'Amount', 'Charges', 'Charge %', 'Not matched',
    ...(deposit ? ['Order paid %', under] : []), 'Note'].map(esc).join(','));
  const payments = (nodes: readonly CollectionNode[], trail: readonly string[], inTotal: boolean) => {
    for (const n of nodes) {
      const at = [...trail, n.label];
      payments(n.children, at, inTotal);
      for (const l of n.lines) {
        if (onlyUnder && !l.under) continue;
        out.push([at.join(' / '), inTotal ? 'yes' : 'no', l.docNo, l.paidOn, l.salesperson, l.customer, fmtRm(l.amountSen),
          l.chargePct == null ? '' : fmtRm(l.chargeSen ?? 0), l.chargePct == null ? '' : pct2(l.chargePct), l.chargeSen == null ? 'not matched' : '',
          ...(deposit ? [l.orderPaidPct == null ? '' : pct1(l.orderPaidPct), l.under ? 'under' : ''] : []), l.note].map(esc).join(','));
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
  const v = r[view];
  const columns: SheetColumn[] = HEADS[view].slice(1).map((h) => {
    const label = headOf(h, r.thresholdPct);
    if (h === 'Charge %') return PCT_COLUMN(label);
    return h === 'Payments' || h === 'Not matched' || h === 'Under N%' ? { label, kind: 'text' } : AMOUNT_COLUMN(label);
  });
  const toSheet = (s: Shown): SheetRow => (s.kind === 'node'
    ? { kind: 'row', depth: s.depth, label: s.node.label, cells: nodeCells(s.node, view, s.outside ? 'outside' : 'group').map((c) => c.sheet) }
    : { kind: 'memo', depth: s.depth, label: `${s.line.docNo} · ${lineSub(s.line)}`, cells: lineCells(s.line, view).map((c) => c.sheet) });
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
    meta: [{ label: 'Paid', value: `${fmtDate(r.from)} – ${fmtDate(r.to)}` }, ...(view === 'deposit' ? [{ label: 'Threshold', value: `${r.thresholdPct}%` }] : [])],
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
    if (next === 'deposit') q.delete(COLLECTION_VIEW_PARAM); else q.set(COLLECTION_VIEW_PARAM, next);
    return q;
  }, { replace: true });
  const viewTool = <ReportTool label="View"><Segmented options={VIEWS} value={view} onChange={setView} label="View" /></ReportTool>;
  if (view === 'salesman') return <CollectionMethods viewTool={viewTool} />;
  if (view === 'bank') return <MerchantChargesTab viewTool={viewTool} />;
  return <CollectionMoney view={view} viewTool={viewTool} />;
};

const EMPTY_TOTAL: CollectionNode = {
  key: 'total', label: 'Total', payments: 0, amountSen: 0, chargeSen: 0, chargePct: 0, notMatched: 0, notMatchedSen: 0, under: 0, children: [], lines: [],
};
const EMPTY_VIEW: CollectionView = { groups: [], outside: [], total: EMPTY_TOTAL };
const emptyReport = (thresholdPct: number): CollectionReport => ({
  from: '', to: '', thresholdPct, salespeople: [], deposit: EMPTY_VIEW, balance: EMPTY_VIEW,
});

const CollectionMoney = ({ view, viewTool }: { view: MoneyView; viewTool: ReactNode }) => {
  const r = useReportRange();
  const [threshold, setThreshold] = useState(50);
  const [other, setOther] = useState(false);
  const [onlyUnderPicked, setOnlyUnder] = useState(false);
  const [salesperson, setSalesperson] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const q = useCollectionReport(r.usable ? r.from : '', r.usable ? r.to : '', threshold, salesperson);
  const d = q.data;
  const depositWidths = useColumnWidths('cmd', WIDTHS.deposit);
  const balanceWidths = useColumnWidths('cmb', WIDTHS.balance);
  const cw = view === 'deposit' ? depositWidths : balanceWidths;
  const onlyUnder = view === 'deposit' && onlyUnderPicked;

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
  const subtitle = r.usable
    ? `${period} · money in by the day paid · ${view === 'deposit' ? `the Cash Flow's Deposit, orders under ${threshold}% marked` : 'the Cash Flow\'s Settlement'}`
    : 'Pick dates.';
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
        <ReportTool label="Salesman">
          <select className={co.select} value={salesperson ?? ''} onChange={(e) => setSalesperson(e.target.value || null)} aria-label="Salesman">
            <option value="">Every salesman</option>
            {sellers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </ReportTool>
        {view === 'deposit' && (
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
              <NumberInput sign="unsigned" decimal={false} value={threshold} aria-label="Deposit threshold percent" className={`${co.select} ${co.other}`}
                onValueChange={(n) => { if (n != null && n > 0 && n <= 100) setThreshold(n); }} />
            )}
          </ReportTool>
        )}
        {view === 'deposit' && (
          <ReportTool label="Orders">
            <Segmented options={[{ value: 'all', label: 'All' }, { value: 'under', label: `Only under ${threshold}%` }]} value={onlyUnderPicked ? 'under' : 'all'}
              onChange={(v) => setOnlyUnder(v === 'under')} label="Orders" />
          </ReportTool>
        )}
      </ReportToolbar>
      {!r.usable && <ReportMessage>Pick dates.</ReportMessage>}
      {r.usable && q.isError && <ReportMessage tone="error">The report did not load — adjust the dates to retry.</ReportMessage>}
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
  const v = d[view];
  const rows = shownRows(v.groups, groupBase(view), [], open, onlyUnder, false);
  const outside = shownRows(v.outside, outsideBase(view), [], open, onlyUnder, true);
  const none = v.groups.length === 0 && v.outside.length === 0;
  return (
    <div className={co.card}>
      <div data-cw-root={view === 'deposit' ? 'cmd' : 'cmb'} className={co.grid} style={{ minWidth }} role="table" aria-label={`Collection & merchant · ${VIEW_NAME[view]}`}>
        <div data-cw-row="" className={`${co.row} ${co.head}`} style={{ gridTemplateColumns: template }} role="row">
          {HEADS[view].map((h, i) => (
            <div key={h} data-cw-cell={i} role="columnheader" className={`${co.headCell} ${i > 0 ? co.num : ''}`}>
              <span data-cw-lbl="">{headOf(h, d.thresholdPct)}</span>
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
          <span className={co.sub}> · {lineSub(l)}</span>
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
        <div key={i} role="cell" className={`${co.cell} ${co.num} ${c.under ? co.under : ''}`}><span data-cw-lbl="">{c.text}</span></div>
      ))}
    </div>
  );
}
