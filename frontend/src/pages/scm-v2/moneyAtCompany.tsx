// ----------------------------------------------------------------------------
// moneyAtCompany — a customer payment whose money ANOTHER company holds: the
// customer transferred into that company's bank, or swiped on its terminal
// (owner 2026-11-30: 我到时要自动tally, then 好，照这样做). Marked here, the
// payment moves onto the account this company keeps for the other one, and the
// other company's transfer back is taken in on Bank Recon by itself; what is
// left on that account is what one still owes the other.
//
// The pieces Payments not matched yet uses: a "Money at <company>" button per
// company an account is kept for, marking the ticked payments, and the list of
// marked payments with Undo and each account's balance. The rules are the
// server's (backend acc/money-at-company).
// ----------------------------------------------------------------------------

import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Building2, Search, Undo2 } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { DataTable, type Column } from '../../components/DataTable';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import { fmt, softText } from './settlement-ui';
import styles from './Suppliers.module.css';
import top from './MerchantReports.module.css';
import { docLink, moneyColumn } from './unmatchedLists';
import { PressNote, usePaymentTicks, type PressResult } from './previousRecords';
import {
  useFindMoneyAtCharges, useMarkMoneyAt, useMoneyAt, useUndoMoneyAt, type MoneyAtHolder, type MoneyAtRow, type PaymentRef,
} from './unmatched-payments-queries';

const ICON = { size: 14, strokeWidth: 1.75 } as const;
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export const MONEY_AT_ABOUT = 'Payments whose money another company holds — the customer transferred into its bank or swiped on its '
  + 'terminal. Each one moved onto the account kept for that company; a card payment less what that company’s acquirer kept. '
  + 'That company’s transfer back is taken in on Bank Recon by itself, and what is left on the account is what one still owes the other. '
  + 'Tick one and press Undo to put it back where it was.';

/** Who owes whom on a link account, and how much: its debit is what the other company owes this one. */
export const standingOf = (h: Pick<MoneyAtHolder, 'name' | 'balanceSen'>, self: string): { who: string; sen: number } => {
  if (h.balanceSen === 0) return { who: `Nothing owed between ${h.name} and ${self}`, sen: 0 };
  return h.balanceSen > 0 ? { who: `${h.name} owes ${self}`, sen: h.balanceSen } : { who: `${self} owes ${h.name}`, sen: -h.balanceSen };
};

/** The same, short, for the list's tile. */
export const standingShort = (h: Pick<MoneyAtHolder, 'name' | 'balanceSen'>): string => {
  if (h.balanceSen === 0) return `nothing owed with ${h.name}`;
  return h.balanceSen > 0 ? `${h.name} owes ${fmt(h.balanceSen)}` : `owes ${h.name} ${fmt(-h.balanceSen)}`;
};

const chargePending = (r: Pick<MoneyAtRow, 'kind' | 'chargeKnown'>): boolean => r.kind === 'card' && !r.chargeKnown;

/** "Money at <company>" — one per company an account is kept for; marks the ticked payments. */
export const MarkMoneyAtButtons = ({ refs, onDone, onResult }: {
  refs: readonly PaymentRef[]; onDone: () => void; onResult: (r: PressResult) => void;
}) => {
  const q = useMoneyAt();
  const mark = useMarkMoneyAt();
  const holders = (q.data?.holders ?? []).filter((h) => h.usable);
  if (holders.length === 0) return null;
  const press = (h: MoneyAtHolder) => {
    if (refs.length === 0 || mark.isPending) return;
    mark.mutate({ otherCompanyId: h.companyId, payments: [...refs] }, {
      onSuccess: (got) => {
        onDone();
        const owed = got.marked.reduce((s, m) => s + m.owedSen, 0);
        const unknown = got.marked.filter((m) => !m.chargeKnown).length;
        onResult({
          failed: false,
          refused: got.refused,
          text: got.marked.length > 0
            ? `${plural(got.marked.length, 'payment')} booked to ${got.accountCode} as money ${got.holder} holds — ${fmt(owed)} it owes for them. `
              + 'They are on Money at another company now, with Undo.'
              + (unknown > 0
                ? ` ${unknown} of them ${unknown === 1 ? 'is' : 'are'} not on ${got.holder}'s uploaded card reports yet, so booked at the full amount: `
                  + 'press Find charges there once those reports are uploaded.'
                : '')
            : 'Nothing was marked.',
        });
      },
      onError: (e) => onResult({ failed: true, refused: [], text: e instanceof Error && e.message ? e.message : 'The payments could not be marked.' }),
    });
  };
  return (
    <>
      {holders.map((h) => (
        <Button key={h.companyId} variant="ghost" size="sm" disabled={refs.length === 0 || mark.isPending} onClick={() => press(h)}
          title={`Tick the payments whose money ${h.name} holds — a transfer into its bank or a swipe on its terminal`}>
          <Building2 {...ICON} /> {mark.isPending ? 'Marking…' : `Money at ${h.name}${refs.length > 0 ? ` (${refs.length})` : ''}`}
        </Button>
      ))}
    </>
  );
};

