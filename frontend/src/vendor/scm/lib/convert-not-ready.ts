import type { AddressCheck } from './address-check';
import type { DeliverableSoLine } from './delivery-order-queries';

/** The Delivery Planning answer to "some lines have no stock set aside" (owner 2026-12-22). */
export type NotReadyChoice = 'ready_only' | 'all';

export type ConvertPickLine = Pick<DeliverableSoLine, 'soItemId' | 'docNo' | 'remaining' | 'itemCode' | 'notReady'>;

export type ConvertPick = { soItemId: string; qty: number };

const open = (l: ConvertPickLine): boolean => Boolean(l.soItemId) && l.remaining > 0;

/** The open lines that the server would refuse as Item Not Ready. */
export function notReadyLinesOf(lines: readonly ConvertPickLine[]): ConvertPickLine[] {
  return lines.filter((l) => open(l) && l.notReady != null);
}

/** Picks per Sales Order. `ready_only` leaves the not-ready lines on the order for a later DO. */
export function picksByDoc(lines: readonly ConvertPickLine[], choice: NotReadyChoice): Map<string, ConvertPick[]> {
  const out = new Map<string, ConvertPick[]>();
  for (const l of lines) {
    if (!open(l)) continue;
    if (choice === 'ready_only' && l.notReady != null) continue;
    const arr = out.get(l.docNo) ?? [];
    arr.push({ soItemId: l.soItemId, qty: l.remaining });
    out.set(l.docNo, arr);
  }
  return out;
}

/** Docs that had open lines but every one was left out as not ready. */
export function allNotReadyDocs(lines: readonly ConvertPickLine[], picks: ReadonlyMap<string, ConvertPick[]>): string[] {
  const withOpen = new Set(lines.filter(open).map((l) => l.docNo));
  return [...withOpen].filter((d) => !picks.has(d));
}

export type ConvertSummaryInput = {
  converted: Array<{ docNo: string; doNumber: string }>;
  skipped: Array<{ docNo: string; reason: 'already_delivered' | 'not_ready' }>;
  failed: Array<{ docNo: string; message: string }>;
  leftNotReady: ConvertPickLine[];
};

/** The notice after a Delivery Planning convert. */
export function convertSummary(res: ConvertSummaryInput): { title: string; body: string; tone: 'info' | 'error' } {
  const parts: string[] = [];
  const n = res.converted.length;
  if (n > 0) parts.push(`Transferred ${n} sales order${n === 1 ? '' : 's'} to Delivery Order (${res.converted.map((r) => r.doNumber).join(', ')}).`);
  const done = res.skipped.filter((s) => s.reason === 'already_delivered');
  if (done.length > 0) parts.push(`Skipped ${done.length} already fully delivered: ${done.map((r) => r.docNo).join(', ')}.`);
  const waiting = res.skipped.filter((s) => s.reason === 'not_ready');
  if (waiting.length > 0) parts.push(`No DO for ${waiting.length} with no ready items: ${waiting.map((r) => r.docNo).join(', ')}.`);
  if (res.leftNotReady.length > 0) {
    parts.push(`Left on the Sales Order for later (not ready): ${res.leftNotReady.map((l) => `${l.itemCode} (${l.docNo})`).join(', ')}.`);
  }
  if (res.failed.length > 0) parts.push(`Failed ${res.failed.length}: ${res.failed.map((r) => `${r.docNo} (${r.message})`).join('; ')}.`);
  return {
    title: n > 0 ? 'Transfer complete' : 'Nothing transferred',
    body: parts.join(' ') || 'No deliverable lines were found.',
    tone: res.failed.length > 0 ? 'error' : 'info',
  };
}

/** The convert body. A user who chose `all` already answered Item Not Ready, so the server does not ask per order.
 *  `address`: 'later' lists the order for its own answer (Delivery Planning, owner 2026-12-24), 'ask' asks at once,
 *  an AddressCheck is staff saying that the address it shows is correct: the server asks again when the order says something else by then. */
export function convertBody(picks: ConvertPick[], choice: NotReadyChoice | null, address: 'ask' | 'later' | AddressCheck): string {
  return JSON.stringify({
    picks,
    ...(choice === 'all' ? { confirmNotReady: true } : {}),
    ...(address === 'later' ? { addressCheck: 'later' } : {}),
    ...(typeof address === 'object' ? { confirmAddress: true, confirmedAddress: { address: address.address, postcode: address.postcode, city: address.city } } : {}),
  });
}
