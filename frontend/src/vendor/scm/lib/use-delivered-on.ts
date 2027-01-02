import { useState } from 'react';
import { fmtDate } from '@2990s/shared';
import { todayMyt } from './dates';
import type { DeliveredOnBox, DoProblemFlowView } from './delivery-problem-queries';

/** The day a delivery was delivered, as the office gives it with Delivered (owner 2027-01-02).
 *  `box` null = this person is not asked. `waiting` = the box is not read yet, so the press
 *  waits. `error` = why the day cannot be sent, in words. `send` = what goes with the press;
 *  null = no day, the server takes today. */
export type DeliveredOn = {
  box: DeliveredOnBox | null;
  waiting: boolean;
  day: string;
  setDay: (iso: string) => void;
  error: string | null;
  send: string | null;
};

/** Why this day cannot be sent; null when it can. The server checks it again. */
export function deliveredOnError(day: string, box: DeliveredOnBox): string | null {
  if (!day) return 'Pick the day it was delivered.';
  if (day <= box.max && (!box.min || day >= box.min)) return null;
  return box.min ? `Pick a day from ${fmtDate(box.min)} to ${fmtDate(box.max)}.` : `Pick a day up to ${fmtDate(box.max)}.`;
}

/** What the day does, under the box. */
export function deliveredOnNote(day: string, box: DeliveredOnBox): { warn: boolean; text: string } {
  if (box.invoiceFrom && day && day < box.invoiceFrom) {
    return { warn: true, text: `No sales invoice follows by itself for a delivery before ${fmtDate(box.invoiceFrom)}. Ask Finance to raise it.` };
  }
  return { warn: false, text: `The day the customer got the goods.${box.invoiceFrom ? ' The sales invoice is dated by it.' : ''}` };
}

/** One "Delivered on" box, desktop panel and phone. `flowQ` null = this person is
 *  not asked: the driver, or a delivery already delivered. A read that failed
 *  asks for the day, so that today is never taken unseen. */
export function useDeliveredOn(flowQ: { data: DoProblemFlowView | undefined; isError: boolean } | null): DeliveredOn {
  const [typed, setDay] = useState<string | null>(null);
  const unread = flowQ !== null && !flowQ.data;
  const box = flowQ?.data?.deliveredOn ?? (unread && flowQ.isError ? { day: null, min: null, max: todayMyt(), invoiceFrom: null } : null);
  const day = typed ?? box?.day ?? '';
  return { box, waiting: unread && !flowQ.isError, day, setDay, error: box ? deliveredOnError(day, box) : null, send: box ? day : null };
}
