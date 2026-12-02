// ----------------------------------------------------------------------------
// customerDeposits — Payments not matched yet's "From deposit" button (owner
// 2026-12-01, on a 10% lock-promo transfer whose order comes later: 我这边record
// journal，然后当开订单时，sales man 会key-in 这个amount。我这边verify从定金转，而不是
// 他们去选, then 用订金户口). Finance records the money on Bank Recon as a customer
// deposit; the salesperson keys the order's payment as an ordinary transfer; here
// Finance ticks that payment and chooses the deposit it came from. Its receipt
// moves onto the deposit account and it leaves the list; Undo puts it back. The
// rules are the server's (backend acc/customer-deposits).
// ----------------------------------------------------------------------------

import { Fragment, useState } from 'react';
import { PiggyBank, Undo2 } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { Modal } from '../../vendor/scm/components/Modal';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import { danger, fmt, softText } from './settlement-ui';
import grid from './MerchantRecon.module.css';
import type { PressResult } from './previousRecords';
import type { TickedPayment } from './cashVoucherLinks';
import {
  useCustomerDeposits, useTakeCustomerDeposit, useUndoCustomerDeposit, type CashVoucher,
} from './unmatched-payments-queries';

const ICON = { size: 14, strokeWidth: 1.75 } as const;
const ONE_LINE = { whiteSpace: 'nowrap' } as const;
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const errorText = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

/** Whether the ticked payments may take this deposit, and if not, why in words. The server decides again. */
export function depositUseState(
  ticked: readonly TickedPayment[],
  d: Pick<CashVoucher, 'cashSen' | 'linkedSen' | 'problem'>,
): { ok: boolean; why: string | null } {
  if (d.problem !== null) return { ok: false, why: d.problem };
  if (ticked.length === 0) return { ok: false, why: 'Tick on the list the order payments this deposit paid.' };
  if (ticked.some((t) => t.kind !== 'transfer')) {
    return { ok: false, why: 'Untick the card and cash payments — a deposit is taken by a payment keyed as a bank transfer.' };
  }
  const sen = ticked.reduce((s, t) => s + t.amountSen, 0);
  const left = d.cashSen - d.linkedSen;
  if (sen > left) return { ok: false, why: `The ticked payments come to ${fmt(sen)}, more than the ${fmt(left)} this deposit has left.` };
  return { ok: true, why: null };
}

/** "From deposit" — shown once the company has a customer deposit on its deposit account. */
export const CustomerDepositButton = ({ ticked, onDone, onResult }: {
  ticked: readonly TickedPayment[]; onDone: () => void; onResult: (r: PressResult) => void;
}) => {
  const q = useCustomerDeposits();
  const [open, setOpen] = useState(false);
  const deposits = q.data?.deposits ?? [];
  if (deposits.length === 0) return null;
  const transferN = ticked.filter((t) => t.kind === 'transfer').length;
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}
        title="An order payment a customer paid earlier as a deposit: tick it, then choose the deposit">
        <PiggyBank {...ICON} /> {`From deposit${transferN > 0 ? ` (${transferN})` : ''}`}
      </Button>
      {open && (
        <CustomerDepositDialog deposits={deposits} account={q.data?.account ?? ''} ticked={ticked}
          onClose={() => setOpen(false)} onDone={onDone} onResult={onResult} />
      )}
    </>
  );
};

