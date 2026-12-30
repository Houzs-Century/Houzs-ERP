import { useMutation, useQueryClient } from '@tanstack/react-query';
import { tms } from '../../../lib/tmsClient';
import { mayHaveGoneThrough, useRefreshLists } from './courier-booking';
import type { Parcel } from './courier-parcels';
import { refreshAfterDoStatus } from './delivery-order-queries';
import { serviceNotify } from './dialog-service';
import { writeFailedAs } from './mutation-error';

/** The words of `contracts/tms-paths/mark-picked-up.json` in the TMS repository. */
export type MarkResult = { doId: string; doNumber: string; result: 'MARKED' | 'COURIER_ANSWERED'; message: string | null };

export const MARK_PICKED_UP = 'Mark as picked up';
export const MARK_FORM = {
  title: MARK_PICKED_UP, label: 'How do you know SPX collected it? (required)', placeholder: 'The SPX driver signed for it.',
  keep: 'Go back', act: MARK_PICKED_UP, busy: 'Asking SPX...', danger: false,
  steps: [
    'SPX is asked once more. If it answers, its status is used and nothing is marked.',
    'If not, the DO becomes In Transit and the customer gets the tracking link.',
    'This cannot be undone. The stock does not change.',
  ],
} as const;

/** What the TMS answered, in the words of a dialog. */
export function markWords({ doNumber, result, message }: MarkResult): { title: string; body: string } {
  if (result === 'MARKED') return { title: 'Marked as picked up', body: message ?? `${doNumber} is In Transit now.` };
  return { title: 'SPX answered, so nothing was marked', body: message ?? `${doNumber} now shows the status from SPX.` };
}

/** Marks one packed parcel as picked up while SPX gives no answer. After a failure the form stays, and a second press changes nothing at the TMS. */
export function useMarkPickedUp(onAnswered: () => void) {
  const qc = useQueryClient();
  const refreshLists = useRefreshLists();
  const mark = useMutation({
    mutationFn: async ({ parcel, reason }: { parcel: Pick<Parcel, 'doId' | 'doNumber'>; reason: string }) =>
      tms.post<MarkResult>('/parcels/mark-picked-up', { doId: parcel.doId, reason: reason.trim() }, { idempotencyKey: null }),
    onSuccess: (result) => {
      void serviceNotify({ ...markWords(result), tone: 'info' });
      onAnswered();
    },
    onError: (e, { parcel }) => writeFailedAs(mayHaveGoneThrough(e) ? `We do not know yet whether ${parcel.doNumber} was marked` : `${parcel.doNumber} was not marked`)(e),
    onSettled: (_result, _error, { parcel }) => {
      refreshLists();
      refreshAfterDoStatus(qc, parcel.doId);
    },
  });
  return { mark: mark.mutate, marking: mark.isPending };
}
