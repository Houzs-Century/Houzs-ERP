import { useMutation, useQueryClient } from '@tanstack/react-query';
import { tms } from '../../../lib/tmsClient';
import { mayHaveGoneThrough, useRefreshLists } from './courier-booking';
import type { Parcel } from './courier-parcels';
import { refreshAfterDoStatus } from './delivery-order-queries';
import { serviceNotify } from './dialog-service';
import { writeFailedAs } from './mutation-error';

export type CancelResult = { doId: string; doNumber: string; result: 'CANCELLED' | 'NOT_CANCELLED' | 'PENDING'; message: string | null };

export const REASON_MAX = 500;
export const CANCEL_ONE_ONLY = 'To cancel, tick one parcel that SPX has not collected.';
export const CANCEL_STEPS = [
  'SPX is asked to cancel first.',
  'When SPX confirms, the postage DO is cancelled and its stock goes back.',
  'This cannot be undone, and the DO cannot be used again. To send the goods, make a new parcel.',
] as const;
export const CANCEL_FORM = {
  title: 'Cancel SPX order', label: 'Reason (required)', placeholder: 'Why is this order cancelled?',
  keep: 'Keep the order', act: 'Cancel SPX order', busy: 'Asking SPX...', danger: true, steps: CANCEL_STEPS,
} as const;
/** The words of a form that asks why before it changes a parcel. */
export type ReasonForm = Readonly<Record<'title' | 'label' | 'placeholder' | 'keep' | 'act' | 'busy', string>> & { readonly danger: boolean; readonly steps: readonly string[] };

const PICKUP_FAILED = 'Pickup Failed';

/**
 * Whether staff can ask to cancel this parcel: SPX has an order and has not collected it. A cancel that is not finished
 * can be asked again. The TMS decides; this only keeps the button away where the answer is always no.
 */
export function canCancelParcel(p: Pick<Parcel, 'doStatus' | 'status' | 'statusLabel' | 'trackingNo'>): boolean {
  if (p.trackingNo === null) return false;
  if (p.status === 'CANCELLED') return p.doStatus !== 'CANCELLED';
  return p.status === 'BOOKED' || p.status === 'PACKED' || (p.status === 'PROBLEM' && p.statusLabel === PICKUP_FAILED);
}

/** What the TMS answered, in the words of a dialog. */
export function cancelWords({ doNumber, result, message }: CancelResult): { title: string; body: string; tone: 'info' | 'error' } {
  if (result === 'CANCELLED') return { title: 'SPX order cancelled', body: `${doNumber} is cancelled at SPX and in the ERP.`, tone: 'info' };
  if (result === 'NOT_CANCELLED') return { title: `${doNumber} was not cancelled`, body: message ?? 'SPX did not cancel this parcel.', tone: 'error' };
  return { title: `The cancel of ${doNumber} is not finished`, body: message ?? 'The system will try again by itself.', tone: 'error' };
}

/**
 * Cancels one parcel: at SPX, then its DO. Every end is told in a dialog, also when staff have left the page.
 * `onAnswered` runs when the TMS answered; after a failure the form stays, and pressing again is safe.
 * `onMaybeCancelled` runs unless it is certain that the parcel was not cancelled.
 */
export function useCancelParcel({ onAnswered, onMaybeCancelled }: { onAnswered: () => void; onMaybeCancelled: (doId: string) => void }) {
  const qc = useQueryClient();
  const refreshLists = useRefreshLists();
  const cancel = useMutation({
    mutationFn: async ({ parcel, reason }: { parcel: Pick<Parcel, 'doId' | 'doNumber'>; reason: string }) =>
      tms.post<CancelResult>('/parcels/cancel', { doId: parcel.doId, reason: reason.trim() }, { idempotencyKey: null }),
    onSuccess: (result, { parcel }) => {
      void serviceNotify(cancelWords(result));
      if (result.result !== 'NOT_CANCELLED') onMaybeCancelled(parcel.doId);
      onAnswered();
    },
    onError: (e, { parcel }) => {
      const unknown = mayHaveGoneThrough(e);
      if (unknown) onMaybeCancelled(parcel.doId);
      writeFailedAs(unknown ? `We do not know yet whether ${parcel.doNumber} was cancelled` : `${parcel.doNumber} was not cancelled`)(e);
    },
    onSettled: (_result, _error, { parcel }) => {
      refreshLists();
      refreshAfterDoStatus(qc, parcel.doId);
    },
  });
  return { cancel: cancel.mutate, cancelling: cancel.isPending };
}
