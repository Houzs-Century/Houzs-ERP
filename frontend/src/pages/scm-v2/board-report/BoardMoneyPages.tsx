import { AGING_COLUMN_LABELS } from '../../../vendor/scm/lib/aging-queries';
import { pctBaseOf, type DashboardPeriod } from '../../../vendor/scm/lib/dashboard-queries';
import { balanceSheetLines, monthBefore, monthLabel, monthsBack, pctOfBase, pnlLines } from '../../../vendor/scm/lib/report-monthly';
import type { AgingReportData } from '../../../vendor/scm/lib/aging-queries';
import { BoardChart } from './BoardChart';
import {
  cashLines, cellOf, cellText, changeText, fitLines, inBooks, owedRows, periodCell, statementLines,
  type Cell, type Reading, type StatementColumn, type Unit,
} from './boardReportModel';
import {
  balanceSentence, cashSentence, largestShare, owedSentence, pnlSentence, resultSentence, sentenceOf, trendSentence,
} from './boardReportWords';
import { Figures, Heading, Note, Read, Sheet, Statement, Tiles, Unread, pctCell, senCell, type Row, type SheetInfo } from './boardReportKit';
import type { BoardBalance, BoardPnl, BoardSources } from './boardReportSources';

export type PageProps = { s: BoardSources; month: string; info: SheetInfo };

const PETROL = '#16695f';
const AMBER = '#b76b00';
const PNL_ROOM = 32;
const BALANCE_ROOM = 30;
const CASH_ROOM = 24;
const OWED_ROOM = 13;

type Key = { label: string; unit: Unit; at: (month: string) => Cell };

const outsideOf = (dashboard: Reading<DashboardPeriod[]>, months: Record<string, string>): string[] => (dashboard.state === 'ready'
  ? Object.entries(months).flatMap(([key, m]) => (inBooks(dashboard.data.find((p) => p.key === m)) ? [] : [key]))
  : []);

const failures = (named: Array<[string, Reading<unknown>]>) => named.flatMap(([what, r]) => (r.state === 'failed'
  ? [<Unread key={what} what={what} reason={r.reason} />] : []));

