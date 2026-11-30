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
import { Building2, Undo2 } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { DataTable, type Column } from '../../components/DataTable';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import { fmt, softText } from './settlement-ui';
import styles from './Suppliers.module.css';
import { docLink, moneyColumn } from './unmatchedLists';
import { PressNote, usePaymentTicks, type PressResult } from './previousRecords';
import {
  useMarkMoneyAt, useMoneyAt, useUndoMoneyAt, type MoneyAtHolder, type MoneyAtRow, type PaymentRef,
} from './unmatched-payments-queries';

const ICON = { size: 14, strokeWidth: 1.75 } as const;
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export const MONEY_AT_ABOUT = 'Payments whose money another company holds — the customer transferred into its bank or swiped on its '
  + 'terminal. Each one moved onto the account kept for that company; a card payment less what that company’s acquirer kept. '
  + 'That company’s transfer back is taken in on Bank Recon by itself, and what is left on the account is what one still owes the other. '
  + 'Tick one and press Undo to put it back where it was.';

/** Where a link account stands, in words: its debit is what the other company owes this one. */
export const standingOf = (h: Pick<MoneyAtHolder, 'name' | 'accountCode' | 'balanceSen'>, self: string): string => {
  if (h.balanceSen === 0) return `${h.accountCode}: nothing owed either way.`;
  return h.balanceSen > 0
    ? `${h.accountCode}: ${h.name} owes ${self} ${fmt(h.balanceSen)}.`
    : `${h.accountCode}: ${self} owes ${h.name} ${fmt(-h.balanceSen)}.`;
};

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
        onResult({
          failed: false,
          refused: got.refused,
          text: got.marked.length > 0
            ? `${plural(got.marked.length, 'payment')} booked to ${got.accountCode} as money ${got.holder} holds — ${fmt(owed)} it owes for them. `
              + 'They are on Money at another company now, with Undo.'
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
  moneyColumn<MoneyAtRow>('charge', 'Charges', (r) => r.chargeSen),
  moneyColumn<MoneyAtRow>('owed', 'Owed', (r) => r.owedSen),
  { key: 'account', label: 'Account', render: (r) => r.accountCode, getValue: (r) => r.accountCode },
  { key: 'jeNo', label: 'Entry', render: (r) => r.jeNo ?? '—', getValue: (r) => r.jeNo ?? '' },
  { key: 'reference', label: 'Reference', render: (r) => r.reference ?? '—', getValue: (r) => r.reference ?? '', defaultHidden: true },
  { key: 'markedBy', label: 'Marked by', render: (r) => r.markedBy ?? '—', getValue: (r) => r.markedBy ?? '' },
  { key: 'markedOn', label: 'Marked on', render: (r) => fmtDate(r.markedAt.slice(0, 10)), getValue: (r) => r.markedAt.slice(0, 10), exportFormat: 'date' },
];

/** The marked payments, where each account stands, ticks, and Undo for the ticked. */
export const MoneyAtList = () => {
  const q = useMoneyAt();
  const rows = q.data?.rows ?? null;
  const ticks = usePaymentTicks((rows ?? []).map((r) => `${r.source}:${r.id}`));
  const undo = useUndoMoneyAt();
  const [result, setResult] = useState<PressResult | null>(null);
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
      {(q.data?.holders ?? []).map((h) => (
        <div key={h.companyId} style={softText} data-testid="money-at-standing">{standingOf(h, q.data?.self ?? 'this company')}</div>
      ))}
      <PressNote result={result} />
      <DataTable<MoneyAtRow>
        tableId="money-at-company"
        exportName="money-at-another-company"
        exportXlsx
        selection={{ ...ticks.selection, rowLabel: (r) => `Tick ${r.docNo ?? r.id}` }}
        toolbarExtra={(
          <Button variant="ghost" size="sm" disabled={ticks.refs.length === 0 || undo.isPending} onClick={press}
            title="Put the ticked payments back where they were">
            <Undo2 {...ICON} /> {undo.isPending ? 'Undoing…' : `Undo${ticks.refs.length > 0 ? ` (${ticks.refs.length})` : ''}`}
          </Button>
        )}
        columns={MONEY_AT_COLUMNS}
        rows={rows}
        loading={q.isLoading}
        error={q.isError ? 'The payments another company holds did not load.' : null}
        emptyLabel="No payment is marked as money another company holds."
        getRowKey={(r) => `${r.source}:${r.id}`}
      />
    </div>
  );
};
