// ----------------------------------------------------------------------------
// CollectionRatesDialog — the rates the Cash Flow forecast brings the customers'
// money in by, from the current month on (owner 2026-12-22, his model: the
// deposits follow the month's new orders, the settlements the month's Forecast
// P&L sales; 「如果你觉得某个月会不一样…也可以自己改那个月的比例，改了就用你打的
// 数字」). Two rows, Deposit % and Settlement %, for the current month and the
// eleven after it. A box left empty shows in grey the rate measured from the
// actual Cash Flow over the 3 complete months before today (measured again each
// month); a rate typed there wins for that month. Save sends the twelve months;
// a month gone by stays as it was. Forecast only: nothing posts.
// ----------------------------------------------------------------------------

import { useEffect, useState } from 'react';
import { Button } from '@2990s/design-system';
import { Modal } from '../../../vendor/scm/components/Modal';
import { useToastOptional } from '../../../hooks/useToast';
import { fmtSenPlain } from '../../../../../shared/src/vendor/shared/format';
import { useCollectionRates, useSaveCollectionRates, type CollectionRates, type MeasuredCollection, type TypedRates } from '../../../vendor/scm/lib/cash-flow-forecast-queries';
import { messageOf } from './CapexFinancingDialog';
import { monthName } from './statementColumns';
import f from './Forecast.module.css';

export type RateKey = keyof CollectionRates;
const RATE_MAX_BP = 20_000;
const ROWS: Array<{ key: RateKey; label: string; of: string }> = [
  { key: 'depositBp', label: 'Deposit %', of: "of the month's new orders" },
  { key: 'settlementBp', label: 'Settlement %', of: "of the month's Forecast P&L sales" },
];

/** A typed rate in basis points: null for an empty box; undefined when it is not a number from 0 to 200 with at most
    two decimals. */
export function parseRate(text: string): number | null | undefined {
  const t = text.trim().replace(/%$/, '').trim();
  if (t === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return undefined;
  const bp = Math.round(Number(t) * 100);
  return bp <= RATE_MAX_BP ? bp : undefined;
}

/** A rate as its box shows it: 63.6, 50. */
export const rateText = (bp: number | null): string => (bp === null ? '' : (bp / 100).toFixed(2).replace(/\.?0+$/, ''));

/** One month's rate, or null: none typed, or the month not in the table. */
export const rateOf = (months: Partial<Record<string, CollectionRates>>, ym: string, key: RateKey): number | null => months[ym]?.[key] ?? null;

const cellOf = (months: TypedRates, ym: string): CollectionRates => ({ depositBp: rateOf(months, ym, 'depositBp'), settlementBp: rateOf(months, ym, 'settlementBp') });
const isEmpty = (c: CollectionRates): boolean => c.depositBp === null && c.settlementBp === null;

/** The table with one rate set (a number, 0 included) or cleared (null); a month with neither rate goes. */
export function withRate(months: TypedRates, ym: string, key: RateKey, bp: number | null): TypedRates {
  const cell: CollectionRates = { ...cellOf(months, ym), [key]: bp };
  const next = { ...months };
  if (isEmpty(cell)) delete next[ym]; else next[ym] = cell;
  return next;
}

/** What Save sends: the shown months' rates alone — a month gone by is not the table's to change. */
export function shownRates(months: TypedRates, shown: readonly string[]): TypedRates {
  const out: TypedRates = {};
  for (const ym of shown) {
    const cell = cellOf(months, ym);
    if (!isEmpty(cell)) out[ym] = cell;
  }
  return out;
}

/** What the grey rates were measured from, in a sentence. */
export function measuredText(m: MeasuredCollection): string {
  const rm = (sen: number): string => `RM ${fmtSenPlain(sen)}`;
  return `The grey rates are the actual Cash Flow's from ${monthName(m.from)} to ${monthName(m.to)}: its deposits ${rm(m.depositSen)} over the orders taken ${rm(m.ordersSen)}, its settlements ${rm(m.settlementSen)} over the P&L's sales ${rm(m.salesSen)}. They are measured again each month.`;
}

function RateCell({ valueBp, autoBp, label, onCommit, readOnly }: {
  valueBp: number | null; autoBp: number | null; label: string; onCommit: (bp: number | null) => void; readOnly: boolean;
}) {
  const [draft, setDraft] = useState(rateText(valueBp));
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (!focused) setDraft(rateText(valueBp)); }, [valueBp, focused]);
  const commit = () => {
    const bp = parseRate(draft);
    if (bp === undefined) { setDraft(rateText(valueBp)); return; }
    if (bp !== valueBp) onCommit(bp);
    setDraft(rateText(bp));
  };
  return (
    <input
      type="text" inputMode="decimal" aria-label={label} readOnly={readOnly}
      className={`${f.box} ${readOnly ? '' : f.boxOpen} ${valueBp != null ? f.boxTyped : autoBp != null ? f.autoBox : ''}`}
      placeholder={autoBp == null ? undefined : rateText(autoBp)}
      value={draft}
      onFocus={() => setFocused(true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { setFocused(false); commit(); }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { setDraft(rateText(valueBp)); e.currentTarget.blur(); } }}
    />
  );
}

