// ----------------------------------------------------------------------------
// cashVoucherLinks — Payments not matched yet's "Cash voucher" button (owner
// 2026-11-30, on a voucher that banked two June orders' cash in one deposit:
// 钱已经进银行为什还会再列表？ then 要，做这个功能). Tick the cash payments a voucher
// banked and choose it: they leave the list with nothing posted, since the
// voucher moved the money. The same window shows what each voucher holds, with
// Unlink. The rules are the server's (backend acc/cash-voucher-links).
// ----------------------------------------------------------------------------

import { Fragment, useState } from 'react';
import { Link2, Undo2 } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { Modal } from '../../vendor/scm/components/Modal';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import { danger, fmt, softText } from './settlement-ui';
import grid from './MerchantRecon.module.css';
import type { PressResult } from './previousRecords';
import {
  useCashVouchers, useLinkCashVoucher, useUnlinkCashVoucher, type CashVoucher, type UnmatchedPayment,
} from './unmatched-payments-queries';

const ICON = { size: 14, strokeWidth: 1.75 } as const;
const ONE_LINE = { whiteSpace: 'nowrap' } as const;
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const errorText = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

export type TickedPayment = Pick<UnmatchedPayment, 'source' | 'paymentId' | 'docNo' | 'kind' | 'amountSen'>;

/** Whether the ticked payments may go to this voucher, and if not, why in words. The server decides again. */
export function voucherLinkState(
  ticked: readonly TickedPayment[],
  v: Pick<CashVoucher, 'cashSen' | 'linkedSen' | 'problem'>,
): { ok: boolean; why: string | null } {
  if (v.problem !== null) return { ok: false, why: v.problem };
  if (ticked.length === 0) return { ok: false, why: 'Tick on the list the cash payments this voucher banked.' };
  if (ticked.some((t) => t.kind !== 'cash')) return { ok: false, why: 'Untick the card and transfer payments — a voucher banks cash only.' };
  const sen = ticked.reduce((s, t) => s + t.amountSen, 0);
  const left = v.cashSen - v.linkedSen;
  if (sen > left) return { ok: false, why: `The ticked cash is ${fmt(sen)}, more than the ${fmt(left)} this voucher has left to link.` };
  return { ok: true, why: null };
}

/** "Cash voucher" — shown once the company has a voucher that moved cash into a bank. */
export const CashVoucherButton = ({ ticked, onDone, onResult }: {
  ticked: readonly TickedPayment[]; onDone: () => void; onResult: (r: PressResult) => void;
}) => {
  const q = useCashVouchers();
  const [open, setOpen] = useState(false);
  const vouchers = q.data?.vouchers ?? [];
  if (vouchers.length === 0) return null;
  const cashN = ticked.filter((t) => t.kind === 'cash').length;
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}
        title="Cash a voucher moved into the bank: tick its payments, then choose the voucher">
        <Link2 {...ICON} /> {`Cash voucher${cashN > 0 ? ` (${cashN})` : ''}`}
      </Button>
      {open && <CashVoucherDialog vouchers={vouchers} ticked={ticked} onClose={() => setOpen(false)} onDone={onDone} onResult={onResult} />}
    </>
  );
};

