// ----------------------------------------------------------------------------
// DepartmentOpex — the rate of operating and logistics on the Department P&L's
// Performance, for a company with no Operation department (owner 2026-12-29: 「应该是
// 用percentage的16%， above 400k 14%」): the % every place that sells pays on its own
// sales excluding service, and the one of a whole month in which the company sells
// more than an amount. Finance types both here. Server:
// backend/src/scm/lib/department-opex.ts.
// ----------------------------------------------------------------------------

import { useState } from 'react';
import { useSaveOperatingRate, type OperatingRate } from '../../vendor/scm/lib/department-queries';
import type { OpexRate } from '../../vendor/shared/opex-rate';
import { rateText } from './departmentPnlParts';
import s from './Logistics.module.css';

/** The rates as the box holds them, every field as typed. */
export type OperatingDraft = { pct: string; abovePct: string; aboveRm: string };
export const operatingDraft = ({ rateBp, above }: OpexRate): OperatingDraft => ({
  pct: rateText(rateBp), abovePct: above ? rateText(above.bp) : '', aboveRm: above ? (above.sen / 100).toLocaleString('en-US') : '',
});

const hundredths = (typed: string): number | null => {
  const t = typed.trim().replace(/,/g, '');
  return /^\d+(\.\d{1,2})?$/.test(t) ? Math.round(Number(t) * 100) : null;
};
const bpOf = (typed: string): number | null => {
  const bp = hundredths(typed);
  return bp !== null && bp <= 10_000 ? bp : null;
};

/** What the box saves, or what to fix first; the second rate and its amount both emptied, there is one rate. */
export function operatingToSave(d: OperatingDraft): { ok: true; rate: OpexRate } | { ok: false; message: string } {
  const rateBp = bpOf(d.pct);
  if (rateBp === null) return { ok: false, message: 'The rate is a percentage from 0 to 100, two decimals at most.' };
  if (d.abovePct.trim() === '' && d.aboveRm.trim() === '') return { ok: true, rate: { rateBp, above: null } };
  const bp = bpOf(d.abovePct);
  const sen = hundredths(d.aboveRm);
  if (bp === null || sen === null || sen === 0) return { ok: false, message: 'The second rate needs both its % and its amount; empty both for one rate whatever the month sells.' };
  return { ok: true, rate: { rateBp, above: { sen, bp } } };
}

const sameRate = (a: OpexRate, b: OpexRate): boolean => a.rateBp === b.rateBp && a.above?.sen === b.above?.sen && a.above?.bp === b.above?.bp;

function Box({ rates }: { rates: OperatingRate }) {
  const save = useSaveOperatingRate();
  const [draft, setDraft] = useState(() => operatingDraft(rates));
  const out = operatingToSave(draft);
  const input = (key: keyof OperatingDraft, label: string, width: number) => (
    <input inputMode="decimal" value={draft[key]} onChange={(e) => { const { value } = e.target; setDraft((d) => ({ ...d, [key]: value })); }} aria-label={label} className={s.input} style={{ width }} />
  );
  const onSave = ({ rateBp, above }: OpexRate) => save.mutate({ pct: rateBp / 100, above: above && { sen: above.sen, pct: above.bp / 100 } });
  return (
    <div role="group" aria-label="Operating and logistics" className={s.rate} style={{ flexWrap: 'wrap' }}>
      <span>Operating &amp; logistics (in place of {rates.accounts.join(', ')}) = sales excluding service ×</span>
      <span className={s.inline}>{input('pct', 'Operating and logistics percent', 56)} %,</span>
      <span className={s.inline}>or {input('abovePct', 'Percent of a month above the amount', 56)} %</span>
      <span className={s.inline}>in a month above RM {input('aboveRm', 'Amount above which the second percent applies, in RM', 96)}</span>
      {!(out.ok && sameRate(out.rate, rates)) && (
        <button type="button" className={`${s.btn} ${s.btnSolid}`} disabled={!out.ok || save.isPending} onClick={() => { if (out.ok) onSave(out.rate); }}>{save.isPending ? 'Saving…' : 'Save'}</button>
      )}
      {!out.ok && <span role="alert" className={s.problem}>{out.message}</span>}
    </div>
  );
}

/** Its rates and the boxes to change them; back at what is saved whenever that changes. */
export const OperatingRateBox = ({ rates }: { rates: OperatingRate }) => <Box key={`${rates.rateBp}|${rates.above?.bp}|${rates.above?.sen}`} rates={rates} />;
