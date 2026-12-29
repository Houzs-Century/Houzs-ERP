import { useCallback, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fmtDateTime } from '../../../../../shared/src/vendor/shared/format';
import { getActiveCompanyId } from '../../../lib/activeCompany';
import { tms } from '../../../lib/tmsClient';
import { authedFetch } from './authed-fetch';
import { mayHaveGoneThrough } from './courier-booking';
import { COURIER_PARCELS_KEY, parcelPlace, type Parcel, type ParcelTone } from './courier-parcels';

/** The words of `contracts/tms.openapi.json` in the TMS repository, `GET /parcels/to-pack` and `POST /parcels/scan`. */
export type PackingWarehouse = { id: string; code: string; name: string };
export type ParcelToPack = Pick<Parcel, 'doId' | 'doNumber' | 'soNumbers' | 'parcelNo' | 'parcelCount' | 'customerName' | 'courier' | 'trackingNo' | 'status' | 'statusLabel' | 'statusAt' | 'pickupSlot'> & {
  items: Array<{ name: string; quantity: number }> | null;
  warehouseId: string | null;
  packedAt: string | null;
  packedByUserId: number | null;
  whatsapp: { status: 'SENT' | 'FAILED'; sentAt: string | null } | null;
};
export type ParcelsToPack = { warehouses: PackingWarehouse[] | null; toPack: ParcelToPack[]; packed: ParcelToPack[] };
export type ScanOutcome = 'PACKED' | 'ALREADY_PACKED' | 'CANCELLED' | 'CANCEL_ASKED' | 'COLLECTED' | 'NOT_FOUND';
export type ScanResult = {
  result: ScanOutcome;
  message: string;
  parcel: ParcelToPack | null;
  otherWarehouse: { id: string; code: string | null; name: string | null } | null;
  whatsapp: { message: string; sentText: string | null } | null;
};

const BADGES: Record<Exclude<ScanOutcome, 'COLLECTED'>, { text: string; tone: ParcelTone }> = {
  PACKED: { text: 'Packed', tone: 'green' },
  ALREADY_PACKED: { text: 'Already packed', tone: 'amber' },
  CANCELLED: { text: 'Cancelled', tone: 'red' },
  CANCEL_ASKED: { text: 'Cancel not confirmed', tone: 'red' },
  NOT_FOUND: { text: 'Not found', tone: 'red' },
};

/** The coloured word above a scan's answer. A collected parcel shows the status it has now. */
export const scanBadge = ({ result, parcel }: Pick<ScanResult, 'result' | 'parcel'>): { text: string; tone: ParcelTone } =>
  result === 'COLLECTED' ? { text: parcel?.statusLabel ?? 'Collected', tone: 'grey' } : BADGES[result];

export const itemsText = (items: ParcelToPack['items']): string | null =>
  (items && items.length > 0 ? items.map((i) => `${i.name} x${i.quantity}`).join(', ') : null);

/** What is in a parcel and which one of its SO it is: "Cushion cover x2 - Parcel 1 of 2". */
export const packingLine = (p: ParcelToPack): string => [itemsText(p.items), parcelPlace(p)].filter(Boolean).join(' - ');
export const documentsLine = (p: ParcelToPack): string => [p.doNumber, ...p.soNumbers].join(' - ');
export const leftWords = (left: number): string => `${left.toLocaleString('en-MY')} left to pack`;
/** "09:43" today, "2026/12/28 09:43" on another day: a packed parcel can wait for days. */
export const timeOf = (at: string): string => {
  const today = `${fmtDateTime(new Date()).split(' ')[0]} `;
  const said = fmtDateTime(at);
  return said.startsWith(today) ? said.slice(today.length) : said;
};

const SAFE_TO_SCAN_AGAIN = 'No answer arrived. Scan it again: a parcel is packed only once.';
export const scanFailedWords = (e: unknown): string => {
  if (mayHaveGoneThrough(e)) return SAFE_TO_SCAN_AGAIN;
  return e instanceof Error ? e.message : SAFE_TO_SCAN_AGAIN;
};

const warehouseKey = (): string => `houzs.awbScanWarehouse.${getActiveCompanyId() ?? 0}`;

