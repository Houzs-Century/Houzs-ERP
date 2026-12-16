import { doHasArrived } from '../../shared/do-shipped-states';

/** Card facts sent by GET /mfg-sales-orders on each row (backend lib/so-card-facts.ts). */
export type SoCardFacts = {
  goods_total: number;
  goods_ready: number;
  last_do: { number: string; status: string; dispatched_at: string | null; delivered_at: string | null } | null;
  last_do_cancelled: boolean;
  on_hold: boolean;
  hold_reason: string | null;
  message_status: string | null;
  cancel_requested: boolean;
  returned: boolean;
  service_only: boolean;
  service_lines: Array<{ item_code: string | null; done: boolean }>;
};

export type SoCardTone = 'green' | 'amber' | 'red' | 'teal' | 'grey';
export type SoCardLine = { text: string; tone: SoCardTone };
export type SoCardHeadline = SoCardLine & { doNumber: string | null };

const MYT_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Month/day of a date or timestamp, read in Malaysia time. Empty when there is none. */
export function soCardDay(value: string | null): string {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value.slice(5, 7)}/${value.slice(8, 10)}`;
  const t = Date.parse(value);
  if (Number.isNaN(t)) return '';
  const d = new Date(t + MYT_OFFSET_MS);
  return `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
}


/** The one status sentence of the card, or null when the card shows none (cancelled order, no facts yet). */
export function soCardHeadline(input: {
  status: string | null;
  facts: SoCardFacts | null;
  deliveredQty: number | null;
  deliveryDate: string | null;
  today: string;
}): SoCardHeadline | null {
  const { facts } = input;
  const st = (input.status ?? '').toUpperCase();
  if (!facts || st === 'CANCELLED') return null;
  const last = facts.last_do;
  const doNumber = last?.number ?? null;
  const line = (text: string, tone: SoCardTone): SoCardHeadline => ({ text, tone, doNumber });
  if (st === 'DRAFT') return line('Draft, not submitted', 'grey');
  if (st === 'CLOSED') return line('Closed, no more delivery', 'grey');
  if (facts.cancel_requested) return line('Cancel requested, waiting approval', 'red');
  if (facts.on_hold) return line(`On hold: ${(facts.hold_reason ?? '').trim() || 'no reason given'}`, 'red');
  if (facts.returned) return line('Returned after delivery', 'red');

  const total = facts.goods_total;
  const ready = facts.goods_ready;
  const delivered = Math.min(input.deliveredQty ?? 0, total);
  const due = (input.deliveryDate ?? '').slice(0, 10);
  const late = due !== '' && due <= input.today && (!last || last.status === 'DRAFT') && ready < total;
  const since = soCardDay(input.deliveryDate);

  if (last) {
    if (doHasArrived(last.status)) {
      return delivered >= total
        ? line(`Delivered ${soCardDay(last.delivered_at)}`.trim(), 'green')
        : line(`Delivered ${delivered} of ${total} items, ${total - delivered} to go`, 'amber');
    }
    if (last.status === 'IN_TRANSIT') return line(`On the way, ${delivered} of ${total} items`, 'teal');
    if (last.status === 'DISPATCHED') return line(`Loaded ${soCardDay(last.dispatched_at)}, not delivered yet`.replace('Loaded ,', 'Loaded,'), 'teal');
    if (last.status === 'LOADED') return line('DO confirmed, shipped', 'teal');
    return late
      ? line(since ? `DO draft, late since ${since}` : 'DO draft, late', 'red')
      : line('DO draft, not loaded yet', 'teal');
  }

  const suffix = facts.last_do_cancelled ? ' (last DO cancelled)' : '';
  if (st === 'CONFIRMED' && !input.deliveryDate) return line('Not ordered from supplier yet', 'grey');
  if (total > 0 && ready >= total) return line('Ready, pending schedule', 'amber');
  if (late) return line(`Late, goods not in (${ready} of ${total})${suffix}`, 'red');
  if (ready > 0) return line(`Pending stock in (${ready} of ${total})`, 'amber');
  return line(`Waiting for goods${suffix}`, 'grey');
}

