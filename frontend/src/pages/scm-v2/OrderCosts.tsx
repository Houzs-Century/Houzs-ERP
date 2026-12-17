import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DataTable, type Column } from '../../components/DataTable';
import { DateRangeButton } from '../../components/DateRangeButton';
import { REPORT_RANGE_PRESETS, type RangePresetKey } from '../../lib/dateRangePresets';
import { useOrderCosts, useSaveOrderCost, type OrderCostRow } from '../../vendor/scm/lib/order-costs-queries';
import { writeFailedAs } from '../../vendor/scm/lib/mutation-error';
import { fmtPct } from '../../vendor/scm/lib/report-layout';
import { fmtDate, fmtQty, fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { useBooksToast } from './books/BooksToast';
import { FinanceDocPreviewLink } from './finance/FinanceDocLink';
import { OrderCostBox } from './OrderCostBox';
import {
  ORDER_COSTS_NOTES, orderCostsSheet, orderCostsSubtitle, pctBpText, pctOfSelling, poPriceCell, poPriceText, shownPeriod, sourceText, totalsOf,
} from './order-costs-view';
import { ReportExports, ReportHeaderActions, ReportMessage, ReportTool, ReportToolbar, useReportSubtitle } from './reports/reportParts';
import { useReportRange } from './reports/useReportRange';
import { SalesOrderQuickViewByNumber } from './SalesOrderQuickView';
import s from './OrderCosts.module.css';

const PRESETS: readonly RangePresetKey[] = ['all', ...REPORT_RANGE_PRESETS];
const ALL_DATES = { from: '', to: '' };

export const OrderCostsTab = () => {
  const r = useReportRange();
  const allDates = r.source !== 'url' || (r.from === '' && r.to === '');
  const picked = allDates ? ALL_DATES : { from: r.from, to: r.to };
  const readable = allDates || r.usable;
  const q = useOrderCosts(readable ? picked : null);
  const save = useSaveOrderCost();
  const toast = useBooksToast();
  const [typing, setTyping] = useState<{ itemId: string; costSen: number } | null>(null);
  const [params, setParams] = useSearchParams();

  const d = readable ? q.data : undefined;
  const beside = d?.rows.find((row) => row.docNo === params.get('order'))?.docNo ?? null;
  const showBeside = (docNo: string | null) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (docNo === null) next.delete('order');
    else next.set('order', docNo);
    return next;
  }, { replace: true });
  const period = shownPeriod(picked, d?.rows ?? []);
  useReportSubtitle(d ? orderCostsSubtitle(d, period) : null);

  const saveCost = (row: OrderCostRow, costSen: number | null): Promise<void> =>
    save.mutateAsync({ itemId: row.itemId, docNo: row.docNo, costSen }).then(
      () => toast.say(costSen === null ? `${row.docNo}: back to ${pctBpText(row.pctBp)}` : `${row.docNo}: cost ${fmtSenPlain(costSen)} saved`),
      writeFailedAs(`The cost of ${row.docNo} was not saved`),
    );
  const shownPct = (row: OrderCostRow): number | null =>
    pctOfSelling(typing?.itemId === row.itemId ? typing.costSen : row.costSen, row.sellingSen);

  const columns: Column<OrderCostRow>[] = [
    {
      key: 'doc_no', label: 'Order', width: '210px', getValue: (row) => row.docNo,
      searchValue: (row) => `${row.docNo} ${row.remark ?? ''}`, exportValue: (row) => row.docNo,
      render: (row) => (
        <span className={s.stack}>
          <FinanceDocPreviewLink to={`/scm/sales-orders/${encodeURIComponent(row.docNo)}`} onPreview={() => showBeside(row.docNo)}>{row.docNo}</FinanceDocPreviewLink>
          {(row.remark || row.qty > 1) && (
            <span className={s.small} title={row.remark ?? undefined}>{[row.qty > 1 ? `${fmtQty(row.qty)} pcs` : null, row.remark].filter(Boolean).join(' · ')}</span>
          )}
        </span>
      ),
    },
    { key: 'so_date', label: 'Date', width: '104px', getValue: (row) => row.soDate, exportValue: (row) => row.soDate, render: (row) => fmtDate(row.soDate) },
    {
      key: 'selling_amount', label: 'Selling', align: 'right', width: '116px', getValue: (row) => row.sellingSen / 100, exportFormat: 'money',
      render: (row) => <span className={s.num}>{fmtSenPlain(row.sellingSen)}</span>,
      total: (rows) => <span className={s.strong}>{fmtSenPlain(totalsOf(rows).sellingSen)}</span>,
    },
    {
      key: 'po_price', label: 'PO price', align: 'right', width: '156px', description: "The supplier's price on the purchase order raised for this line",
      getValue: (row) => (row.po ? row.po.priceSen / 100 : null), exportFormat: 'money',
      exportValue: (row) => { const v = poPriceCell(row.po); return typeof v === 'number' ? v / 100 : v; },
      render: (row) => row.po && (
        <span className={`${s.stack} ${s.right}`} title={row.po.numbers.join(', ')}>
          <span className={`${s.num} ${row.po.priceSen === 0 ? s.muted : ''}`}>{poPriceText(row.po)}</span>
          <span className={s.small}>{row.po.numbers.length > 1 ? `${row.po.numbers.length} POs` : row.po.numbers[0]}</span>
        </span>
      ),
    },
    {
      key: 'cost', label: 'Cost', align: 'right', width: '146px', getValue: (row) => row.costSen / 100, exportFormat: 'money',
      render: (row) => (
        <OrderCostBox
          row={row}
          onTyping={(costSen) => setTyping((now) => (costSen !== null ? { itemId: row.itemId, costSen } : now?.itemId === row.itemId ? null : now))}
          onSave={(costSen) => saveCost(row, costSen)}
        />
      ),
      total: (rows) => <span className={s.strong}>{fmtSenPlain(totalsOf(rows).costSen)}</span>,
    },
    {
      key: 'cost_pct_of_selling', label: '% of selling', align: 'right', width: '120px', getValue: (row) => pctOfSelling(row.costSen, row.sellingSen),
      exportValue: (row) => fmtPct(pctOfSelling(row.costSen, row.sellingSen)),
      render: (row) => <span className={s.num}>{fmtPct(shownPct(row))}</span>,
      total: (rows) => <span className={s.strong}>{fmtPct(totalsOf(rows).pct)}</span>,
    },
    {
      key: 'cost_from', label: 'From', width: '206px', description: "Typed by Finance, or the product's cost % in Product Maintenance",
      getValue: sourceText,
      render: (row) => (row.source === 'typed' ? (
        <span className={s.from}>
          <span className={s.typedText}>Typed</span>
          <button type="button" className={s.back} onClick={() => { void saveCost(row, null); }}>Back to {pctBpText(row.pctBp)}</button>
        </span>
      ) : <span className={s.muted}>{sourceText(row)}</span>),
    },
  ];

  return (
    <div className={beside === null ? s.page : `${s.page} ${s.pageBeside}`}>
      <ReportHeaderActions>
        <ReportExports sheet={() => (d ? orderCostsSheet(d, period) : null)} fileBase="order-costs" />
      </ReportHeaderActions>
      <ReportToolbar>
        <ReportTool label="SO dates">
          <DateRangeButton from={picked.from} to={picked.to} onChange={r.setRange} presets={PRESETS} today={r.today} label="SO dates" />
        </ReportTool>
      </ReportToolbar>
      {!readable && <ReportMessage>Pick dates.</ReportMessage>}
      {readable && q.isLoading && <div className={`skeleton ${s.skeleton}`} aria-label="Reading the orders" />}
      {readable && q.isError && <ReportMessage tone="error">The orders did not load. {q.error.message}</ReportMessage>}
      {d && d.products.length === 0 && d.rows.length === 0 && (
        <ReportMessage>No product costs a % of its selling price. Give one a Cost % in Product Maintenance and its orders show here.</ReportMessage>
      )}
      {d && d.products.length > 0 && d.rows.length === 0 && <ReportMessage>{`No order of ${d.products.map((p) => p.name).join(', ')} in these dates.`}</ReportMessage>}
      {d && d.rows.length > 0 && (
        <>
          <section aria-label="Order costs">
            <DataTable<OrderCostRow>
              tableId="order-costs"
              exportName="order-costs"
              exportXlsx
              fixedColumnWidths
              freezeHeight="off"
              columns={columns}
              rows={d.rows}
              getRowKey={(row) => row.itemId}
              emptyLabel="No order matches."
            />
          </section>
          <ul className={s.notes} aria-label="Report notes">{ORDER_COSTS_NOTES.map((n) => <li key={n}>{n}</li>)}</ul>
        </>
      )}
      {toast.node}
      <SalesOrderQuickViewByNumber docNo={beside} onClose={() => showBeside(null)} />
    </div>
  );
};
