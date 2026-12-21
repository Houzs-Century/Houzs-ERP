import { useState, type CSSProperties } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DataTable, type Column } from '../../components/DataTable';
import { DateRangeButton } from '../../components/DateRangeButton';
import { useOpenDocInTab } from '../../lib/openDocInTab';
import { REPORT_RANGE_PRESETS, type RangePresetKey } from '../../lib/dateRangePresets';
import {
  useMarkNoCost, useOrderCostOrder, useOrderCosts, useSaveOrderCost, type OrderCostPart, type OrderCostRow,
} from '../../vendor/scm/lib/order-costs-queries';
import { writeFailedAs } from '../../vendor/scm/lib/mutation-error';
import { fmtPct } from '../../vendor/scm/lib/report-layout';
import { fmtDate, fmtQty, fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { useBooksToast } from './books/BooksToast';
import { FinanceDocPreviewLink } from './finance/FinanceDocLink';
import { OrderCostBox } from './OrderCostBox';
import {
  ORDER_COST_PARTS, ORDER_COSTS_NOTES, PART_LABELS, markText, orderCostsSheet, orderCostsSubtitle, partCounts, partOf, pctBpText,
  pctOfSelling, poPriceCell, poPriceText, rowsOfPart, shownPeriod, sourceText, totalsOf,
} from './order-costs-view';
import { ReportExports, ReportHeaderActions, ReportMessage, ReportSwitch, ReportTool, ReportToolbar, Segmented, useReportSubtitle } from './reports/reportParts';
import { useReportRange } from './reports/useReportRange';
import { SalesReportDrawer, useSalesDrawerWidth } from './SalesReportDrawer';
import s from './OrderCosts.module.css';

const PRESETS: readonly RangePresetKey[] = ['all', ...REPORT_RANGE_PRESETS];
const ALL_DATES = { from: '', to: '' };

const EMPTY: Record<OrderCostPart, string> = {
  pct: '',
  sold: 'No line sold with no cost in these dates.',
  free: 'No line given free with no cost in these dates.',
};

export const OrderCostsTab = () => {
  const r = useReportRange();
  const allDates = r.source !== 'url' || (r.from === '' && r.to === '');
  const picked = allDates ? ALL_DATES : { from: r.from, to: r.to };
  const readable = allDates || r.usable;
  const q = useOrderCosts(readable ? picked : null);
  const save = useSaveOrderCost();
  const mark = useMarkNoCost();
  const toast = useBooksToast();
  const openInTab = useOpenDocInTab();
  const [typing, setTyping] = useState<{ itemId: string; costSen: number } | null>(null);
  const [params, setParams] = useSearchParams();
  const drawerWidth = useSalesDrawerWidth();

  const part = partOf(params.get('part'));
  const showMarked = part !== 'pct' && params.get('marked') === '1';
  const setParam = (key: string, value: string | null) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (value === null) next.delete(key);
    else next.set(key, value);
    return next;
  }, { replace: true });

  const d = readable ? q.data : undefined;
  const beside = d?.rows.find((row) => row.docNo === params.get('order'))?.docNo ?? null;
  const detail = useOrderCostOrder(beside);
  const showBeside = (docNo: string | null) => setParam('order', docNo);
  const rows = d ? rowsOfPart(d.rows, part, showMarked) : [];
  const counts = d ? partCounts(d.rows) : null;
  const period = shownPeriod(picked, d?.rows ?? []);
  useReportSubtitle(d ? orderCostsSubtitle(d, period, part, showMarked) : null);

  const saveCost = (row: OrderCostRow, costSen: number | null): Promise<void> =>
    save.mutateAsync({ itemId: row.itemId, docNo: row.docNo, costSen }).then(
      () => toast.say(costSen !== null ? `${row.docNo}: cost ${fmtSenPlain(costSen)} saved`
        : row.pctBp != null ? `${row.docNo}: back to ${pctBpText(row.pctBp)}` : `${row.docNo}: typed cost cleared`),
      writeFailedAs(`The cost of ${row.docNo} was not saved`),
    );
  const markLine = (row: OrderCostRow, marked: boolean): Promise<void> =>
    mark.mutateAsync({ itemId: row.itemId, docNo: row.docNo, marked }).then(
      () => toast.say(marked ? `${row.docNo}: ${row.itemCode} marked No cost needed` : `${row.docNo}: ${row.itemCode} back in ${PART_LABELS[row.part]}`),
      writeFailedAs(marked ? `${row.docNo} was not marked` : `The mark on ${row.docNo} was not taken back`),
    );
  const shownPct = (row: OrderCostRow): number | null =>
    pctOfSelling(typing?.itemId === row.itemId ? typing.costSen : row.costSen, row.sellingSen);

  const itemColumn: Column<OrderCostRow> = {
    key: 'item', label: 'Item', width: '220px', getValue: (row) => row.itemCode, searchValue: (row) => `${row.itemCode} ${row.name}`,
    render: (row) => (
      <span className={s.stack}>
        <span className={s.code}>{row.itemCode || row.name}</span>
        {row.name !== row.itemCode && <span className={s.small} title={row.name}>{row.name}</span>}
      </span>
    ),
  };
  const fromCell = (row: OrderCostRow) => {
    if (row.marked) {
      return (
        <span className={s.from}>
          <span className={s.muted}>{markText(row)}</span>
          {d?.canMark && <button type="button" className={s.back} onClick={() => { void markLine(row, false); }}>Undo</button>}
        </span>
      );
    }
    if (row.source === 'typed') {
      return (
        <span className={s.from}>
          <span className={s.typedText}>Typed</span>
          <button type="button" className={s.back} onClick={() => { void saveCost(row, null); }}>
            {row.pctBp != null ? `Back to ${pctBpText(row.pctBp)}` : 'Clear'}
          </button>
        </span>
      );
    }
    if (row.part === 'pct' || !d?.canMark) return <span className={s.muted}>{sourceText(row)}</span>;
    return <button type="button" className={s.back} onClick={() => { void markLine(row, true); }}>No cost needed</button>;
  };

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
    ...(part === 'pct' ? [] : [itemColumn]),
    {
      key: 'selling_amount', label: 'Selling', align: 'right', width: '116px', getValue: (row) => row.sellingSen / 100, exportFormat: 'money',
      render: (row) => <span className={s.num}>{fmtSenPlain(row.sellingSen)}</span>,
      total: (all) => <span className={s.strong}>{fmtSenPlain(totalsOf(all).sellingSen)}</span>,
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
      total: (all) => <span className={s.strong}>{fmtSenPlain(totalsOf(all).costSen)}</span>,
    },
    {
      key: 'cost_pct_of_selling', label: '% of selling', align: 'right', width: '120px', getValue: (row) => pctOfSelling(row.costSen, row.sellingSen),
      exportValue: (row) => fmtPct(pctOfSelling(row.costSen, row.sellingSen)),
      render: (row) => <span className={s.num}>{fmtPct(shownPct(row))}</span>,
      total: (all) => <span className={s.strong}>{fmtPct(totalsOf(all).pct)}</span>,
    },
    {
      key: 'cost_from', label: 'From', width: showMarked ? '300px' : '206px',
      description: part === 'pct' ? "Typed here, or the product's cost % in Product Maintenance" : 'Typed here, or marked No cost needed by Finance',
      getValue: sourceText, render: fromCell,
    },
  ];

  const empty = part === 'pct'
    ? d && (d.products.length === 0
      ? 'No product costs a % of its selling price. Give one a Cost % in Product Maintenance and its orders show here.'
      : `No order of ${d.products.map((p) => p.name).join(', ')} in these dates.`)
    : showMarked ? 'No line marked No cost needed in these dates.' : EMPTY[part];

  const pageStyle = { '--oc-beside': `${drawerWidth.width}px` } as CSSProperties;
  return (
    <div className={beside === null ? s.page : `${s.page} ${s.pageBeside}`} style={pageStyle}>
      <ReportHeaderActions>
        <ReportExports sheet={() => (d ? orderCostsSheet(d, period, part, showMarked) : null)} fileBase={part === 'pct' ? 'order-costs' : `order-costs-${part}`} />
      </ReportHeaderActions>
      <ReportToolbar>
        <ReportTool label="SO dates">
          <DateRangeButton from={picked.from} to={picked.to} onChange={r.setRange} presets={PRESETS} today={r.today} label="SO dates" />
        </ReportTool>
        <ReportTool label="Lines">
          <Segmented
            label="Lines"
            value={part}
            onChange={(v) => setParams((prev) => {
              const next = new URLSearchParams(prev);
              if (v === 'pct') next.delete('part');
              else next.set('part', v);
              next.delete('marked');
              return next;
            }, { replace: true })}
            options={ORDER_COST_PARTS.map((p) => ({ value: p, label: counts ? `${PART_LABELS[p]} (${counts[p]})` : PART_LABELS[p] }))}
          />
        </ReportTool>
        {part !== 'pct' && (
          <ReportTool label="Marked">
            <ReportSwitch on={showMarked} onChange={(on) => setParam('marked', on ? '1' : null)}>Show marked</ReportSwitch>
          </ReportTool>
        )}
      </ReportToolbar>
      {!readable && <ReportMessage>Pick dates.</ReportMessage>}
      {readable && q.isLoading && <div className={`skeleton ${s.skeleton}`} aria-label="Reading the orders" />}
      {readable && q.isError && <ReportMessage tone="error">The orders did not load. {q.error.message}</ReportMessage>}
      {d && rows.length === 0 && <ReportMessage>{empty}</ReportMessage>}
      {d && rows.length > 0 && (
        <>
          <section aria-label="Order costs">
            <DataTable<OrderCostRow>
              key={part}
              tableId={part === 'pct' ? 'order-costs' : 'order-costs-no-cost'}
              exportName={part === 'pct' ? 'order-costs' : `order-costs-${part}`}
              exportXlsx
              fixedColumnWidths
              freezeHeight="off"
              columns={columns}
              rows={rows}
              getRowKey={(row) => row.itemId}
              emptyLabel="No order matches."
            />
          </section>
          <ul className={s.notes} aria-label="Report notes">{ORDER_COSTS_NOTES[part].map((n) => <li key={n}>{n}</li>)}</ul>
        </>
      )}
      {toast.node}
      <SalesReportDrawer
        docNo={beside}
        detail={detail}
        backdrop={false}
        drawerWidth={drawerWidth}
        onClose={() => showBeside(null)}
        onOpenOrder={(so) => { if (so) openInTab(`/scm/sales-orders/${encodeURIComponent(so)}`); }}
      />
    </div>
  );
};
