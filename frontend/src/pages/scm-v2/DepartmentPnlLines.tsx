// ----------------------------------------------------------------------------
// DepartmentPnlLines — what a figure of the Department P&L opens under its line
// (owner 2026-11-20: 「我希望这里点开也能看」), in the P&L's own lines dress: a head
// with the row, the column and its period, "Open in General ledger ›" (Back
// returns here) and ×, then the lines, totalled — the total IS the figure. A line's
// document — the bill, the voucher, the note — opens its own page (owner 2026-12-29:
// 「点开看detail 要可以看到pi或pv reference， 然后可以点那个pi和pv打开看是什么」); on orders, sales
// and cost of sales list their sales orders the same way (owner 2026-12-30). In a
// company whose books start on a day each of them can be marked there as an old order,
// sold before that day and keyed in again after, so Performance leaves it out; the ones
// left out stand over the lines, and count again on a press (owner 2026-12-30: 「要，开始做」).
// The Operation sheet's lines come with the report (its rows are them added up);
// a department's own P&L and G&A read theirs when a figure is opened
// (GET /acc-events/departments/lines), split by the rules that made the figure.
// ----------------------------------------------------------------------------

import { useMemo } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { BookOpen, ChevronRight, X } from 'lucide-react';
import { DataTable, type Column } from '../../components/DataTable';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import { noteReturn, useReturnState } from '../../lib/returnState';
import { useConfirm } from '../../vendor/scm/components/ConfirmDialog';
import { ledgerHref } from '../../vendor/scm/lib/report-layout';
import { useDepartmentLines, useSaveOldOrder, type DeptEntry, type DeptLinesAsk, type OldOrders, type ReleaseEstimate } from '../../vendor/scm/lib/department-queries';
import type { JournalDocument } from '../../vendor/scm/lib/journal-refs';
import { JournalDocLink } from './finance/JournalDocLink';
import { fmtMoney } from './reports/FinanceGrid';
import { estimateLineText, releaseLineText } from './reports/pnlEstimates';
import { monthName } from './reports/statementColumns';
import st from './reports/Statement.module.css';
import s from './DepartmentPnlLines.module.css';

/** One line as the panel prints it: under its document (`doc`, its number or its words), beside the journal it is in (`ref`). */
export type DrillRow = {
  id: string;
  day: string | null;
  month: string;
  row: string | null;
  region: string | null;
  doc: string | null;
  document: JournalDocument | null;
  ref: string | null;
  account: string | null;
  text: string | null;
  how: string | null;
  sen: number;
};

/** The General ledger the head links to: the accounts the lines are on, over the dates they cover. */
export type DrillLedger = { codes: string[]; from: string; to: string } | null;

const shown = (rows: readonly DrillRow[], k: keyof DrillRow) => rows.some((r) => r[k] != null && r[k] !== '');

function columnsOf(rows: readonly DrillRow[]): Column<DrillRow>[] {
  const cols: Column<DrillRow>[] = [
    { key: 'date', label: 'Date', width: '120px', getValue: (r) => r.day ?? r.month, render: (r) => (r.day ? fmtDate(r.day) : monthName(`${r.month}-01`)) },
  ];
  if (shown(rows, 'row')) cols.push({ key: 'row', label: 'Row', width: '150px', getValue: (r) => r.row ?? '', render: (r) => r.row ?? '—' });
  if (shown(rows, 'region')) cols.push({ key: 'region', label: 'Region', width: '92px', getValue: (r) => r.region ?? '', render: (r) => r.region ?? '—' });
  if (shown(rows, 'doc') || shown(rows, 'document')) cols.push({
    key: 'document', label: 'Document', width: '150px', getValue: (r) => r.document?.number ?? r.doc ?? '', render: (r) => (r.document ? <JournalDocLink doc={r.document} /> : r.doc ?? '—'),
  });
  if (shown(rows, 'ref')) cols.push({ key: 'ref', label: 'Journal', width: '116px', getValue: (r) => r.ref ?? '', render: (r) => r.ref ?? '—' });
  if (shown(rows, 'account')) cols.push({ key: 'account', label: 'Account', width: '180px', getValue: (r) => r.account ?? '', render: (r) => r.account ?? '—' });
  if (rows.length === 0 || shown(rows, 'text') || shown(rows, 'how')) cols.push({
    key: 'text', label: 'Description', width: '220px', getValue: (r) => [r.text, r.how].filter(Boolean).join(' — '),
    render: (r) => (r.how && r.text ? (
      <span title={`${r.text} — ${r.how}`}><span className={s.text}>{r.text}</span><span className={s.how}>{r.how}</span></span>
    ) : r.how ? <span className={s.says}>{r.how}</span> : r.text ?? '—'),
  });
  cols.push({
    key: 'amount', label: 'Amount', align: 'right', width: '116px', getValue: (r) => r.sen / 100, render: (r) => fmtMoney(r.sen),
    total: (list) => fmtMoney(list.reduce((t, r) => t + r.sen, 0)),
  });
  return cols;
}