export function CoverPage({ s, month, info }: PageProps) {
  const before = monthBefore(month, 1);
  const lastYear = monthBefore(month, 12);
  const from = (pick: (p: DashboardPeriod) => number | null | undefined) => (m: string): Cell => periodCell(s.dashboard, m, pick);
  const margin = (pick: (p: DashboardPeriod) => number | undefined) => from((p) => (p.actual ? pctOfBase(pick(p) ?? 0, pctBaseOf(p.actual)) : null));
  const keys: Key[] = [
    { label: 'Sales in the books', unit: 'sen', at: from((p) => p.actual?.salesSen) },
    { label: 'Cost of sales', unit: 'sen', at: from((p) => p.actual?.costOfSalesSen) },
    { label: 'Gross profit', unit: 'sen', at: from((p) => p.actual?.grossProfitSen) },
    { label: 'Gross profit, % of sales', unit: 'pct', at: margin((p) => p.actual?.grossProfitSen) },
    { label: 'Expenses', unit: 'sen', at: from((p) => p.actual?.expensesSen) },
    { label: 'Net profit', unit: 'sen', at: from((p) => p.actual?.netProfitSen) },
    { label: 'Net profit, % of sales', unit: 'pct', at: margin((p) => p.actual?.netProfitSen) },
    { label: 'Money in', unit: 'sen', at: from((p) => p.cashFlow?.inSen) },
    { label: 'Money out', unit: 'sen', at: from((p) => p.cashFlow?.outSen) },
    { label: 'Cash and bank at month end', unit: 'sen', at: from((p) => p.cashFlow?.closingSen) },
    { label: 'Stock at month end', unit: 'sen', at: from((p) => p.balanceSheet?.inventorySen) },
    { label: 'Total assets', unit: 'sen', at: from((p) => p.balanceSheet?.assetsSen) },
    { label: 'Total liabilities', unit: 'sen', at: from((p) => p.balanceSheet?.liabilitiesSen) },
  ];
  const figure = (label: string) => keys.find((k) => k.label === label)!;
  const tile = (label: string) => {
    const k = figure(label);
    const now = k.at(month);
    const change = changeText(now, k.at(before), k.unit);
    return { label, cell: now, unit: k.unit, sub: change === '—' ? null : `${change} on ${monthLabel(before)}` };
  };
  const rows = keys.map((k): Row => {
    const [now, then, year] = [k.at(month), k.at(before), k.at(lastYear)];
    const cell = (c: Cell) => ({ text: cellText(c, k.unit), negative: c.kind === 'value' && c.value < 0 });
    return {
      key: k.label, name: k.label, strong: k.unit === 'sen' && ['Gross profit', 'Net profit'].includes(k.label),
      cells: { now: cell(now), before: cell(then), move: { text: changeText(now, then, k.unit) }, year: cell(year), yearMove: { text: changeText(now, year, k.unit) } },
    };
  });
  const work: Array<{ label: string; cell: Cell; unit: Unit }> = [
    { label: 'Orders taken in the month', unit: 'sen', cell: cellOf(s.sales, (r) => r.summary.total_amount_sen) },
    { label: 'Customers owe us', unit: 'sen', cell: cellOf(s.owedToUs, (r) => r.totals.balanceSen) },
    { label: 'We owe', unit: 'sen', cell: cellOf(s.weOwe, (r) => r.totals.balanceSen) },
    { label: 'Deliveries on time', unit: 'pct', cell: cellOf(s.onTime, (r) => r.ratePct) },
  ];
  return (
    <Sheet info={info} page={1} title="Board report" sentence={sentenceOf(s.dashboard, (d) => resultSentence(d, month))}>
      <Tiles tiles={['Sales in the books', 'Gross profit', 'Net profit', 'Cash and bank at month end'].map(tile)} />
      {s.dashboard.state === 'failed' && <Unread what="The month's results" reason={s.dashboard.reason} />}
      <Heading>Key figures (RM)</Heading>
      <Figures first="Figure" rows={rows} foot={null} columns={[
        { key: 'now', label: monthLabel(month) }, { key: 'before', label: monthLabel(before) }, { key: 'move', label: 'Change', narrow: true },
        { key: 'year', label: monthLabel(lastYear), wide: true }, { key: 'yearMove', label: 'Change', wide: true, narrow: true },
      ]} />
      <Heading>Behind the month</Heading>
      <Tiles tiles={work.map((w) => ({ ...w, sub: null }))} />
      {failures([['The orders taken', s.sales], ['What customers owe', s.owedToUs], ['What we owe', s.weOwe], ['Deliveries on time', s.onTime]])}
      <Note>Sales in the books follow the invoices; orders taken follow the sales order date, so the two differ. A month marked “not in the books” is before the ledger holds anything; it is not a zero.</Note>
    </Sheet>
  );
}

const pnlColumn = (key: string, month: string, r: Reading<BoardPnl>): StatementColumn => ({
  key, label: monthLabel(month),
  reading: r.state === 'ready' ? { state: 'ready', data: { lines: pnlLines(r.data), baseSen: r.data.layout.baseSen } } : r,
});
const balanceColumn = (key: string, month: string, r: Reading<BoardBalance>): StatementColumn => ({
  key, label: monthLabel(month),
  reading: r.state === 'ready'
    ? { state: 'ready', data: { lines: balanceSheetLines(r.data).filter((l) => l.id !== 'net:check'), baseSen: r.data.layout.baseSen } } : r,
});
const basesOf = (columns: StatementColumn[]): Record<string, number | null> =>
  Object.fromEntries(columns.flatMap((c) => (c.reading.state === 'ready' ? [[c.key, c.reading.data.baseSen]] : [])));

const Laid = ({ columns, room, first, outside, full }: { columns: StatementColumn[]; room: number; first: string; outside: string[]; full: string }) => {
  const fitted = fitLines(statementLines(columns), room, basesOf(columns));
  return (
    <>
      <Statement columns={columns} lines={fitted.lines} first={first} outside={outside} />
      {fitted.summarised && <Note>Some groups show only their total, to fit the page; every total is complete. Each account is on the {full}.</Note>}
    </>
  );
};

export function ProfitPage({ s, month, info }: PageProps) {
  const [before, lastYear] = [monthBefore(month, 1), monthBefore(month, 12)];
  const columns = [pnlColumn('now', month, s.pnl), pnlColumn('before', before, s.pnlBefore), pnlColumn('year', lastYear, s.pnlLastYear)];
  return (
    <Sheet info={info} page={2} title="Profit and loss (RM)" sentence={sentenceOf(s.pnl, pnlSentence)}>
      <Read reading={s.pnl} what="the P&L">
        {(r) => (
          <>
            <Laid columns={columns} room={PNL_ROOM} first="Line" full="P&L" outside={outsideOf(s.dashboard, { before, year: lastYear })} />
            {r.stock?.closingProvisional && <Note>The month&rsquo;s stock is not closed yet, so cost of sales and profit can still change.</Note>}
            {(r.estimates?.length ?? 0) > 0 && <Note>Includes monthly costs not recorded yet, at last month&rsquo;s amount, as the P&amp;L does.</Note>}
          </>
        )}
      </Read>
      {failures([[`The P&L of ${monthLabel(before)}`, s.pnlBefore], [`The P&L of ${monthLabel(lastYear)}`, s.pnlLastYear]])}
    </Sheet>
  );
}

