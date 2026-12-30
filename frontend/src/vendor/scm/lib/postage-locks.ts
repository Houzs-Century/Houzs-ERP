import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fmtDate } from '../../../../../shared/src/vendor/shared/format';
import { authedFetch } from './authed-fetch';
import { READY_KEY } from './courier-booking';
import { sos } from './postage-convert';
import { readyAddress } from './spx-parcels';

export type LockedItem = { itemCode: string; description: string | null; qty: number; held: number };
/** One SO whose stock is locked for postage, from `GET /delivery-orders-mfg/postage-locks` (backend postage-locks.ts). */
export type PostageLock = {
  soNumber: string; version: number; customerName: string | null; phone: string | null; lockedAt: string | null; lockedDays: number | null; overdue: boolean;
  stage: 'NO_REPLY' | 'TO_UPDATE' | 'CONFIRMED' | 'CONVERTED'; deliveryDate: string | null; firm: boolean; onHold: boolean; noProcessingDate: boolean; withLorry: boolean;
  draftParcels: string[]; items: LockedItem[];
};
type LocksAnswer = { locks: PostageLock[]; maxDays: number };

/** `?postage=locked` opens the "Stock locked" list of the Postage Planning tab. */
export const POSTAGE_VIEW_PARAM = 'postage';
export const LOCKED_VIEW = 'locked';
export const LOCKS_KEY = ['delivery-planning', 'postage-locks'] as const;
/** The most SOs one release may name (MOST_SOS in backend delivery-order-postage-convert.ts). */
export const MOST_RELEASED = 100;
const PATH = '/delivery-orders-mfg/postage-locks';

export const usePostageLocks = () => useQuery({ queryKey: LOCKS_KEY, queryFn: () => authedFetch<LocksAnswer>(PATH), staleTime: 30_000, refetchInterval: 60_000 });

export const overdueCount = (locks: readonly PostageLock[]): number => locks.filter((l) => l.overdue).length;
export const overdueTitle = (maxDays: number): string => `Locked for more than ${maxDays} days`;
export const locksSummary = (locks: readonly PostageLock[], maxDays: number): string => {
  const late = overdueCount(locks);
  return `${sos(locks.length)}${late > 0 ? `, ${late} locked for more than ${maxDays} days` : ''}`;
};
export const lockedForWords = (l: Pick<PostageLock, 'lockedDays'>): string =>
  (l.lockedDays === null ? 'Start not recorded' : l.lockedDays === 0 ? 'Today' : `${l.lockedDays} day${l.lockedDays === 1 ? '' : 's'}`);
export const sinceWords = (l: Pick<PostageLock, 'lockedAt'>): string | null => (l.lockedAt === null ? null : `since ${fmtDate(l.lockedAt)}`);
export const lockStage = (l: Pick<PostageLock, 'stage'>): { label: string; tone: 'grey' | 'green' | 'amber' | 'red' } =>
  (l.stage === 'NO_REPLY' ? { label: 'No reply', tone: 'grey' } : readyAddress({ addressStatus: l.stage === 'CONVERTED' ? null : l.stage }));
/** Why this item is not all there, or null when all of it is set aside for the SO. */
export const shortWords = (i: Pick<LockedItem, 'qty' | 'held'>): string | null => (i.held >= i.qty ? null : i.held === 0 ? 'none in stock' : `only ${i.held} in stock`);
/** Who else can get the stock now (backend `firm`). */
export const firmWords = (l: Pick<PostageLock, 'firm' | 'onHold' | 'noProcessingDate'>): string =>
  (l.onHold ? 'SO is on hold, so no stock is kept for it'
    : l.noProcessingDate ? 'SO has no Processing Date, so no stock is kept for it'
      : l.firm ? 'No other SO can take it' : 'An SO due earlier can still take it');

/** The locks a search keeps: SO, customer, phone or item. */
export function searchLocks(locks: readonly PostageLock[], search: string): PostageLock[] {
  const term = search.trim().toLowerCase();
  return locks.filter((l) => [l.soNumber, l.customerName, l.phone, ...l.items.flatMap((i) => [i.itemCode, i.description])].some((v) => (v ?? '').toLowerCase().includes(term)));
}

export const LORRY_WARNING = 'This SO still has a lorry delivery, so its stock may stay held.';
/** What the question says will happen, one line each. */
export const releaseWords = (n: number): string[] => (n === 1 ? [
  'The lock comes off and this SO goes back to "To post". No message is sent to the customer.',
  'The stock then goes by delivery date. An SO with a later delivery date does not get it. To give the stock away, change the delivery date of this SO to a later one.',
  'Your name and the time are saved in the SO history.',
] : [
  'The lock comes off and these SOs go back to "To post". No message is sent to the customers.',
  'The stock then goes by delivery date. An SO with a later delivery date does not get it. To give the stock away, change the delivery date of these SOs to a later one.',
  'Your name and the time are saved in the SO history.',
]);

/** Releases the SOs as staff saw them when the question opened. `onDone` runs when every SO went; SOs that stayed locked are in `refused`. */
export function useReleaseStock(asked: readonly PostageLock[], onDone: () => void) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<ReadonlyMap<string, string> | null>(null);
  const release = async () => {
    setBusy(true);
    setError(null);
    let left: ReadonlyMap<string, string> | null = null;
    try {
      const answer = await authedFetch<{ done: string[]; refused: Array<{ soNumber: string; message: string }> }>(`${PATH}/release`, {
        method: 'POST', body: JSON.stringify({ salesOrders: asked.map((l) => ({ soNumber: l.soNumber, version: l.version })) }),
      });
      left = new Map(answer.refused.map((r) => [r.soNumber, r.message]));
    } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.'); }
    for (const queryKey of [['delivery-planning'], READY_KEY, ['mfg-sales-order-detail'], ['mfg-sales-order-audit-log']]) void qc.invalidateQueries({ queryKey });
    setBusy(false);
    if (left?.size === 0) onDone(); else setRefused(left);
  };
  return { busy, error, refused, release };
}
