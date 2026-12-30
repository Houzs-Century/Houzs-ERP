import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import { authedFetch } from './authed-fetch';
import { READY_KEY } from './courier-booking';
import { serviceConfirm } from './dialog-service';
import { writeFailedAs } from './mutation-error';
import { useUpdateMfgSalesOrderHeader } from './sales-order-queries';
import type { SoAmendmentHeaderChanges } from './so-amendment-header';
import { useCreateAmendment } from './so-amendment-queries';
import type { ReadyLine } from './spx-parcels';

/** One SO in the panel, from `GET /delivery-orders-mfg/postage-convert`. */
export type ConvertSo = {
  soNumber: string; customerName: string | null; phone: string | null; version: number; items: Array<Pick<ReadyLine, 'itemCode' | 'description' | 'qty'>>;
  address1: string | null; address2: string | null; city: string | null; state: string | null; postcode: string | null;
  refusal: string | null; problem: string | null; addressLocked: string | null; parcelOnly: boolean; byAmendment: boolean; foldedLines: boolean;
};
export type ConvertAddress = { address1: string; address2: string; city: string; postcode: string; state: string };
type Answer = { done: string[]; refused: Array<{ soNumber: string; message: string }> };

/** The most SOs one request may name (backend delivery-order-postage-convert.ts). */
export const MOST_CONVERTED = 100;
export const CONVERT_HINT = 'Stock is kept for the SO from 5 days before its delivery date, the same as after a customer is messaged.';

const PATH = '/delivery-orders-mfg/postage-convert';
export const sos = (n: number): string => `${n} SO${n === 1 ? '' : 's'}`;
const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong. Please try again.');
export const storedOf = (s: Omit<ConvertSo, 'items' | 'problem'>): ConvertAddress => ({ address1: s.address1 ?? '', address2: s.address2 ?? '', city: s.city ?? '', postcode: s.postcode ?? '', state: s.state ?? '' });
const post = (path: string, soNumbers: readonly string[], addresses: Record<string, ConvertAddress>) =>
  authedFetch<Answer>(path, { method: 'POST', body: JSON.stringify({ soNumbers, ...(Object.keys(addresses).length > 0 ? { addresses } : {}) }) });

/** PURE. The SO header fields a corrected address writes, or null when nothing changed. Lines 3 and 4 are inside line 2. */
export function addressPatch(so: ConvertSo, typed: ConvertAddress): Record<string, unknown> | null {
  const stored = storedOf(so);
  if ((Object.keys(stored) as Array<keyof ConvertAddress>).every((k) => stored[k].trim() === typed[k].trim())) return null;
  return {
    version: so.version, address1: typed.address1.trim(), address2: typed.address2.trim(), address3: '', address4: '',
    city: typed.city.trim(), postcode: typed.postcode.trim(), customerState: typed.state.trim(),
  };
}

/** PURE. The same correction as an SO amendment: only the fields that change, and lines 2 to 4 together when line 2 shows them all. */
export function addressAmendment(so: ConvertSo, typed: ConvertAddress): SoAmendmentHeaderChanges {
  const stored = storedOf(so);
  const fields: Array<[keyof SoAmendmentHeaderChanges, keyof ConvertAddress]> = [['address1', 'address1'], ['address2', 'address2'], ['city', 'city'], ['postcode', 'postcode'], ['customerState', 'state']];
  const out: SoAmendmentHeaderChanges = so.foldedLines ? { address2: typed.address2.trim() || null, address3: null, address4: null } : {};
  for (const [key, from] of fields) if (stored[from].trim() !== typed[from].trim()) out[key] = typed[from].trim() || null;
  return out;
}

const MUST_HAVE: ReadonlyArray<[keyof ConvertAddress, string]> = [['address1', 'Address Line 1'], ['state', 'State'], ['city', 'City'], ['postcode', 'Postcode']];

/** PURE. What is empty in an address staff changed, so it is not saved; null when it is complete or was not changed. */
export function emptyParts(so: ConvertSo, typed: ConvertAddress): string | null {
  const empty = addressPatch(so, typed) === null ? [] : MUST_HAVE.filter(([key]) => typed[key].trim() === '').map(([, label]) => label);
  return empty.length === 0 ? null : `Fill in ${empty.join(', ')} first.`;
}

export const CONVERT_GONE = 'not in Postage Planning any more, or an SO of a salesperson you cannot see.';
const BY_AMENDMENT = 'This SO is locked, so a corrected address goes in as an SO amendment. It applies at once if you may approve Logistic amendments. If not, convert the SO after it is approved.';
const PARCEL_ONLY = 'This SO already has a DO or an invoice. A corrected address is used for the parcel only: the SO and its other DOs keep their address.';
export const ADDRESS_HINT = 'The address is taken from the SO. Check it and correct it here if needed: the correction is saved on the SO, or for the parcel only when the SO already has a DO or an invoice.';

/** PURE. Where a corrected address of this SO goes, or why it cannot be corrected; null when it is simply saved on the SO. */
export const addressNote = (so: ConvertSo): string | null => so.addressLocked ?? (so.parcelOnly ? PARCEL_ONLY : so.byAmendment ? BY_AMENDMENT : null);
const WAITING = 'The corrected address was sent to Logistic for approval (SO Amendments). Convert the SO after it is approved.';

/** What the amber box of the panel says about how many SOs will go. */
export const convertWords = (going: number, held: number): string => (going === 0
  ? 'None of these SOs can be converted now. The reason is on each one.'
  : `${sos(going)} will go to Courier Shipment, ready to create the SPX order, marked "Not confirmed by customer".${held > 0 ? ` ${sos(held)} cannot go now and will stay here.` : ''}`);