export function TrendPage({ s, month, info }: PageProps) {
  const months = monthsBack(month, 12).reverse();
  const names = months.map(monthLabel);
  return (
    <Sheet info={info} page={3} title="Sales and profit, 12 months (RM)" sentence={sentenceOf(s.dashboard, (d) => trendSentence(d.filter((p) => months.includes(p.key))))}>
      <Read reading={s.dashboard} what="the 12 months">
        {(periods) => {
          const at = months.map((m) => periods.find((p) => p.key === m));
          const values = (pick: (p: DashboardPeriod) => number | null | undefined) => at.map((p) => (inBooks(p) ? pick(p) ?? null : null));
          return (
            <>
              <BoardChart title="Sales in the books" months={names} series={[{ key: 'sales', label: 'Sales', color: PETROL, values: values((p) => p.actual?.salesSen) }]} />
              <BoardChart title="Net profit" months={names} series={[{ key: 'net', label: 'Net profit', color: PETROL, values: values((p) => p.actual?.netProfitSen) }]} />
              <Figures first="Month" foot={null} columns={[
                { key: 'sales', label: 'Sales' }, { key: 'gross', label: 'Gross profit', wide: true }, { key: 'grossPct', label: '% of sales', wide: true, narrow: true },
                { key: 'expenses', label: 'Expenses', wide: true }, { key: 'net', label: 'Net profit' }, { key: 'netPct', label: '% of sales', narrow: true },
              ]} rows={at.map((p, i): Row => {
                const a = inBooks(p) ? p.actual : null;
                const key = months[i]!;
                if (!a) return { key, name: names[i]!, cells: { sales: { text: 'not in the books' } } };
                const base = pctBaseOf(a);
                return {
                  key, name: names[i]!, strong: key === month,
                  cells: {
                    sales: senCell(a.salesSen), gross: senCell(a.grossProfitSen), grossPct: pctCell(pctOfBase(a.grossProfitSen, base)),
                    expenses: senCell(a.expensesSen), net: senCell(a.netProfitSen), netPct: pctCell(pctOfBase(a.netProfitSen, base)),
                  },
                };
              })} />
              {at.some((p) => inBooks(p) && p.stock.closingProvisional) && (
                <Note>Stock is not closed for {at.filter((p) => inBooks(p) && p.stock.closingProvisional).map((p) => monthLabel(p!.key)).join(', ')}: cost and profit can still change.</Note>
              )}
            </>
          );
        }}
      </Read>
    </Sheet>
  );
}

export function BalancePage({ s, month, info }: PageProps) {
  const before = monthBefore(month, 1);
  const ratio = (label: string, unit: Unit, pick: (p: DashboardPeriod) => number | null) => {
    const [now, then] = [periodCell(s.dashboard, month, pick), periodCell(s.dashboard, before, pick)];
    return { label, unit, cell: now, sub: then.kind === 'value' ? `${cellText(then, unit)} in ${monthLabel(before)}` : null };
  };
  return (
    <Sheet info={info} page={4} title="Balance sheet at month end (RM)" sentence={sentenceOf(s.balance, balanceSentence)}>
      <Read reading={s.balance} what="the Balance sheet">
        {() => <Laid columns={[balanceColumn('now', month, s.balance), balanceColumn('before', before, s.balanceBefore)]} room={BALANCE_ROOM} first="Line" full="Balance sheet" outside={outsideOf(s.dashboard, { before })} />}
      </Read>
      {failures([[`The Balance sheet of ${monthLabel(before)}`, s.balanceBefore], ['The ratios', s.dashboard]])}
      <Heading>Ratios</Heading>
      <Tiles tiles={[
        ratio('Current ratio', 'ratio', (p) => p.ratios.currentRatio),
        ratio('Quick ratio (without stock)', 'ratio', (p) => p.ratios.quickRatio),
        ratio('Debt to assets', 'pct', (p) => p.balanceSheet?.debtToAssetPct ?? null),
        ratio('Return on equity', 'pct', (p) => p.ratios.roePct),
      ]} />
    </Sheet>
  );
}

