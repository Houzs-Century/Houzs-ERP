import { SKIP_LABEL, doIdsOfRows, statusNotMovedNote } from '../../../vendor/scm/components/SendDeliveryMessageModal';
import { useSendDeliveryMessages, type PlanningOrder } from '../../../vendor/scm/lib/delivery-planning-queries';
import { planDriverInfoGroup, type DriverGroupBlock } from '../../../vendor/scm/lib/driver-info-send';

const BLOCK_TEXT: Record<Exclude<DriverGroupBlock, null>, string> = {
  no_driver: 'no driver on this order',
  not_linked: 'the driver is typed in, not picked from the driver list',
  no_contact: 'the driver has no phone number',
  no_time: 'no new time',
};

/** One customer's new time, sent as the Driver Info WhatsApp. Nothing goes out until the button is pressed. */
export function SendNewTime({ order, customer, time }: { order: PlanningOrder; customer: string; time: string }) {
  const send = useSendDeliveryMessages();
  const { payload, block } = planDriverInfoGroup([order], time);
  if (block || !payload) return <p className="text-[12px] text-ink-secondary">Cannot send: {BLOCK_TEXT[block ?? 'no_time']}.</p>;

  const res = send.data;
  const refused = res?.failed[0]?.error ?? (res?.skipped[0] ? SKIP_LABEL[res.skipped[0].reason] ?? res.skipped[0].reason : null);
  const failure = send.error?.message ?? refused;
  const sent = (res?.sent.length ?? 0) > 0;
  const press = () => send.mutate({ docNos: [order.so_doc_no], doIds: doIdsOfRows([order]), kind: 'driver_info', routeChange: true, driverInfo: payload });

  return (
    <div className="space-y-1.5">
      <p className="text-[12px] text-ink-secondary">
        Sends the Driver Info WhatsApp: delivery date, time {payload.deliveryTime}, {[payload.driverName, payload.driverContact, payload.carPlate].filter(Boolean).join(', ')}.
      </p>
      <button
        type="button"
        aria-label={`Send WhatsApp to ${customer}`}
        disabled={send.isPending || sent}
        onClick={press}
        className="w-full rounded-md border border-border px-3 min-h-11 text-[12px] font-semibold text-primary hover:bg-surface-2 disabled:opacity-60 sm:min-h-0 sm:w-auto sm:py-1"
      >
        {sent ? 'Sent' : send.isPending ? 'Sending…' : 'Send WhatsApp'}
      </button>
      <div aria-live="polite" className="text-[12px]">
        {failure && <p className="text-err">Not sent: {failure}</p>}
        {statusNotMovedNote(res?.statusNotMoved) && <p className="text-ink-secondary">{statusNotMovedNote(res?.statusNotMoved)}</p>}
      </div>
    </div>
  );
}