export const convertButton = (going: number): string => `Convert ${sos(going)}`;

/**
 * The Convert to postage panel. A corrected address is saved on the SO first, by the SO's own save, and an SO whose address
 * was refused is not converted. An SO with a DO or invoice keeps its address: the correction goes with the conversion, for the parcel. `onDone` runs when every SO went; the ones that stayed keep the panel open with the reason.
 */
export function useConvertPanel(asked: readonly string[], onDone: () => void) {
  const qc = useQueryClient();
  const saveHeader = useUpdateMfgSalesOrderHeader();
  const amend = useCreateAmendment();
  const [numbers, setNumbers] = useState(asked);
  const [typed, setTyped] = useState<ReadonlyMap<string, ConvertAddress>>(new Map());
  const [failed, setFailed] = useState<ReadonlyMap<string, string>>(new Map());
  const [converted, setConverted] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const check = useQuery({
    queryKey: ['postage-convert', numbers],
    queryFn: () => authedFetch<{ salesOrders: ConvertSo[] }>(`${PATH}?soNumbers=${encodeURIComponent(numbers.join(','))}`).then((r) => r.salesOrders),
    gcTime: 0, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: retryUnlessClientError,
  });
  const list = check.data ?? [];
  const gone = check.data ? numbers.filter((n) => !list.some((s) => s.soNumber === n)) : [];
  const addressOf = (s: ConvertSo): ConvertAddress => typed.get(s.soNumber) ?? storedOf(s);
  const patchOf = (s: ConvertSo) => addressPatch(s, addressOf(s));
  const going = list.filter((s) => s.refusal === null && emptyParts(s, addressOf(s)) === null && (s.problem === null || patchOf(s) !== null));
  const whyNot = (s: ConvertSo): string | null => s.refusal ?? emptyParts(s, addressOf(s)) ?? failed.get(s.soNumber) ?? s.problem;

  const edit = (s: ConvertSo, to: Partial<ConvertAddress>) =>
    setTyped((was) => new Map(was).set(s.soNumber, { ...(was.get(s.soNumber) ?? storedOf(s)), ...to }));

  const convert = async () => {
    setBusy(true);
    setError(null);
    const refused = new Map<string, string>();
    const saved = new Set<string>();
    const forParcel: Record<string, ConvertAddress> = {};
    for (const s of going) {
      const patch = patchOf(s);
      if (!patch) continue;
      if (s.parcelOnly) { forParcel[s.soNumber] = addressOf(s); continue; }
      try {
        if (s.byAmendment) {
          const sent = await amend.mutateAsync({ docNo: s.soNumber, reason: 'Address corrected in Convert to postage', lines: [], headerChanges: addressAmendment(s, addressOf(s)) });
          if (sent.autoApplied === 0) refused.set(s.soNumber, WAITING);
        } else await saveHeader.mutateAsync({ docNo: s.soNumber, ...patch });
        saved.add(s.soNumber);
      } catch (e) { refused.set(s.soNumber, `The address was not saved, so the SO was not converted. ${reasonOf(e)}`); }
    }
    let done: string[] = [];
    try {
      const toSend = going.map((s) => s.soNumber).filter((n) => !refused.has(n));
      if (toSend.length > 0) {
        const answer = await post(PATH, toSend, forParcel);
        done = answer.done;
        for (const r of answer.refused) refused.set(r.soNumber, r.message);
      }
    } catch (e) { setError(reasonOf(e)); }
    void qc.invalidateQueries({ queryKey: ['delivery-planning'] });
    void qc.invalidateQueries({ queryKey: READY_KEY });
    const left = numbers.filter((n) => !done.includes(n));
    setBusy(false);
    if (left.length === 0) { onDone(); return; }
    setConverted((n) => n + done.length);
    setTyped((was) => new Map([...was].filter(([n]) => left.includes(n) && !saved.has(n))));
    setFailed(refused);
    if (done.length > 0) setNumbers(left); else await check.refetch();
  };

  return {
    list, gone, going: going.length, held: numbers.length - going.length, converted, error, busy, whyNot,
    loading: check.isPending || check.isFetching, loadError: check.isError ? check.error.message : null, retry: () => void check.refetch(),
    addressOf, edit, convert, changed: typed.size > 0,
  };
}
export type ConvertPanel = ReturnType<typeof useConvertPanel>;

export const MOVE_BACK = 'Move back to Postage Planning';

/** Undo of Convert to postage, from "Address confirmed". `moving`: the SO being moved now. */
export function useMoveBack() {
  const qc = useQueryClient();
  const [moving, setMoving] = useState<string | null>(null);
  const moveBack = async (soNumber: string) => {
    if (!await serviceConfirm({ title: `Move ${soNumber} back to Postage Planning?`, body: 'It leaves this list and can be converted again later.', confirmLabel: 'Move back' })) return;
    setMoving(soNumber);
    try {
      const message = (await post(`${PATH}/undo`, [soNumber], {})).refused[0]?.message;
      if (message) writeFailedAs('The SO was not moved back')(new Error(message));
    } catch (e) { writeFailedAs('The SO was not moved back')(e); }
    setMoving(null);
    void qc.invalidateQueries({ queryKey: READY_KEY });
    void qc.invalidateQueries({ queryKey: ['delivery-planning'] });
  };
  return { moveBack, moving };
}