const OTHER_MESSAGE: Partial<Record<string, SoCardLine>> = {
  'To Send Driver Info': { text: 'Driver info not sent yet', tone: 'amber' },
  'To Send Collect Balance': { text: 'Balance reminder not sent yet', tone: 'amber' },
  'To Send Postage': { text: 'Postage details not sent yet', tone: 'amber' },
  'Done Balance Collection': { text: 'Balance reminder sent', tone: 'grey' },
  'Done Postage': { text: 'Postage details sent', tone: 'grey' },
  'Done Amend': { text: 'Amended date sent', tone: 'grey' },
  'Done Delivered': { text: 'Delivered message sent', tone: 'green' },
  'Done Shipout': { text: 'Shipped out', tone: 'grey' },
  'Pending Delivery (EM)': { text: 'Pending delivery (East Malaysia)', tone: 'amber' },
};

/** The customer-message line for a Delivery Planning message status; null only when the order has no status. */
export function soCardCustomerMessage(status: string | null): SoCardLine | null {
  const m = (status ?? '').trim();
  if (!m) return null;
  const remind = m.match(/^To Remind Customer Reply \((\d)\)$/);
  if (remind) return { text: `No reply yet, reminder ${remind[1]} due`, tone: 'amber' };
  const reminded = m.match(/^Done Remind \((\d)\)$/);
  if (reminded) return { text: `No reply yet, reminded ${reminded[1]}x`, tone: 'amber' };
  if (/^Pending Customer Reply/.test(m)) return { text: 'Waiting for reply', tone: 'amber' };
  if (m === 'To Send Delivery Date') return { text: 'Delivery date not sent yet', tone: 'amber' };
  if (m === 'Done Send') return { text: 'Delivery date sent', tone: 'grey' };
  if (m === 'Done Scheduling') return { text: 'Delivery date confirmed', tone: 'green' };
  if (m === 'Customer Confirm Shipment') return { text: 'Shipment confirmed', tone: 'green' };
  if (m === 'Done Driver Information') return { text: 'Driver info sent', tone: 'green' };
  if (/Reschedul|Postpone/.test(m)) return { text: 'Reschedule pending', tone: 'amber' };
  if (/^Not Sent|^Invalid Data|^CTM MIA/.test(m)) return { text: "Can't reach", tone: 'red' };
  const fixed = OTHER_MESSAGE[m];
  return fixed ?? { text: m, tone: 'grey' };
}

export type SoCardServiceKind = 'Transport' | 'Disposal' | 'Storage' | 'Repair' | 'Lift / carry' | 'Other';

const serviceKind = (code: string | null): SoCardServiceKind => {
  const c = code ?? '';
  if (/DISPOSE/i.test(c)) return 'Disposal';
  if (/TRANS|DELIVERY|RC-TRP/i.test(c)) return 'Transport';
  if (/STORAGE/i.test(c)) return 'Storage';
  if (/^RC-/i.test(c)) return 'Repair';
  if (/LIFT/i.test(c)) return 'Lift / carry';
  return 'Other';
};

/** Service kinds of a service-only order, in first-seen order, and whether every service line is done. */
export function soCardService(facts: SoCardFacts | null): { kinds: SoCardServiceKind[]; allDone: boolean } | null {
  if (!facts || !facts.service_only || facts.service_lines.length === 0) return null;
  const kinds: SoCardServiceKind[] = [];
  for (const l of facts.service_lines) {
    const k = serviceKind(l.item_code);
    if (!kinds.includes(k)) kinds.push(k);
  }
  return { kinds, allDone: facts.service_lines.every((l) => l.done) };
}

export type SoCardPayment =
  | { kind: 'unpaid' }
  | { kind: 'paid' }
  | { kind: 'partial'; ratio: number; paidSen: number; totalSen: number };

/** How the card shows payment, or null when it shows nothing (draft, cancelled, zero total). */
export function soCardPayment(status: string | null, totalSen: number, paidSen: number): SoCardPayment | null {
  const st = (status ?? '').toUpperCase();
  if (st === 'DRAFT' || st === 'CANCELLED' || totalSen <= 0) return null;
  if (paidSen >= totalSen) return { kind: 'paid' };
  if (paidSen <= 0) return { kind: 'unpaid' };
  return { kind: 'partial', ratio: paidSen / totalSen, paidSen, totalSen };
}

/** The Delivery Planning tag of the card: "Pending schedule" while the order sits in that planning state. */
export function soCardPlanningTag(status: string | null, planningState: string | null, headlineText: string | null): string | null {
  const s = (status ?? '').toLowerCase();
  if (s === 'draft' || s === 'cancelled') return null;
  if ((headlineText ?? '').toLowerCase().includes('pending schedule')) return null;
  return (planningState ?? '').toUpperCase() === 'PENDING_SCHEDULE' ? 'Pending schedule' : null;
}