export function CollectionRatesDialog({ onClose, canWrite }: { onClose: () => void; canWrite: boolean }) {
  const q = useCollectionRates(true);
  const save = useSaveCollectionRates();
  const toast = useToastOptional();
  const [months, setMonths] = useState<TypedRates | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (q.data && months === null) setMonths(q.data.months); }, [q.data, months]);
  const shown = q.data?.shown ?? [];
  const measured = q.data?.measured ?? null;
  const dirty = q.data != null && months != null && JSON.stringify(shownRates(months, shown)) !== JSON.stringify(shownRates(q.data.months, shown));

  const doSave = async () => {
    if (!months) return;
    setError(null);
    try {
      await save.mutateAsync(shownRates(months, shown));
      toast?.success('Collection rates saved · the forecast uses them from the month typed');
      onClose();
    } catch (e) {
      setError(messageOf(e));
    }
  };

  return (
    <Modal title="Collection rates" onClose={onClose} ariaLabel="Collection rates" width="min(1480px, 100%)">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        <div className={f.note} style={{ padding: 0, borderTop: 0 }}>
          How the Cash Flow forecast brings the customers&apos; money in{q.data ? <>, from {monthName(`${q.data.currentMonth}-01`)}</> : null}:
          the deposits are the month&apos;s new orders times Deposit %, the settlements the month&apos;s Forecast P&amp;L sales times Settlement %, both in the month.
          {measured && <> {measuredText(measured)}</>}
          {' '}Type a month&apos;s rate to use it instead (a big fair, say); empty the box to go back to the grey one. Forecast only — nothing posts.
        </div>
        {q.data && !measured && (
          <p role="alert" className={f.alert}>
            The rates could not be measured{q.data.reason ? ` (${q.data.reason})` : ''}: the forecast brings the customers&apos; money in as they paid, whatever is typed here.
          </p>
        )}
        {q.isError && <p role="alert" className={f.alert}>The table did not load. Close it and try again.</p>}
        {!q.data && !q.isError && <p className={f.empty}>Loading…</p>}
        {q.data && months && (
          <div className={f.card}>
            <div className={f.scroll}>
              <table className={f.table} aria-label="Collection rates by month">
                <thead>
                  <tr>
                    <th className={`${f.name} ${f.nameHead}`}>Rate</th>
                    {shown.map((ym) => <th key={ym} className={f.th}>{monthName(`${ym}-01`)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {ROWS.map((r) => (
                    <tr key={r.key} className={f.row} data-row={r.key}>
                      <td className={f.name}>{r.label} <span className={f.hint}>{r.of}</span></td>
                      {shown.map((ym) => (
                        <td key={ym} className={f.cell}>
                          <RateCell
                            valueBp={rateOf(months, ym, r.key)} autoBp={measured?.[r.key] ?? null}
                            label={`${ym} ${r.label}`} readOnly={!canWrite}
                            onCommit={(bp) => setMonths((m) => (m ? withRate(m, ym, r.key, bp) : m))}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {error && <p role="alert" className={f.alert}>{error}</p>}
        {!canWrite && q.data && <p className={f.hint}>You can read this table; changing it needs the payment vouchers&apos; write permission.</p>}
        <div style={{ display: 'flex', gap: 'var(--space-2)', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap' }}>
          {dirty && <span className={f.unsaved}>Unsaved changes</span>}
          <Button variant="ghost" size="sm" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" size="sm" onClick={() => void doSave()} disabled={!canWrite || !dirty || save.isPending}>
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
