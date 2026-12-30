import { monthBefore, monthLabel, monthsBack, pctOfBase } from '../../../vendor/scm/lib/report-monthly';
import { foldTail, salesTable, type SalesDimension, type SalesTable } from './boardReportModel';
import { operationsSentence, salesSentence, sentenceOf } from './boardReportWords';
import { Figures, Heading, Note, Read, Sheet, Tiles, Unread, pctCell, senCell, type Row } from './boardReportKit';
import type { PageProps } from './BoardMoneyPages';

const count = (n: number): { text: string } => ({ text: n.toLocaleString('en-MY') });
const TABLES: Array<{ by: SalesDimension; heading: string; first: string; room: number }> = [
  { by: 'venue', heading: 'By showroom', first: 'Showroom', room: 10 },
  { by: 'branding', heading: 'By brand', first: 'Brand', room: 6 },
  { by: 'salesperson', heading: 'By salesperson', first: 'Salesperson', room: 10 },
];

const SalesFigures = ({ table, first, month }: { table: SalesTable; first: string; month: string }) => {
  const cells = (r: SalesTable['total']): Row['cells'] => ({
    orders: count(r.orders), sen: senCell(r.sen), share: pctCell(pctOfBase(r.sen, table.total.sen)), before: r.beforeSen === null ? { text: 'not read' } : senCell(r.beforeSen),
  });
  return (
    <Figures first={first} rows={table.rows.map((r) => ({ key: r.key, name: r.name, cells: cells(r) }))} foot={{ key: 'total', name: 'Total', cells: cells(table.total) }}
      columns={[{ key: 'orders', label: 'Orders', narrow: true }, { key: 'sen', label: monthLabel(month) }, { key: 'share', label: 'Share', narrow: true }, { key: 'before', label: monthLabel(monthBefore(month, 1)), wide: true }]} />
  );
};

export function SalesPage({ s, month, info }: PageProps) {
  const before = s.salesBefore.state === 'ready' ? s.salesBefore.data : null;
  const then = monthLabel(monthBefore(month, 1));
  return (
    <Sheet info={info} page={6} title="Orders taken (RM)" sentence={sentenceOf(s.sales, (r) => salesSentence(salesTable(r, before, 'venue', TABLES[0]!.room), then))}>
      <Read reading={s.sales} what="the Sales report">
        {(r) => (
          <>
            {TABLES.map((t) => (
              <div key={t.by}>
                <Heading>{t.heading}</Heading>
                <SalesFigures table={salesTable(r, before, t.by, t.room)} first={t.first} month={month} />
              </div>
            ))}
          </>
        )}
      </Read>
      {s.salesBefore.state === 'failed' && <Unread what={`The Sales report of ${then}`} reason={s.salesBefore.reason} />}
      <Note>Sales orders by their order date. This is what customers ordered, not the sales in the books.</Note>
    </Sheet>
  );
}

const SUPPLIERS = 7;
const REGIONS = 7;
const CASE_MONTHS = 6;

