// ----------------------------------------------------------------------------
// CollectionMethods — the Collection & merchant tab's By salesman view, once
// Methods & charges (owner
// 2026-12-04: merchant charge 和 collection combine，我需要看到这个人收了多少钱、
// 多少 percent，然后他的收款是用什么方式去收的; then 按收钱日期). Per salesman, the
// money paid in the period by the day it was paid: online, card (instalments
// included) and cash, what the card money cost and its % of the money in, and
// the card payments not matched to a merchant report yet. A salesman opens to
// the payments; a payment opens its sales order. The figures are the server's
// (GET /accounting/reports/collection-methods, docs/modules/accounting.md).
// ----------------------------------------------------------------------------

import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { downloadCSV, guardFormula } from '../../lib/csv';
import {
  useCollectionMethods, type MethodPayment, type MethodReport, type MethodRow,
} from '../../vendor/scm/lib/collection-report-queries';
import { AMOUNT_COLUMN, PCT_COLUMN, type ReportSheet, type SheetColumn, type SheetRow, type SheetValue } from '../../vendor/scm/lib/report-sheet';
import { fmtDate, fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { FinanceDocLink } from './finance/FinanceDocLink';
import { useColumnWidths, type ColumnWidthSpec } from './finance/useColumnWidths';
import { FinanceDateRange } from './reports/FinanceDateRange';
import { useReportRange } from './reports/useReportRange';
import {
  ReportExports, ReportHeaderActions, ReportMessage, ReportMore, ReportTiles, ReportTool, ReportToolbar, useReportSubtitle,
  type ReportTile,
} from './reports/reportParts';
import co from './reports/Collection.module.css';

const fmtRm = (sen: number): string => fmtSenPlain(sen);
const pct1 = (pct: number): string => `${pct.toFixed(1)}%`;
const pct2 = (pct: number): string => `${pct.toFixed(2)}%`;
const shareOf = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 10_000) / 100 : 0);

type Cell = { text: string; under?: boolean; sheet: SheetValue };
const BLANK: Cell = { text: '', sheet: null };

const HEADS = ['Salesman / payment', 'Payments', 'Money in', 'Online', 'Card', 'Cash', 'Charges', 'Charge %', 'Not matched'] as const;
const WIDTHS: ColumnWidthSpec = {
  defaults: ['minmax(300px,1fr)', '76px', '116px', '108px', '108px', '100px', '92px', '76px', '96px'],
  min: [200, 56, 90, 80, 80, 80, 72, 60, 72],
  fit: [false, true, true, true, true, true, true, true, true],
};

const NOTE = 'Money in is the order payments by the day they were paid, as the Cash Flow counts them; conversions between orders and money recorded in AutoCount are left out. '
  + 'A fair voucher (the Voucher method) is left out too: it is owed by the organiser, on VOUCHER RECEIVED, until the organiser pays. '
  + 'A card payment costs its share of the merchant report lines it was matched with in Merchant Recon, the statement charge included; one not matched yet has no charge until it is. '
  + 'Card includes instalments. Charge % is the charges over all the money in.';

const sellerKey = (row: MethodRow): string => row.salespersonId ?? `agent:${row.salesperson}`;
const notMatchedYet = (p: MethodPayment): boolean => p.channel === 'card' && p.chargeSen == null;
const totalLabel = (r: MethodReport): string => `Total · ${r.rows.length} salesm${r.rows.length === 1 ? 'an' : 'en'}`;
const paymentNote = (p: MethodPayment): string =>
  [notMatchedYet(p) ? 'not matched' : '', p.orderCancelled ? 'cancelled order' : ''].filter(Boolean).join('; ');
const paymentName = (p: MethodPayment): string =>
  `${fmtDate(p.paidOn)} · ${p.docNo} · ${p.how}${p.orderCancelled ? ' · cancelled order' : ''}`;

const sellerCells = (row: MethodRow, marked: boolean): Cell[] => [
  { text: String(row.payments), sheet: String(row.payments) },
  { text: fmtRm(row.collectedSen), sheet: row.collectedSen },
  { text: fmtRm(row.onlineSen), sheet: row.onlineSen },
  { text: fmtRm(row.cardSen), sheet: row.cardSen },
  { text: fmtRm(row.cashSen), sheet: row.cashSen },
  { text: fmtRm(row.chargeSen), sheet: row.chargeSen },
  { text: pct2(row.chargePct), sheet: row.chargePct },
  { text: String(row.notMatched), under: marked && row.notMatched > 0, sheet: String(row.notMatched) },
];

