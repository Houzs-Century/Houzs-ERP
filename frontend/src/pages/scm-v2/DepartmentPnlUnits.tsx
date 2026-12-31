// ----------------------------------------------------------------------------
// DepartmentPnlUnits — what the Department P&L's figures open beside their ledger
// lines (owner 2026-11-20: 「我希望这里点开也能看」): a charge between departments its
// months at the rate (owner 2026-12-03: rows of their own, + paid to, - paid by), and
// the Operation sheet's lines as its panel prints them — what each is, where, how its
// amount was worked out, and the document it is filed under.
// ----------------------------------------------------------------------------

import type { OpLine, OpRegion } from '../../vendor/scm/lib/department-queries';
import { useJournalRefs, type JournalRefs } from '../../vendor/scm/lib/journal-refs';
import { DrillPanel, type DrillLedger, type DrillRow } from './DepartmentPnlLines';
import { DocumentsUnread } from './finance/JournalDocLink';
import { fmtMoney } from './reports/FinanceGrid';
import { estimateLineText } from './reports/pnlEstimates';
import { datesOf, rateText } from './departmentPnlParts';


type RegionsOf = { regions: ReadonlyArray<{ code: OpRegion; name: string }>; logisticsIncomeBp: number };
export const regionNameOf = (p: Pick<RegionsOf, 'regions'>, r: OpRegion) => p.regions.find((x) => x.code === r)?.name ?? r;

const opLedger = (lines: readonly OpLine[], months: readonly string[]): DrillLedger => {
  const gl = lines.filter((l) => l.src === 'ledger' && l.accountCode);
  if (gl.length === 0) return null;
  const d = datesOf(months);
  return { codes: [...new Set(gl.map((l) => l.accountCode!))], from: gl.reduce((x, l) => (l.day && l.day < x ? l.day : x), d.from), to: d.to };
};

function opDrillRow(p: RegionsOf, l: OpLine, sen: number, regions: readonly OpRegion[], row: string | null, refs: JournalRefs): DrillRow {
  const touched = regions.filter((r) => l.cells[r] !== 0);
  const where = touched.length > 1 && touched.length === p.regions.length ? 'All regions' : touched.map((r) => regionNameOf(p, r)).join(', ');
  let account = l.accountCode ? `${l.accountCode}${l.accountName ? ` · ${l.accountName}` : ''}` : null;
  let text = l.party && l.text ? (l.src === 'fair' ? `${l.text} · ${l.party}` : `${l.party} · ${l.text}`) : (l.text ?? l.party);
  let how: string | null = null;
  const h = l.how;
  if (h?.kind === 'shared') how = `DO-value share of the line ${fmtMoney(h.wholeSen)}`;
  else if (h?.kind === 'fair') how = `Income ${fmtMoney(h.incomeSen)} less setup & dismantle ${fmtMoney(h.costSen)}`;
  else if (h?.kind === 'dos') { account = 'Logistics cost report'; text = `${h.count.toLocaleString('en-US')} delivery order${h.count === 1 ? '' : 's'}`; }
  else if (h?.kind === 'rate') text = `${rateText(h.bp)}% of the DO value ${fmtMoney(h.baseSen)}`;
  else if (h?.kind === 'transport') { account = 'Logistics cost report'; text = `Transport Income: ${rateText(p.logisticsIncomeBp)}% of the DO value ${fmtMoney(h.baseSen)}`; }
  else if (h?.kind === 'logistics') { account = 'Logistics cost report'; text = `Net ${fmtMoney(h.netSen)} less fair income ${fmtMoney(h.fairIncomeSen)}`; }
  if (l.src === 'estimate') text = estimateLineText(l.month);
  const entry = l.src === 'ledger' && l.ref ? refs.entries[l.ref] : undefined;
  const filed = l.src === 'ledger' ? { doc: entry?.doc ?? null, document: entry?.document ?? null, ref: l.ref }
    : { doc: l.ref, document: (l.src === 'bill' && l.ref ? refs.bills[l.ref] : null) ?? null, ref: null };
  return { id: l.id, day: l.day, month: l.month, row, region: where || null, ...filed, account, text, how, sen };
}

/** What a figure of the Operation sheet opens: its lines, in hand with the report, their documents read as it opens. */
export function OpLinesPanel({ p, title, sub, lines, regions, rowOf, months, onClose }: {
  p: RegionsOf; title: string; sub: string; lines: ReadonlyArray<{ l: OpLine; sen: number }>; regions: readonly OpRegion[];
  rowOf: (l: OpLine) => string | null; months: readonly string[]; onClose: () => void;
}) {
  const numbers = (src: OpLine['src']) => lines.flatMap(({ l }) => (l.src === src && l.ref ? [l.ref] : []));
  const { refs, failed } = useJournalRefs(numbers('ledger'), numbers('bill'));
  return (
    <>
      <DrillPanel title={title} sub={sub} onClose={onClose} ledger={opLedger(lines.map((x) => x.l), months)}
        rows={lines.map(({ l, sen }) => opDrillRow(p, l, sen, regions, rowOf(l), refs))} />
      {failed && <DocumentsUnread />}
    </>
  );
}

/** What a charge between departments opens: each month of the column, its sales excluding service
    and the rate of it — or, for the in-house setup and dismantle trips (no rate), the month's trips. */
export function RatePanel({ title, sub, bp, months, base, cells, onClose }: {
  title: string; sub: string; bp: number | null; months: readonly string[];
  base: Readonly<Record<string, number>>; cells: Readonly<Record<string, number>>; onClose: () => void;
}) {
  const rows: DrillRow[] = months.filter((m) => (cells[m] ?? 0) !== 0).map((m) => ({
    id: `rate:${m}`, day: null, month: m, row: null, region: null, doc: null, document: null, ref: null, account: null,
    text: bp == null
      ? "The month's in-house setup and dismantle trips, at the Logistics cost report's area rates"
      : `${rateText(bp)}% of the month's sales excluding service, ${fmtMoney(base[m] ?? 0)}`,
    how: null, sen: cells[m] ?? 0,
  }));
  return <DrillPanel title={title} sub={sub} rows={rows} ledger={null} onClose={onClose} />;
}