function CustomerDepositDialog({ deposits, account, ticked, onClose, onDone, onResult }: {
  deposits: readonly CashVoucher[]; account: string; ticked: readonly TickedPayment[];
  onClose: () => void; onDone: () => void; onResult: (r: PressResult) => void;
}) {
  const take = useTakeCustomerDeposit();
  const undo = useUndoCustomerDeposit();
  const [note, setNote] = useState<{ failed: boolean; text: string } | null>(null);
  const busy = take.isPending || undo.isPending;
  const sen = ticked.reduce((s, t) => s + t.amountSen, 0);
  const nameOf = (d: CashVoucher): string => d.narration ?? d.docNo;

  const press = (d: CashVoucher) => {
    if (busy) return;
    setNote(null);
    take.mutate({ jeNo: d.jeNo, payments: ticked.map((t) => ({ source: t.source, id: t.paymentId })) }, {
      onSuccess: (got) => {
        onDone();
        onResult({
          failed: false,
          refused: [],
          text: `${plural(got.used.length, 'payment')} paid from the deposit ${d.jeNo} — off this list. From deposit shows them, with Undo.`,
        });
        onClose();
      },
      onError: (e) => setNote({ failed: true, text: errorText(e, 'The deposit could not be used.') }),
    });
  };
  const takeBack = (d: CashVoucher) => {
    if (busy) return;
    setNote(null);
    undo.mutate(d.jeNo, {
      onSuccess: (got) => setNote({ failed: false, text: `${plural(got.undone, 'payment')} of the deposit ${d.jeNo} put back on Payments not matched yet.` }),
      onError: (e) => setNote({ failed: true, text: errorText(e, 'The payments could not be put back.') }),
    });
  };

  return (
    <Modal title="Paid from a customer deposit" onClose={onClose} width="min(980px, 100%)" ariaLabel="Paid from a customer deposit">
      <div style={softText}>
        {ticked.length === 0
          ? 'Tick on the list the order payment a deposit paid, then choose the deposit here.'
          : `Ticked: ${plural(ticked.length, 'payment')}, ${fmt(sen)} — ${ticked.map((t) => t.docNo).join(', ')}.`}
        {` Using a deposit books each payment's receipt onto ${account || 'the deposit account'} — the money reached the bank when the deposit came in,`
          + ' so nothing reaches it twice. The payments leave the list and are locked like any banked payment; Undo puts them back.'}
      </div>
      {note && <div role={note.failed ? 'alert' : 'status'} style={{ ...softText, ...(note.failed ? { color: danger } : {}) }}>{note.text}</div>}
      <table className={grid.grid}>
        <thead>
          <tr>
            <th>Deposit</th><th>Date</th><th>Into</th><th>Bank shows it</th>
            <th className={grid.num}>Held</th><th className={grid.num}>Used</th><th className={grid.num}>Left</th><th />
          </tr>
        </thead>
        <tbody>
          {deposits.map((d) => {
            const state = depositUseState(ticked, d);
            const why = d.problem ?? (ticked.length > 0 ? state.why : null);
            return (
              <Fragment key={d.jeNo}>
                <tr>
                  <td><b>{nameOf(d)}</b><div style={{ ...softText, ...ONE_LINE }}>{d.jeNo}</div></td>
                  <td>{fmtDate(d.date)}</td>
                  <td style={ONE_LINE}>{d.bankAccountCode || '—'}</td>
                  <td>{d.bankedOn ? fmtDate(d.bankedOn) : '—'}</td>
                  <td className={grid.num}>{fmt(d.cashSen)}</td>
                  <td className={grid.num}>{fmt(d.linkedSen)}</td>
                  <td className={grid.num}>{fmt(d.cashSen - d.linkedSen)}</td>
                  <td>
                    <Button variant="primary" size="sm" disabled={!state.ok || busy} onClick={() => press(d)}
                      aria-label={`Pay the ticked payments from the deposit ${d.jeNo}`}>
                      {take.isPending && take.variables.jeNo === d.jeNo ? 'Using…' : 'Use here'}
                    </Button>
                  </td>
                </tr>
                {(why !== null || d.linked.length > 0) && (
                  <tr>
                    <td colSpan={8}>
                      {why !== null && <div style={{ ...softText, ...(d.problem !== null ? { color: danger } : {}) }}>{why}</div>}
                      {d.linked.length > 0 && (
                        <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
                          <span style={softText}>{`Used by: ${d.linked.map((p) => `${p.docNo ?? p.id} ${fmt(p.amountSen)}`).join(' · ')}`}</span>
                          <Button variant="ghost" size="sm" disabled={busy} onClick={() => takeBack(d)} aria-label={`Put back the payments of the deposit ${d.jeNo}`}>
                            <Undo2 {...ICON} /> {undo.isPending && undo.variables === d.jeNo ? 'Putting back…' : 'Undo'}
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </Modal>
  );
}
