import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import { authedFetch } from './authed-fetch';
import { READY_KEY } from './courier-booking';
import { serviceConfirm } from './dialog-service';
import { addressAmendment, addressNote, addressPatch, emptyParts, storedOf, type ConvertAddress, type ConvertSo } from './postage-convert';
import { useUpdateMfgSalesOrderHeader } from './sales-order-queries';
import type { SoAmendmentHeaderChanges } from './so-amendment-header';
import { useCreateAmendment } from './so-amendment-queries';

/** The customer's answer to Postage Confirm (backend postage-customer-reply.ts). */
export type CustomerReply = { at: string; event: 'postage_confirm' | 'postage_amend'; words: string; problem: string | null; amendmentId: string | null };
/** One SO in the panel, from `GET /delivery-orders-mfg/postage-address`. */
export type UpdateSo = Omit<ConvertSo, 'items' | 'problem'> & { reply: CustomerReply | null; openDos: string[] };
export type UpdateAddress = ConvertAddress & { name: string; phone: string };

export const UPDATE_ADDRESS = 'Update address';
export const UPDATE_SAVE = 'Save and mark address confirmed';
/** PURE. The heading over why staff must look. An address sent to Logistic is good, but waits for the approval. */
export const replyHeading = (reply: CustomerReply | null): string => (reply?.amendmentId ? 'The address from WhatsApp is not used yet.' : 'The address from WhatsApp cannot be used.');
export const UPDATE_SENT = 'What the customer sent in WhatsApp';
export const updateTitle = (soNumber: string): string => `Update delivery address - ${soNumber}`;
const HINT = "Used only when the customer's own reply cannot be used. Saving updates the delivery address on the SO and marks it confirmed, so the SO moves to Address confirmed.";
const HINT_PARCEL = "Used only when the customer's own reply cannot be used. Saving keeps the address for the parcel and marks it confirmed, so the SO moves to Address confirmed.";
const WAITING = 'The corrected address was sent to Logistic for approval (SO Amendments). Open this panel again after it is approved.';
const PATH = '/delivery-orders-mfg/postage-address';
const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong. Please try again.');

/** PURE. The DOs that keep the old address, or null. */
export const madeAlready = (so: Pick<UpdateSo, 'openDos'>): string | null => (so.openDos.length === 0 ? null
  : `${so.openDos.join(', ')} ${so.openDos.length === 1 ? 'was' : 'were'} made with the address before this reply. Saving here does not change ${so.openDos.length === 1 ? 'it' : 'them'}: correct the address on the DO too, or cancel its SPX order first.`);

const FULL = { items: [], problem: null };
const startOf = (so: UpdateSo): UpdateAddress => ({ ...storedOf(so), name: so.customerName ?? '', phone: so.phone ?? '' });
function whoChanged(so: UpdateSo, typed: UpdateAddress): { debtorName?: string; phone?: string } {
  const was = startOf(so);
  return {
    ...(typed.name.trim() === was.name.trim() ? {} : { debtorName: typed.name.trim() }),
    ...(typed.phone.trim() === was.phone.trim() ? {} : { phone: typed.phone.trim() }),
  };
}

/** PURE. What a save writes, or null when staff changed nothing. `header`: on the SO. `amendment`: the same as an SO amendment. `parcel`: for the parcel only. */
export function updateChanges(so: UpdateSo, typed: UpdateAddress): { header: Record<string, unknown>; amendment: SoAmendmentHeaderChanges; parcel: Record<string, unknown> } | null {
  const address = addressPatch({ ...so, ...FULL }, typed);
  const who = whoChanged(so, typed);
  if (address === null && Object.keys(who).length === 0) return null;
  const { address1, address2, city, postcode, state } = typed;
  return {
    header: { version: so.version, ...address, ...who },
    amendment: { ...(address === null ? {} : addressAmendment({ ...so, ...FULL }, typed)), ...who },
    parcel: { address1, address2, city, postcode, state, ...(who.debtorName ? { name: who.debtorName } : {}), ...(who.phone ? { phone: who.phone } : {}) },
  };
}

/** The Update delivery address panel of one SO marked "Address to update", desktop and phone. `onDone` runs when it is confirmed. */
export function useAddressUpdate(soNumber: string, onDone: () => void) {
  const qc = useQueryClient();
  const saveHeader = useUpdateMfgSalesOrderHeader();
  const amend = useCreateAmendment();
  const [typed, setTyped] = useState<UpdateAddress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const check = useQuery({
    queryKey: ['postage-address', soNumber],
    queryFn: () => authedFetch<{ salesOrder: UpdateSo }>(`${PATH}?soNumber=${encodeURIComponent(soNumber)}`).then((r) => r.salesOrder),
    gcTime: 0, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: retryUnlessClientError,
  });
  const so = check.data ?? null;
  const at = so && (typed ?? startOf(so));
  const changes = so && at ? updateChanges(so, at) : null;
  const problem = !so || !at ? null : so.refusal
    ?? (at.name.trim() === '' || at.phone.trim() === '' ? 'Fill in the recipient name and phone first.' : null) ?? emptyParts({ ...so, ...FULL }, at);

  const write = async (now: UpdateSo): Promise<string | null> => {
    if (changes && !now.parcelOnly) {
      if (now.byAmendment) {
        const sent = await amend.mutateAsync({ docNo: soNumber, reason: 'Address corrected after the customer replied', lines: [], headerChanges: changes.amendment });
        if (sent.autoApplied === 0) return WAITING;
      } else await saveHeader.mutateAsync({ docNo: soNumber, ...changes.header });
    }
    await authedFetch(PATH, { method: 'POST', body: JSON.stringify({ soNumber, replyAt: now.reply?.at ?? null, ...(changes && now.parcelOnly ? { address: changes.parcel } : {}) }) });
    return null;
  };

  const save = async () => {
    if (!so || problem) return;
    if (!changes && !await serviceConfirm({ title: 'The address was not changed', body: 'The parcel will use the address shown here. Mark it confirmed?', confirmLabel: 'Mark confirmed' })) return;
    setBusy(true);
    setError(null);
    let failed: string | null;
    try { failed = await write(so); } catch (e) { failed = reasonOf(e); }
    void qc.invalidateQueries({ queryKey: ['delivery-planning'] });
    void qc.invalidateQueries({ queryKey: READY_KEY });
    setBusy(false);
    if (failed === null) { onDone(); return; }
    setError(failed);
    void check.refetch();
  };

  return {
    so, at, problem, error, busy, save, changed: changes !== null,
    note: so && addressNote({ ...so, ...FULL }), hint: so?.parcelOnly ? HINT_PARCEL : HINT,
    loadError: check.isError ? check.error.message : null, retry: () => void check.refetch(),
    edit: (to: Partial<UpdateAddress>) => { if (at) setTyped({ ...at, ...to }); },
  };
}
