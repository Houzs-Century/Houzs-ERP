import { useMutation, useQueryClient } from '@tanstack/react-query';
import { fmtDate } from '@2990s/shared';
import { useAuth } from '../../auth/AuthContext';
import { useConfirm } from '../../vendor/scm/components/ConfirmDialog';
import { serviceNotify } from '../../vendor/scm/lib/dialog-service';
import { writeFailed } from '../../vendor/scm/lib/mutation-error';
import { createServiceCaseForIssue, SERVICE_CASE_CREATE_PERMS } from '../../vendor/scm/lib/delivery-issue-queries';
import {
  invalidateDeliveryProblems, problemActions, useCountProblemDelivered, useMarkProblemRescheduled, type DeliveryProblem,
} from '../../vendor/scm/lib/delivery-problem-queries';
import { useDoCancelAction } from './use-do-cancel-action';

/** The words of the Count as delivered confirm. */
export function countDeliveredPrompt(p: Pick<DeliveryProblem, 'holdsInvoice' | 'reportedAt'>, doLabel: string) {
  return p.holdsInvoice
    ? { title: `Count ${doLabel} as delivered?`, body: `It is marked delivered on ${fmtDate(p.reportedAt)}, the day the driver was there, and the order's sales invoice follows when its last priced line is delivered.`, confirmLabel: 'Count as delivered' }
    : { title: 'Mark this report handled?', body: 'The delivery stays as it is. Nothing is invoiced by this.', confirmLabel: 'Mark handled' };
}

/** Operation's decisions on one driver Problem report (owner 2026-12-08):
 *  count as delivered, open a service case, or reschedule. One copy for the
 *  desktop list and the phone. */
export function useProblemDecisions(p: DeliveryProblem, canSettle: boolean) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { canAny } = useAuth();
  const count = useCountProblemDelivered();
  const rescheduled = useMarkProblemRescheduled();
  const { cancelDo, isPending: cancelling } = useDoCancelAction();
  const createCase = useMutation({
    mutationFn: () => createServiceCaseForIssue(p.id),
    onSuccess: (c) => {
      void invalidateDeliveryProblems(qc);
      void serviceNotify({ title: `Service case ${c.assr_no} opened`, body: 'The order is invoiced when the case is completed, or when Operation counts the delivery as done.' });
    },
    onError: writeFailed,
  });
  const doLabel = p.doNumber ?? 'this delivery';

  const countDelivered = async () => {
    if (!(await confirm(countDeliveredPrompt(p, doLabel)))) return;
    count.mutate({ id: p.id, note: null }, {
      onSuccess: (r) => {
        if (!p.holdsInvoice) return;
        void serviceNotify(r.invoiceNumber
          ? { title: `${doLabel} counted as delivered`, body: `Sales invoice ${r.invoiceNumber} is raised.` }
          : { title: `${doLabel} counted as delivered`, body: 'The order is invoiced when its last priced line is delivered.' });
      },
    });
  };

  const reschedule = async () => {
    if ((p.doStatus ?? '').toUpperCase() !== 'CANCELLED') {
      if (!p.doId) return;
      if (!(await cancelDo(p.doId, doLabel))) return;
    }
    rescheduled.mutate({ id: p.id, note: null }, {
      onSuccess: () => {
        void serviceNotify({ title: `${doLabel} rescheduled`, body: p.soDocNo ? `Open ${p.soDocNo} to make the new delivery order.` : 'Make the new delivery order from its sales order.' });
      },
    });
  };

  return {
    can: problemActions(p, canSettle, canAny(SERVICE_CASE_CREATE_PERMS)),
    busy: count.isPending || rescheduled.isPending || cancelling || createCase.isPending,
    openingCase: createCase.isPending,
    doLabel,
    countDelivered,
    openCase: () => createCase.mutate(),
    reschedule,
  };
}