function rememberedWarehouse(): PackingWarehouse | null {
  try {
    const saved = JSON.parse(localStorage.getItem(warehouseKey()) ?? 'null') as Partial<PackingWarehouse> | null;
    return saved?.id && saved.code && saved.name ? { id: saved.id, code: saved.code, name: saved.name } : null;
  } catch {
    return null;
  }
}

/** The warehouse this person works in. The phone remembers it for each company. */
export function usePackingWarehouse() {
  const [warehouse, setWarehouse] = useState(rememberedWarehouse);
  const pick = useCallback((next: PackingWarehouse | null) => {
    setWarehouse(next);
    try {
      if (next) localStorage.setItem(warehouseKey(), JSON.stringify(next));
      else localStorage.removeItem(warehouseKey());
    } catch {
      return;
    }
  }, []);
  return { warehouse, pick };
}

const TO_PACK_KEY = ['parcels-to-pack'] as const;

/** What is left to pack in a warehouse. New orders come in all day, so it asks again every minute. */
export const useParcelsToPack = (warehouseId: string | null) => useQuery({
  queryKey: [...TO_PACK_KEY, getActiveCompanyId(), warehouseId],
  queryFn: ({ signal }) => tms.get<ParcelsToPack>(warehouseId === null ? '/parcels/to-pack' : `/parcels/to-pack?warehouseId=${encodeURIComponent(warehouseId)}`, { signal }),
  refetchInterval: 60_000,
});

/** Who packed these parcels. The TMS knows only user ids. Without an answer the page shows the time alone. */
export function usePackerNames(ids: ReadonlyArray<number | null | undefined>): ReadonlyMap<number, string> {
  const wanted = [...new Set(ids.filter((id): id is number => id != null))].sort((a, b) => a - b);
  const { data } = useQuery({
    queryKey: ['parcel-packers', getActiveCompanyId(), wanted],
    queryFn: () => authedFetch<{ names: Array<{ id: number; name: string }> }>(`/delivery-orders-mfg/parcel-packers?ids=${wanted.join(',')}`),
    enabled: wanted.length > 0,
    staleTime: 10 * 60_000,
    retry: false,
    placeholderData: (was) => was,
  });
  return new Map(data?.names.map((n) => [n.id, n.name]));
}

export type Scanned = { code: string; answer: ScanResult | null; problem: string | null };

/** Sends scans one after another, in the order they were made, and keeps the answer of the last one. A label the camera still sees
 * while it waits for its answer, or after it was packed, is not a new scan. */
export function useAwbScan(warehouseId: string | null, onWarehouseGone: () => void) {
  const client = useQueryClient();
  const [last, setLast] = useState<Scanned | null>(null);
  const waiting = useRef(new Set<string>());
  const send = useMutation({
    scope: { id: 'awb-scan' },
    mutationFn: (scan: { trackingNo: string; warehouseId: string }) => tms.post<ScanResult>('/parcels/scan', scan, { idempotencyKey: null }),
    onSuccess: (answer, { trackingNo }) => setLast({ code: trackingNo, answer, problem: null }),
    onError: (e, { trackingNo }) => {
      setLast({ code: trackingNo, answer: null, problem: scanFailedWords(e) });
      if ((e as { code?: unknown }).code === 'warehouse_not_found') onWarehouseGone();
    },
    onSettled: (_answer, _error, { trackingNo }) => {
      waiting.current.delete(trackingNo);
      void client.invalidateQueries({ queryKey: TO_PACK_KEY });
      void client.invalidateQueries({ queryKey: COURIER_PARCELS_KEY });
    },
  });
  const scan = (value: string) => {
    const trackingNo = value.trim().toUpperCase();
    if (trackingNo === '' || warehouseId === null) return;
    waiting.current.add(trackingNo);
    send.mutate({ trackingNo, warehouseId });
  };
  return {
    last,
    sending: send.isPending,
    scan,
    fromCamera: (value: string) => {
      const code = value.trim().toUpperCase();
      const justPacked = last?.answer?.result === 'PACKED' && last.code === code;
      if (!justPacked && !waiting.current.has(code)) scan(value);
    },
  };
}