function Head({ title, sub, count, ledger, onClose }: { title: string; sub: string; count: number | null; ledger: DrillLedger; onClose: () => void }) {
  const location = useLocation();
  const back = { to: `${location.pathname}${location.search}`, label: location.pathname.endsWith('/forecast') ? 'Forecast P&L' : 'Department P&L' };
  const lines = count == null ? '' : ` · ${count === 1 ? '1 line' : `${count.toLocaleString('en-US')} lines`}`;
  return (
    <div className={st.linesHead}>
      <BookOpen size={14} strokeWidth={1.75} aria-hidden className={st.linesIcon} />
      <span className={st.linesTitle}>
        <span className={st.linesName}>{title}</span>
        <span className={st.linesSub}> · {sub}{lines}</span>
      </span>
      {ledger && ledger.codes.length > 0 && (
        <Link to={`${ledgerHref(ledger.codes, ledger.from, ledger.to)}&in=reports`} state={{ back }} className={st.linesGl} onClick={noteReturn}>
          Open in General ledger<ChevronRight size={13} strokeWidth={2} aria-hidden />
        </Link>
      )}
      <button type="button" className={st.linesClose} title="Close the lines" aria-label="Close the lines" onClick={onClose}>
        <X size={12} strokeWidth={2} aria-hidden />
      </button>
    </div>
  );
}

type RowPress = { label: string; says: (doc: string) => string; saving: string | null; press: (doc: string) => void };
const pressColumn = ({ label, says, saving, press }: RowPress): Column<DrillRow> => ({
  key: 'press', label: '', align: 'right', width: '104px', disableSort: true, disableFilter: true,
  render: ({ doc }) => doc && (
    <button type="button" className={s.press} aria-label={says(doc)} disabled={saving !== null} onClick={() => press(doc)}>{saving === doc ? 'Saving…' : label}</button>
  ),
});

function Lines({ rows, press }: { rows: DrillRow[]; press: RowPress | null }) {
  const columns = useMemo(() => (press ? [...columnsOf(rows), pressColumn(press)] : columnsOf(rows)), [rows, press]);
  return <DataTable<DrillRow> tableId="dept-pnl-lines" embedded columns={columns} rows={rows} getRowKey={(r) => r.id} emptyLabel="No line behind this figure." />;
}

/** Lines in hand: the Operation sheet's, filtered to the figure's row, months and regions. */
export function DrillPanel({ title, sub, rows, ledger, onClose }: { title: string; sub: string; rows: DrillRow[]; ledger: DrillLedger; onClose: () => void }) {
  return (
    <div role="region" aria-label={`Lines of ${title}`}>
      <Head title={title} sub={sub} count={rows.length} ledger={ledger} onClose={onClose} />
      <Lines rows={rows} press={null} />
    </div>
  );
}

const HOW_FAIR: Partial<Record<DeptEntry['source'], string>> = {
  fair: "Project Overview's Setup, in the month the fair starts",
  fair_forecast: 'Estimate: its typed Forecast, no setup cost recorded yet',
  fair_last_event: "Estimate: the last same fair's amount, no setup cost recorded yet",
};
const estimateTextOf = (e: DeptEntry, release: ReleaseEstimate | null): string =>
  (release && release.code === e.accountCode ? releaseLineText(e.month, release.standIn) : estimateLineText(e.month));