const METHOD_WORDS: Record<string, string> = { merchant: 'Card', installment: 'Instalment', transfer: 'Transfer' };
const methodOf = (r: MoneyAtRow): string => [METHOD_WORDS[r.method] ?? r.method, r.channel].filter(Boolean).join(' · ');

export const MONEY_AT_COLUMNS: Column<MoneyAtRow>[] = [
  { key: 'paidOn', label: 'Paid on', render: (r) => (r.paidOn ? fmtDate(r.paidOn) : '—'), getValue: (r) => r.paidOn, exportFormat: 'date' },
  { key: 'document', label: 'Document', render: (r) => (r.docNo ? docLink(r.source, r.docNo) : '—'), getValue: (r) => r.docNo ?? '' },
  { key: 'customer', label: 'Customer', render: (r) => r.customer ?? '—', getValue: (r) => r.customer ?? '' },
  { key: 'method', label: 'Method', render: (r) => <span className={styles.codeChip}>{methodOf(r)}</span>, getValue: methodOf },
  { key: 'holder', label: 'Held by', render: (r) => r.holder, getValue: (r) => r.holder },
  moneyColumn<MoneyAtRow>('gross', 'Amount', (r) => r.grossSen),
  moneyColumn<MoneyAtRow>('charge', 'Charges', (r) => r.chargeSen, {
    render: (r) => (chargePending(r) ? <span style={softText}>not known yet</span> : fmt(r.chargeSen)),
  }),
  moneyColumn<MoneyAtRow>('owed', 'Owed', (r) => r.owedSen),
  { key: 'account', label: 'Account', render: (r) => r.accountCode, getValue: (r) => r.accountCode },
  { key: 'jeNo', label: 'Entry', render: (r) => r.jeNo ?? '—', getValue: (r) => r.jeNo ?? '' },
  {
    key: 'paidBack', label: 'Paid back',
    render: (r) => (r.paidBack ? `${r.paidBack.pvNumber} · ${fmtDate(r.paidBack.on)}` : '—'),
    getValue: (r) => (r.paidBack ? `${r.paidBack.pvNumber} ${r.paidBack.on}` : ''),
  },
  { key: 'reference', label: 'Reference', render: (r) => r.reference ?? '—', getValue: (r) => r.reference ?? '', defaultHidden: true },
  { key: 'markedBy', label: 'Marked by', render: (r) => r.markedBy ?? '—', getValue: (r) => r.markedBy ?? '' },
  { key: 'markedOn', label: 'Marked on', render: (r) => fmtDate(r.markedAt.slice(0, 10)), getValue: (r) => r.markedAt.slice(0, 10), exportFormat: 'date' },
];

const SHOWN = [
  { key: 'open', label: 'Not paid back yet' },
  { key: 'paid', label: 'Paid back' },
  { key: 'all', label: 'All' },
] as const;
type Shown = (typeof SHOWN)[number]['key'];
const shownOf = (v: string | null): Shown => SHOWN.find((x) => x.key === v)?.key ?? 'open';
const inView = (r: MoneyAtRow, shown: Shown): boolean => shown === 'all' || (shown === 'paid') === (r.paidBack !== null);

/** How the account's balance comes from the list: what is not paid back yet, less what was paid back for no payment
    marked here — said only when the two agree, so it never explains a figure it cannot account for. */
export const balanceWords = (h: Pick<MoneyAtHolder, 'name' | 'accountCode' | 'balanceSen' | 'openSen' | 'unmatchedReturns'>): string => {
  const extra = h.unmatchedReturns.reduce((s, l) => s + l.amountSen, 0);
  if (extra === 0 || h.openSen - extra !== h.balanceSen) return `${h.accountCode} · what is left after every transfer back`;
  const pvs = [...new Set(h.unmatchedReturns.map((l) => l.pvNumber))].join(', ');
  return `${fmt(h.openSen)} not paid back yet, less ${fmt(extra)} ${h.name} paid on ${pvs} for no payment marked here`;
};