const paymentCells = (p: MethodPayment): Cell[] => {
  const on = (channel: MethodPayment['channel']): Cell => (p.channel === channel ? { text: fmtRm(p.amountSen), sheet: p.amountSen } : BLANK);
  const charge = p.channel === 'card' ? p.chargeSen : null;
  return [
    BLANK,
    { text: fmtRm(p.amountSen), sheet: p.amountSen },
    on('online'), on('card'), on('cash'),
    charge == null ? BLANK : { text: fmtRm(charge), sheet: charge },
    charge == null ? BLANK : { text: pct2(shareOf(charge, p.amountSen)), sheet: shareOf(charge, p.amountSen) },
    notMatchedYet(p) ? { text: 'not matched', under: true, sheet: 'not matched' } : BLANK,
  ];
};

/** The tiles: the money in, how it came in, what the card money cost, and the card payments not matched yet. */
export function methodTiles(r: MethodReport): ReportTile[] {
  const t = r.totals;
  const of = (sen: number): string => `${pct1(shareOf(sen, t.collectedSen))} of money in`;
  return [
    { key: 'in', label: 'Money in', value: fmtRm(t.collectedSen), sub: `${t.payments} payment${t.payments === 1 ? '' : 's'} · by payment date` },
    { key: 'online', label: 'Online', value: fmtRm(t.onlineSen), sub: of(t.onlineSen) },
    { key: 'card', label: 'Card', value: fmtRm(t.cardSen), sub: of(t.cardSen) },
    { key: 'cash', label: 'Cash', value: fmtRm(t.cashSen), sub: of(t.cashSen) },
    { key: 'charges', label: 'Charges', value: fmtRm(t.chargeSen), sub: `${pct2(t.chargePct)} of money in` },
    {
      key: 'unmatched', label: 'Not matched', value: String(t.notMatched),
      sub: t.notMatched > 0 ? `card payments · ${fmtRm(t.notMatchedSen)}` : 'card payments all matched',
      tone: t.notMatched > 0 ? 'late' : 'plain',
    },
  ];
}

/** The view as a CSV: a line per salesman and the total, then a line per payment. */
export function methodsCsv(r: MethodReport): string {
  const esc = (v: string | number | null) => `"${guardFormula(String(v ?? '')).replace(/"/g, '""')}"`;
  const lines: string[] = [HEADS.map((h, i) => (i === 0 ? 'Salesman' : h)).map(esc).join(',')];
  for (const row of [...r.rows, r.totals]) {
    lines.push([row.salesperson, row.payments, fmtRm(row.collectedSen), fmtRm(row.onlineSen), fmtRm(row.cardSen), fmtRm(row.cashSen),
      fmtRm(row.chargeSen), pct2(row.chargePct), row.notMatched].map(esc).join(','));
  }
  lines.push('');
  lines.push(['Salesman', 'Paid on', 'SO', 'Method', 'Amount', 'Channel', 'Charge', 'Note'].map(esc).join(','));
  for (const row of r.rows) {
    for (const p of row.list) {
      lines.push([row.salesperson, p.paidOn, p.docNo, p.how, fmtRm(p.amountSen), p.channel,
        p.chargeSen == null ? '' : fmtRm(p.chargeSen), paymentNote(p)].map(esc).join(','));
    }
  }
  return `${lines.join('\n')}\n`;
}

/** The view as the screen shows it, the opened salesmen's payments included, for Excel and PDF. */
export function methodsSheet(r: MethodReport, open: ReadonlySet<string>, subtitle: string): ReportSheet {
  const columns: SheetColumn[] = HEADS.slice(1).map((h) =>
    h === 'Charge %' ? PCT_COLUMN(h) : h === 'Payments' || h === 'Not matched' ? { label: h, kind: 'text' } : AMOUNT_COLUMN(h));
  const rows: SheetRow[] = [];
  for (const row of r.rows) {
    rows.push({ kind: 'row', depth: 0, label: row.salesperson, cells: sellerCells(row, true).map((c) => c.sheet) });
    if (!open.has(sellerKey(row))) continue;
    for (const p of row.list) rows.push({ kind: 'memo', depth: 1, label: paymentName(p), cells: paymentCells(p).map((c) => c.sheet) });
  }
  rows.push({ kind: 'total', depth: 0, label: totalLabel(r), cells: sellerCells(r.totals, false).map((c) => c.sheet) });
  return {
    title: 'Collection & merchant · By salesman',
    subtitle,
    meta: [{ label: 'Paid', value: `${fmtDate(r.from)} – ${fmtDate(r.to)}` }],
    tables: [{ columns, rows }],
    notes: [NOTE],
  };
}

const EMPTY_ROW: MethodRow = {
  salespersonId: null, salesperson: '', payments: 0, collectedSen: 0, onlineSen: 0, cardSen: 0, cashSen: 0,
  chargeSen: 0, chargePct: 0, notMatched: 0, notMatchedSen: 0, list: [],
};
const EMPTY: MethodReport = { from: '', to: '', rows: [], totals: EMPTY_ROW };