export function CashPage({ s, month, info }: PageProps) {
  const before = monthBefore(month, 1);
  const months = monthsBack(month, 12).reverse();
  const at = (label: string, pick: (p: DashboardPeriod) => number | undefined) => ({ label, unit: 'sen' as const, cell: periodCell(s.dashboard, month, pick), sub: null });
  const column = (key: string, m: string, periods: DashboardPeriod[]): StatementColumn => {
    const p = periods.find((x) => x.key === m);
    return { key, label: monthLabel(m), reading: { state: 'ready', data: { lines: inBooks(p) && p.cashFlow ? cashLines(p.cashFlow.tree) : [], baseSen: null } } };
  };
  return (
    <Sheet info={info} page={5} title="Cash flow (RM)" sentence={sentenceOf(s.dashboard, (d) => cashSentence(d, month))}>
      <Read reading={s.dashboard} what="the Cash Flow">
        {(periods) => {
          const values = (pick: (p: DashboardPeriod) => number | undefined) => months.map((m) => {
            const p = periods.find((x) => x.key === m);
            return inBooks(p) ? pick(p) ?? null : null;
          });
          return (
            <>
              <Tiles tiles={[at('Balance brought forward', (p) => p.cashFlow?.openingSen), at('Money in', (p) => p.cashFlow?.inSen), at('Money out', (p) => p.cashFlow?.outSen), at('Balance carried forward', (p) => p.cashFlow?.closingSen)]} />
              <BoardChart title="Money in and out, 12 months" months={months.map(monthLabel)} series={[
                { key: 'in', label: 'In', color: PETROL, values: values((p) => p.cashFlow?.inSen) },
                { key: 'out', label: 'Out', color: AMBER, values: values((p) => p.cashFlow?.outSen) },
              ]} />
              <Laid columns={[column('now', month, periods), column('before', before, periods)]} room={CASH_ROOM} first="Where it came from and went" full="Cash Flow" outside={outsideOf(s.dashboard, { before })} />
            </>
          );
        }}
      </Read>
      <Heading>Collected from customers in the month</Heading>
      <Read reading={s.collection} what="the Collection report">
        {(c) => (
          <Tiles tiles={[
            { label: 'Deposits', unit: 'sen', cell: { kind: 'value', value: c.deposit.total.amountSen }, sub: `${c.deposit.total.payments} payments` },
            { label: 'Balances', unit: 'sen', cell: { kind: 'value', value: c.balance.total.amountSen }, sub: `${c.balance.total.payments} payments` },
          ]} />
        )}
      </Read>
    </Sheet>
  );
}

const Owed = ({ r, who }: { r: AgingReportData; who: string }) => {
  const labels = AGING_COLUMN_LABELS[r.buckets];
  const rows = owedRows(r, OWED_ROOM);
  const cells = (x: { balanceSen: number; cells: number[]; unappliedSen: number }): Row['cells'] => ({
    ...Object.fromEntries(labels.map((_, i) => [`b${i}`, senCell(x.cells[i] ?? 0)])), unapplied: senCell(x.unappliedSen), total: senCell(x.balanceSen),
  });
  const largest = largestShare(rows, r.totals.balanceSen);
  return (
    <>
      <Figures first={who} columns={[...labels.map((label, i) => ({ key: `b${i}`, label, wide: true })), { key: 'unapplied', label: 'Not tied to a bill', wide: true }, { key: 'total', label: 'Total' }]}
        rows={rows.map((x) => ({ key: x.key, name: x.name, cells: cells(x) }))} foot={{ key: 'total', name: 'Total', cells: cells(r.totals) }} />
      {largest !== null && <Note>{largest}</Note>}
    </>
  );
};

export function OwedPage({ s, month, info }: PageProps) {
  const sentence = s.owedToUs.state === 'ready' && s.weOwe.state === 'ready' ? owedSentence(s.owedToUs.data, s.weOwe.data) : null;
  return (
    <Sheet info={info} page={7} title={`Who owes us, what we owe, end of ${monthLabel(month)} (RM)`} sentence={sentence}>
      <Heading>Customers owe us, by the month they were billed</Heading>
      <Read reading={s.owedToUs} what="the AR aging">{(r) => <Owed r={r} who="Customer" />}</Read>
      <Heading>We owe, by the month we were billed</Heading>
      <Read reading={s.weOwe} what="the AP aging">{(r) => <Owed r={r} who="Supplier" />}</Read>
    </Sheet>
  );
}
