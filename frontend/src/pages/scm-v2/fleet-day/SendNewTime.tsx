import { DRIVER_BLOCK_HINT, SKIP_LABEL, doIdsOfRows, statusNotMovedNote } from '../../../vendor/scm/components/SendDeliveryMessageModal';
import { useSendDeliveryMessages, type PlanningOrder } from '../../../vendor/scm/lib/delivery-planning-queries';
import { planDriverInfoGroup } from '../../../vendor/scm/lib/driver-info-send';
import { mytClock } from '../../../vendor/scm/lib/delivery-stop-status';
import { failedWriteTail } from '../../../vendor/scm/lib/authed-fetch';
import { todayMY } from '../../../../../shared/src/vendor/shared/format';

/** One customer's new time, sent as the Driver Info WhatsApp. Nothing goes out until the button is pressed. */
export function SendNewTime({ order, customer, date, time, atMin }: { order: PlanningOrder; customer: string; date: string; time: string; atMin: number }) {
  const send = useSendDeliveryMessages();
  const { payload, block } = planDriverInfoGroup([order], time);
  if (block || !payload) return <p className="text-[12px] text-ink-secondary">Cannot send: {DRIVER_BLOCK_HINT[block ?? 'no_time']}</p>;

  const today = todayMY();
  if (date < today || (date === today && atMin <= mytClock(new Date()).nowMinutes)) return <p className="text-[12px] text-ink-secondary">Cannot send: that time has already passed.</p>;

  const res = send.data;
  const refused = res?.failed[0]?.error ?? (res?.skipped[0] ? SKIP_LABEL[res.skipped[0].reason] ?? res.skipped[0].reason : null);
  const unsure = send.error != null && failedWriteTail(send.error, '') !== ' ';
  const sent = (res?.sent.length ?? 0) > 0;
  const press = () => send.mutate({ docNos: [order.so_doc_no], doIds: doIdsOfRows([order]), kind: 'driver_info', routeChangeDate: date, driverInfo: payload });

  return (
    <div className="space-y-1.5">
      <p className="text-[12px] text-ink-secondary">
        Sends the Driver Info WhatsApp: {date}, time {payload.deliveryTime}, {[payload.driverName, payload.driverContact, payload.driverIc, payload.carPlate].filter(Boolean).join(', ')}. The order&apos;s delivery message status becomes Done Driver Information.
      </p>
      <button
        type="button"
        aria-label={`Send WhatsApp to ${customer}`}
        disabled={send.isPending || sent || unsure}
        onClick={press}
        className="w-full rounded-md border border-border px-3 min-h-11 text-[12px] font-semibold text-primary hover:bg-surface-2 disabled:opacity-60 sm:min-h-0 sm:w-auto sm:py-1"
      >
        {sent ? 'Sent' : send.isPending ? 'Sending…' : 'Send WhatsApp'}
      </button>
      <div aria-live="polite" className="text-[12px]">
        {unsure && <p className="text-err">It may have been sent. Check Houzs Connect before sending again.</p>}
        {!unsure && (send.error?.message ?? refused) && <p className="text-err">Not sent: {send.error?.message ?? refused}</p>}
        {statusNotMovedNote(res?.statusNotMoved) && <p className="text-ink-secondary">{statusNotMovedNote(res?.statusNotMoved)}</p>}
      </div>
    </div>
  );
}