/** The By salesman view; `viewTool` is the tab's View switch, drawn in this view's toolbar. */
export function CollectionMethods({ viewTool }: { viewTool: ReactNode }) {
  const r = useReportRange();
  const [salesperson, setSalesperson] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const q = useCollectionMethods(r.usable ? r.from : '', r.usable ? r.to : '', salesperson);
  const d = q.data;
  const cw = useColumnWidths('com', WIDTHS);

  const [sellers, setSellers] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    if (d && salesperson == null) setSellers(d.rows.filter((x) => x.salespersonId).map((x) => ({ id: x.salespersonId as string, name: x.salesperson })));
  }, [d, salesperson]);

  const toggle = (row: MethodRow) => setOpen((prev) => {
    const next = new Set(prev);
    const k = sellerKey(row);
    if (next.has(k)) next.delete(k); else next.add(k);
    return next;
  });

  const period = `${fmtDate(r.from)} – ${fmtDate(r.to)}`;
  const subtitle = r.usable ? `${period} · money in by the day paid · by method, with what the card money cost` : 'Pick dates.';
  useReportSubtitle(subtitle);
  const fileBase = `collection-methods-${r.from}-${r.to}`;

  return (
    <>
      <ReportHeaderActions>
        <ReportExports sheet={() => (d ? methodsSheet(d, open, subtitle) : null)} fileBase={fileBase} />
        <ReportMore items={[{ label: 'CSV', disabled: !d, onClick: () => { if (d) downloadCSV(`${fileBase}.csv`, methodsCsv(d)); } }]} />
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
      </ReportToolbar>
      {!r.usable && <ReportMessage>Pick dates.</ReportMessage>}
      {r.usable && q.isError && <ReportMessage tone="error">The report did not load — adjust the dates to retry.</ReportMessage>}
      {r.usable && !q.isError && (
        <ReportTiles label="Collection figures" tiles={d ? methodTiles(d) : methodTiles(EMPTY).map((t) => ({ ...t, value: '' }))} pending={!d} />
      )}
      {r.usable && q.isLoading && <div className={`skeleton ${co.card}`} style={{ height: 240 }} aria-busy="true" aria-label="Working the period out" />}
      {d && (
        <>
          <div className={co.card}>
            <div data-cw-root="com" className={co.grid} style={{ minWidth: cw.minWidth }} role="table" aria-label="Collection & merchant · By salesman">
              <div data-cw-row="" className={`${co.row} ${co.head}`} style={{ gridTemplateColumns: cw.template }} role="row">
                {HEADS.map((h, i) => (
                  <div key={h} data-cw-cell={i} role="columnheader" className={`${co.headCell} ${i > 0 ? co.num : ''}`}>
                    <span data-cw-lbl="">{h}</span>
                    <span className={co.resize} {...cw.handle(i)}><span className={co.resizeLine} /></span>
                  </div>
                ))}
              </div>
              {d.rows.length === 0 && <p className={co.empty}>No money came in during the period.</p>}
              {d.rows.map((row) => {
                const isOpen = open.has(sellerKey(row));
                return (
                  <Fragment key={sellerKey(row)}>
                    <Line template={cw.template} className={`${co.seller} ${isOpen ? co.sellerOpen : ''}`} cells={sellerCells(row, true)} name={(
                      <button type="button" className={co.toggle} onClick={() => toggle(row)} aria-expanded={isOpen}
                        aria-label={`${isOpen ? 'Hide' : 'Show'} the payments of ${row.salesperson}`}>
                        {isOpen ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
                        <span>{row.salesperson}</span>
                      </button>
                    )} />
                    {isOpen && row.list.map((p) => (
                      <Line key={p.id} template={cw.template} className={co.order} cells={paymentCells(p)} data={{ 'data-payment': p.id }} name={(
                        <span className={co.orderName}>
                          <span>{fmtDate(p.paidOn)} · </span>
                          <FinanceDocLink to={`/scm/sales-orders/${encodeURIComponent(p.docNo)}`}>{p.docNo}</FinanceDocLink>
                          <span className={co.sub}> · {p.how}</span>
                          {p.orderCancelled && <span className={co.under}> · cancelled order</span>}
                        </span>
                      )} />
                    ))}
                  </Fragment>
                );
              })}
              {d.rows.length > 0 && <Line template={cw.template} className={co.total} cells={sellerCells(d.totals, false)} name={totalLabel(d)} />}
            </div>
          </div>
          <div className={co.foot}>
            <p className={co.note}>{NOTE}</p>
            {cw.custom && <button type="button" className={co.reset} onClick={cw.reset}>Reset column widths</button>}
          </div>
        </>
      )}
    </>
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