export function OperationsPage({ s, month, info }: PageProps) {
  const cases = monthsBack(month, CASE_MONTHS).reverse();
  const value = (v: number | null) => (v === null ? { kind: 'none' as const } : { kind: 'value' as const, value: v });
  return (
    <Sheet info={info} page={8} title="Purchasing, delivery and service" sentence={operationsSentence(s.purchasing, s.delivery, s.onTime, s.service)}>
      <Heading>Purchasing (RM)</Heading>
      <Read reading={s.purchasing} what="the Procurement overview">
        {(r) => {
          const rows = foldTail(
            r.bySupplier.map((g) => ({ key: g.key, raised: g.raised.sen, received: g.receivedSen, late: g.open.lateSen })).sort((a, b) => b.raised - a.raised),
            SUPPLIERS,
            (rest) => ({
              key: `Other (${rest.length})`, raised: rest.reduce((t, x) => t + x.raised, 0),
              received: rest.reduce((t, x) => t + x.received, 0), late: rest.reduce((t, x) => t + x.late, 0),
            }),
          );
          const cells = (x: { raised: number; received: number; late: number }): Row['cells'] => ({ raised: senCell(x.raised), received: senCell(x.received), late: senCell(x.late) });
          return (
            <>
              <Tiles tiles={[
                { label: 'Purchase orders raised', unit: 'sen', cell: value(r.total.raised.sen), sub: `${r.total.raised.pos} orders` },
                { label: 'Goods received', unit: 'sen', cell: value(r.total.receivedSen), sub: null },
                { label: 'Supplier bills', unit: 'sen', cell: value(r.billed.totalSen), sub: `${r.billed.count} bills` },
                { label: 'Received on time', unit: 'pct', cell: value(r.total.supplierLead.onTimePct), sub: `${r.total.supplierLead.receipts} receipts` },
              ]} />
              <Figures first="Supplier" columns={[{ key: 'raised', label: 'Ordered' }, { key: 'received', label: 'Received' }, { key: 'late', label: 'Late at month end', wide: true }]}
                rows={rows.map((x) => ({ key: x.key, name: x.key, cells: cells(x) }))}
                foot={{ key: 'total', name: 'Total', cells: cells({ raised: r.total.raised.sen, received: r.total.receivedSen, late: r.total.open.lateSen }) }} />
            </>
          );
        }}
      </Read>
      <Heading>Delivery</Heading>
      <Read reading={s.delivery} what="the Logistic overview">
        {({ period, moneyScope }) => {
          const money = moneyScope !== 'own';
          const rows = foldTail([...period.byRegion].sort((a, b) => b.orders - a.orders), REGIONS, (rest) => ({
            region: `Other (${rest.length})`, orders: rest.reduce((t, x) => t + x.orders, 0), amountSen: rest.reduce((t, x) => t + x.amountSen, 0), avgOrderSen: null,
          }));
          const onTime = s.onTime.state === 'ready' ? s.onTime.data : null;
          return (
            <>
              <Tiles tiles={[
                { label: 'Delivery orders', unit: 'count', cell: value(period.doCount), sub: `${period.podClosed} closed` },
                { label: 'Their amount', unit: 'sen', cell: value(money ? period.doAmountSen : null), sub: money ? null : 'your account sees its own amounts only' },
                { label: 'Delivered on time', unit: 'pct', cell: s.onTime.state === 'waiting' ? { kind: 'waiting' } : onTime ? value(onTime.ratePct) : { kind: 'unread' }, sub: onTime ? `${onTime.onTime + onTime.early} of ${onTime.delivered}` : null },
                { label: 'Late, not delivered', unit: 'count', cell: s.onTime.state === 'waiting' ? { kind: 'waiting' } : onTime ? value(onTime.lateOpen) : { kind: 'unread' }, sub: null },
              ]} />
              <Figures first="Region" foot={null} columns={[{ key: 'orders', label: 'Delivery orders' }, ...(money ? [{ key: 'sen', label: 'Amount (RM)' }] : [])]}
                rows={rows.map((x) => ({ key: x.region, name: x.region, cells: { orders: count(x.orders), sen: senCell(x.amountSen) } }))} />
            </>
          );
        }}
      </Read>
      {s.onTime.state === 'failed' && <Unread what="The on-time report" reason={s.onTime.reason} />}
      <Heading>Service cases</Heading>
      <Read reading={s.service} what="the service case report">
        {(r) => (
          <Figures first="Month" foot={null} columns={[{ key: 'opened', label: 'Opened' }, { key: 'closed', label: 'Closed' }, { key: 'backlog', label: 'Open at end' }, { key: 'days', label: 'Days to close', wide: true }]}
            rows={r.trend.filter((t) => cases.includes(t.month)).map((t) => ({
              key: t.month, name: monthLabel(t.month), strong: t.month === month,
              cells: { opened: count(t.opened), closed: count(t.closed), backlog: count(t.backlog), days: { text: t.avgDaysToClose === null ? '—' : t.avgDaysToClose.toFixed(1) } },
            }))} />
        )}
      </Read>
    </Sheet>
  );
}