/** The marked payments, where each account stands, ticks, and Undo for the ticked. */
export const MoneyAtList = () => {
  const q = useMoneyAt();
  const [params, setParams] = useSearchParams();
  const shown = shownOf(params.get('back'));
  const show = (k: Shown) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (k === 'open') next.delete('back'); else next.set('back', k);
    return next;
  }, { replace: true });
  const all = q.data?.rows ?? null;
  const rows = all === null ? null : all.filter((r) => inView(r, shown));
  const ticks = usePaymentTicks((rows ?? []).map((r) => `${r.source}:${r.id}`));
  const undo = useUndoMoneyAt();
  const charges = useFindMoneyAtCharges();
  const [result, setResult] = useState<PressResult | null>(null);
  const pending = (all ?? []).filter(chargePending).map((r): PaymentRef => ({ source: r.source, id: r.id }));
  const findCharges = () => {
    if (pending.length === 0 || charges.isPending) return;
    charges.mutate(pending, {
      onSuccess: (got) => setResult({
        failed: false,
        refused: got.missing,
        text: got.found > 0
          ? `Charges found and booked for ${plural(got.found, 'payment')}.${got.missing.length > 0 ? ` ${got.missing.length} still not on the reports:` : ''}`
          : 'No new charges found; the reports for these swipes are not uploaded yet:',
      }),
      onError: (e) => setResult({ failed: true, refused: [], text: e instanceof Error && e.message ? e.message : 'The charges could not be looked for.' }),
    });
  };
  const press = () => {
    if (ticks.refs.length === 0 || undo.isPending) return;
    undo.mutate(ticks.refs, {
      onSuccess: (got) => {
        ticks.clear();
        setResult({
          failed: false,
          refused: got.refused,
          text: got.undone > 0 ? `${plural(got.undone, 'payment')} put back — each is where it was before, on Payments not matched yet again.` : 'Nothing was put back.',
        });
      },
      onError: (e) => setResult({ failed: true, refused: [], text: e instanceof Error && e.message ? e.message : 'The payments could not be put back.' }),
    });
  };
  return (
    <div className="space-y-2">
      {(q.data?.holders ?? []).length > 0 && (
        <div className={top.cards}>
          {(q.data?.holders ?? []).map((h) => {
            const s = standingOf(h, q.data?.self ?? 'this company');
            return (
              <div key={h.companyId} className={top.card} style={{ gridColumn: 'span 2' }} data-testid="money-at-standing">
                <div className={top.cardHead}><span className={top.cardName} style={{ whiteSpace: 'normal' }}>{s.who}</span></div>
                <div className={top.count}>{fmt(s.sen)}</div>
                <div className={top.countLabel}>{balanceWords(h)}</div>
              </div>
            );
          })}
        </div>
      )}
      <div className={top.headRow} role="group" aria-label="Paid back filter">
        {SHOWN.map((c) => (
          <button key={c.key} type="button" aria-pressed={shown === c.key}
            className={`${top.chip} ${shown === c.key ? top.chipOn : ''}`} onClick={() => show(c.key)}>
            {`${c.label} (${(all ?? []).filter((r) => inView(r, c.key)).length})`}
          </button>
        ))}
      </div>
      <PressNote result={result} />
      <DataTable<MoneyAtRow>
        tableId="money-at-company"
        exportName="money-at-another-company"
        exportXlsx
        selection={{ ...ticks.selection, rowLabel: (r) => `Tick ${r.docNo ?? r.id}` }}
        toolbarExtra={(
          <>
            <Button variant="ghost" size="sm" disabled={pending.length === 0 || charges.isPending} onClick={findCharges}
              title="Look again on the other company's card reports for the payments whose charges are not known yet">
              <Search {...ICON} /> {charges.isPending ? 'Looking…' : `Find charges${pending.length > 0 ? ` (${pending.length})` : ''}`}
            </Button>
            <Button variant="ghost" size="sm" disabled={ticks.refs.length === 0 || undo.isPending} onClick={press}
              title="Put the ticked payments back where they were">
              <Undo2 {...ICON} /> {undo.isPending ? 'Undoing…' : `Undo${ticks.refs.length > 0 ? ` (${ticks.refs.length})` : ''}`}
            </Button>
          </>
        )}
        columns={MONEY_AT_COLUMNS}
        rows={rows}
        loading={q.isLoading}
        error={q.isError ? 'The payments another company holds did not load.' : null}
        emptyLabel={shown === 'open' ? 'No marked payment without a transfer back matched to it.' : 'No payment here.'}
        getRowKey={(r) => `${r.source}:${r.id}`}
      />
    </div>
  );
};