function CashVoucherDialog({ vouchers, ticked, onClose, onDone, onResult }: {
  vouchers: readonly CashVoucher[]; ticked: readonly TickedPayment[];
  onClose: () => void; onDone: () => void; onResult: (r: PressResult) => void;
}) {
  const link = useLinkCashVoucher();
  const unlink = useUnlinkCashVoucher();
  const [note, setNote] = useState<{ failed: boolean; text: string } | null>(null);
  const busy = link.isPending || unlink.isPending;
  const sen = ticked.reduce((s, t) => s + t.amountSen, 0);

  const press = (v: CashVoucher) => {
    if (busy) return;
    setNote(null);
    link.mutate({ jeNo: v.jeNo, payments: ticked.map((t) => ({ source: t.source, id: t.paymentId })) }, {
      onSuccess: (got) => {
        onDone();
        onResult({
          failed: false,
          refused: [],
          text: `${plural(got.linked.length, 'cash payment')} linked to ${v.docNo} — banked, so off this list. Cash voucher shows them, with Unlink.`,
        });
        onClose();
      },
      onError: (e) => setNote({ failed: true, text: errorText(e, 'The payments could not be linked.') }),
    });
  };
  const undo = (v: CashVoucher) => {
    if (busy) return;
    setNote(null);
    unlink.mutate(v.jeNo, {
      onSuccess: (got) => setNote({ failed: false, text: `${plural(got.undone, 'payment')} of ${v.docNo} put back on Payments not matched yet.` }),
      onError: (e) => setNote({ failed: true, text: errorText(e, 'The payments could not be unlinked.') }),
    });
  };

  return (
    <Modal title="Cash banked by a voucher" onClose={onClose} width="min(980px, 100%)" ariaLabel="Cash banked by a voucher">
      <div style={softText}>
        {ticked.length === 0
          ? 'Tick on the list the cash payments a voucher banked, then choose the voucher here.'
          : `Ticked: ${plural(ticked.length, 'payment')}, ${fmt(sen)} — ${ticked.map((t) => t.docNo).join(', ')}.`}
        {' Linking posts nothing — the voucher moved the cash already. The payments leave the list and are locked like any banked payment; Unlink puts them back.'}
      </div>
      {note && <div role={note.failed ? 'alert' : 'status'} style={{ ...softText, ...(note.failed ? { color: danger } : {}) }}>{note.text}</div>}
      <table className={grid.grid}>
        <thead>
          <tr>
            <th>Voucher</th><th>Date</th><th>Into</th><th>Bank shows it</th>
            <th className={grid.num}>Banked</th><th className={grid.num}>Linked</th><th className={grid.num}>Left</th><th />
          </tr>
        </thead>
        <tbody>
          {vouchers.map((v) => {
            const state = voucherLinkState(ticked, v);
            const why = v.problem ?? (ticked.length > 0 ? state.why : null);
            return (
              <Fragment key={v.jeNo}>
                <tr>
                  <td style={ONE_LINE}><b>{v.docNo}</b>{v.docNo !== v.jeNo && <div style={softText}>{v.jeNo}</div>}</td>
                  <td>{fmtDate(v.date)}</td>
                  <td style={ONE_LINE}>{v.bankAccountCode || '—'}</td>
                  <td>{v.bankedOn ? fmtDate(v.bankedOn) : '—'}</td>
                  <td className={grid.num}>{fmt(v.cashSen)}</td>
                  <td className={grid.num}>{fmt(v.linkedSen)}</td>
                  <td className={grid.num}>{fmt(v.cashSen - v.linkedSen)}</td>
                  <td>
                    <Button variant="primary" size="sm" disabled={!state.ok || busy} onClick={() => press(v)}
                      aria-label={`Link the ticked payments to ${v.docNo}`}>
                      {link.isPending && link.variables.jeNo === v.jeNo ? 'Linking…' : 'Link here'}
                    </Button>
                  </td>
                </tr>
                {(why !== null || v.linked.length > 0) && (
                  <tr>
                    <td colSpan={8}>
                      {why !== null && <div style={{ ...softText, ...(v.problem !== null ? { color: danger } : {}) }}>{why}</div>}
                      {v.linked.length > 0 && (
                        <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
                          <span style={softText}>{`Linked: ${v.linked.map((p) => `${p.docNo ?? p.id} ${fmt(p.amountSen)}`).join(' · ')}`}</span>
                          <Button variant="ghost" size="sm" disabled={busy} onClick={() => undo(v)} aria-label={`Unlink the payments of ${v.docNo}`}>
                            <Undo2 {...ICON} /> {unlink.isPending && unlink.variables === v.jeNo ? 'Unlinking…' : 'Unlink'}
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