const entryRow = (release: ReleaseEstimate | null) => (e: DeptEntry): DrillRow => ({
  id: e.id, day: e.day, month: e.month, row: null, region: null, doc: e.doc, document: e.document, ref: e.ref,
  account: e.source === 'order' ? null : `${e.accountCode}${e.accountName ? ` · ${e.accountName}` : ''}`, text: e.source === 'estimate' ? estimateTextOf(e, release) : e.text,
  how: e.source === 'bill' ? `The commission bill for ${monthName(`${e.month}-01`)}, in place of the monthly release`
    : e.source === 'stand_in' ? `${monthName(`${e.month}-01`)}'s orders at their Event Commission amounts, in place of the commission bill not keyed yet`
    : e.source === 'rate' ? `${monthName(`${e.month}-01`)}: at its rate, in place of what was booked`
    : e.wholeSen != null ? `Part of ${fmtMoney(e.wholeSen)}, by the orders its goods were bought for` : HOW_FAIR[e.source] ?? null,
  sen: e.sen,
});

const countOf = (n: number, what: string): string => `${n.toLocaleString('en-US')} ${what}${n === 1 ? '' : 's'}`;

function OrderLines({ rows, old }: { rows: DrillRow[]; old: OldOrders }) {
  const confirm = useConfirm();
  const { mutate, isPending, variables } = useSaveOldOrder();
  const [open, setOpen] = useReturnState('old-orders', false);
  const saving = isPending ? variables.docNo : null;
  const before = fmtDate(old.soldBefore);
  const leaveOut = useMemo<RowPress>(() => ({
    label: 'Mark as old', says: (doc) => `Mark ${doc} as an old order`, saving,
    press: (doc) => void confirm({
      title: `Is ${doc} an old order?`,
      body: `An old order was sold before ${before} and keyed in again after. Performance stops counting it, on every page.\n\nThe order itself, Actual and its commission do not change, and you can count it again here at any time.`,
      confirmLabel: 'Yes, leave it out',
    }).then((yes) => { if (yes) mutate({ docNo: doc, old: true }); }),
  }), [before, confirm, mutate, saving]);
  const countIt = useMemo<RowPress>(() => ({ label: 'Count again', says: (doc) => `Count ${doc} again`, saving, press: (doc) => mutate({ docNo: doc, old: false }) }), [mutate, saving]);
  const oldRows = useMemo(() => old.lines.map(entryRow(null)), [old]);
  return (
    <>
      {oldRows.length > 0 && (
        <section aria-label="Old orders not counted">
          <p className={s.old}>
            {countOf(oldRows.length, 'old order')} not counted, RM {fmtMoney(old.totalSen)}: sold before {before} and keyed in again after.
            <button type="button" className={st.linesGl} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
          </p>
          {open && <Lines rows={oldRows} press={countIt} />}
        </section>
      )}
      {open && oldRows.length > 0 && <p className={s.old}>{countOf(rows.length, 'order')} counted, RM {fmtMoney(rows.reduce((sum, r) => sum + r.sen, 0))}:</p>}
      <Lines rows={rows} press={leaveOut} />
    </>
  );
}

/** Lines read when opened: a figure of a department's own P&L or G&A. */
export function DeptLinesPanel({ title, sub, ask, onClose }: { title: string; sub: string; ask: DeptLinesAsk; onClose: () => void }) {
  const q = useDepartmentLines(ask);
  const rows = useMemo(() => (q.data?.lines ?? []).map(entryRow(q.data?.releaseEstimate ?? null)), [q.data]);
  const ledger = useMemo<DrillLedger>(() => {
    const codes = [...new Set((q.data?.lines ?? []).filter((l) => l.source === 'ledger').map((l) => l.accountCode))];
    return codes.length > 0 ? { codes, from: ask.from, to: ask.to } : null;
  }, [q.data, ask.from, ask.to]);
  return (
    <div role="region" aria-label={`Lines of ${title}`}>
      <Head title={title} sub={sub} count={q.data ? rows.length : null} ledger={ledger} onClose={onClose} />
      {q.isLoading && <p className={st.linesState}>Reading the lines…</p>}
      {q.isError && <p className={st.linesError}>The lines did not load — {q.error instanceof Error ? q.error.message : String(q.error)}</p>}
      {q.data && (q.data.oldOrders ? <OrderLines rows={rows} old={q.data.oldOrders} /> : <Lines rows={rows} press={null} />)}
    </div>
  );
}
