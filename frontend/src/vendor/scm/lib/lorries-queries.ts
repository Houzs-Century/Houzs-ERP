
import { FLEET_DAY_ROOM_KEY } from './fleet-day-queries';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { authedFetch, API_URL, humanApiError } from './authed-fetch';
import { todayMY } from '../../../../../shared/src/vendor/shared/format';
import type { LorryStop } from '../../../../../shared/src/vendor/scm/lib/gps-stops';
import { readAuthToken } from '../../../lib/authToken';
import { companyHeader } from '../../../lib/activeCompany';
import { prepareImageForUpload } from '../../../lib/imagePipeline';
import {
  consumeCorrelated,
  correlateError,
  correlatedFetch,
  requestIdFromResponse,
} from '../../../lib/requestCorrelation';
import { writeFailed } from './mutation-error';
import { LOAD_ONCE } from './lorry-road-track';

export const LORRY_TYPES = [
  'LORRY_10FT', 'LORRY_14FT', 'LORRY_17FT', 'LORRY_21FT', 'VAN', 'OUTSOURCE', 'OTHER',
] as const;
export type LorryType = (typeof LORRY_TYPES)[number];

export const LORRY_TYPE_LABEL: Record<LorryType, string> = {
  LORRY_10FT: '10ft Lorry',
  LORRY_14FT: '14ft Lorry',
  LORRY_17FT: '17ft Lorry',
  LORRY_21FT: '21ft Lorry',
  VAN: 'Van',
  OUTSOURCE: 'Outsource',
  OTHER: 'Other',
};

export type LorryRow = {
  id: string;
  plate: string;
  type: LorryType;
  is_internal?: boolean;
  isInternal?: boolean;
  warehouse_id?: string | null;
  warehouseId?: string | null;
  capacity_m3?: number | string | null;
  capacityM3?: number | string | null;
  capacity_kg?: number | string | null;
  capacityKg?: number | string | null;
  active: boolean;
  notes: string | null;
  created_at: string;
  model?: string | null;
  purchase_date?: string | null;
  purchase_price_sen?: number | null;
  cost_per_km_sen?: number | null;
  purchase_invoice_key?: string | null;
  purchase_invoice_name?: string | null;
  purchase_invoice_mime?: string | null;
  purchase_invoice_size?: number | null;
  road_tax_expiry?: string | null;
  insurance_expiry?: string | null;
  puspakom_expiry?: string | null;
  max_sets?: number | null;
  max_stops?: number | null;
  max_revenue_sen?: number | null;
  capacity_layer?: CapacityLayer | null;
  length_ft?: number | string | null;
  width_ft?: number | string | null;
  height_ft?: number | string | null;
  threepl_company_id?: string | null;
  threeplCompanyId?: string | null;
  warehouse_ids?: string[] | null;
  usual_driver_id?: string | null;
  usual_helper_id?: string | null;
};

export const CAPACITY_LAYERS = ['SETS', 'REVENUE', 'BOTH'] as const;
export type CapacityLayer = (typeof CAPACITY_LAYERS)[number];
export const CAPACITY_LAYER_LABEL: Record<CapacityLayer, string> = {
  SETS: 'Sets only',
  REVENUE: 'Revenue only',
  BOTH: 'Sets + Revenue',
};

export type NewLorry = {
  plate: string;
  type: LorryType;
  isInternal?: boolean;
  warehouseId?: string | null;
  warehouseIds?: string[];
  capacityM3?: number | null;
  capacityKg?: number | null;
  notes?: string;
  active?: boolean;
  model?: string | null;
  purchaseDate?: string | null;
  manufactureDate?: string | null;
  registrationDate?: string | null;
  inServiceDate?: string | null;
  purchasePriceSen?: number | null;
  costPerKmSen?: number | null;
  roadTaxExpiry?: string | null;
  insuranceExpiry?: string | null;
  puspakomExpiry?: string | null;
  maxSets?: number | null;
  maxStops?: number | null;
  maxRevenueSen?: number | null;
  capacityLayer?: CapacityLayer;
  lengthFt?: number | null;
  widthFt?: number | null;
  heightFt?: number | null;
  threeplCompanyId?: string | null;
  homeWarehouseId?: string | null;
  usualDriverId?: string | null;
  usualHelperId?: string | null;
};

export type FleetFilter = 'all' | 'internal' | 'outsourced';

export function useLorries(opts?: { includeInactive?: boolean; fleet?: FleetFilter; enabled?: boolean }) {
  const fleet = opts?.fleet ?? 'all';
  return useQuery({
    queryKey: ['lorries', opts?.includeInactive ?? false, fleet],
    queryFn: () => {
      const params = new URLSearchParams();
      if (opts?.includeInactive) params.set('active', 'false');
      if (fleet !== 'all') params.set('fleet', fleet);
      const qs = params.toString();
      return authedFetch<{ lorries: LorryRow[] }>(
        `/lorries${qs ? `?${qs}` : ''}`,
      ).then((r) => r.lorries);
    },
    enabled: opts?.enabled ?? true,
    staleTime: 60_000,
  });
}

export function useCreateLorry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: NewLorry) =>
      authedFetch<{ lorry: LorryRow }>(`/lorries`, {
        method: 'POST', body: JSON.stringify(body),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lorries'] }),
  });
}

export function useUpdateLorry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: Partial<NewLorry> & { id: string }) =>
      authedFetch<{ lorry: LorryRow }>(`/lorries/${id}`, {
        method: 'PATCH', body: JSON.stringify(body),
      }),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['lorries'] }), qc.invalidateQueries({ queryKey: ['lorry-capacity'] }), qc.invalidateQueries({ queryKey: FLEET_DAY_ROOM_KEY })]),
  });
}


export type LorryServiceRecord = {
  id: string;
  lorry_id: string;
  service_date: string;
  description: string;
  workshop: string | null;
  cost_sen: number;
  odometer_km: number | null;
  invoice_key: string | null;
  invoice_name: string | null;
  invoice_mime: string | null;
  invoice_size: number | null;
  next_service_date: string | null;
  next_service_km: number | null;
  notes: string | null;
  created_at: string;
  created_by: number | null;
};

export type NewLorryServiceRecord = {
  lorryId: string;
  serviceDate: string;
  description: string;
  workshop?: string | null;
  costSen?: number | null;
  odometerKm?: number | null;
  nextServiceDate?: string | null;
  nextServiceKm?: number | null;
  notes?: string | null;
};

/** Delete a lorry that never worked; the server refuses one with history (409). */
export function useDeleteLorry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => authedFetch<{ ok: true }>(`/lorries/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lorries'] }),
  });
}

export type NewServiceRecord = { serviceDate: string; description: string; workshop: string | null; costSen: number; odometerKm: number | null; nextServiceDate: string | null; nextServiceKm: number | null; notes: string | null };

export function useCreateLorryServiceRecord(lorryId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: NewServiceRecord) =>
      authedFetch<{ record: LorryServiceRecord }>(`/lorry-service-records`, { method: 'POST', body: JSON.stringify({ lorryId, ...body }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lorry-service-records', lorryId] }),
  });
}

export function useLorryServiceRecords(lorryId: string | null) {
  return useQuery({
    queryKey: ['lorry-service-records', lorryId],
    enabled: !!lorryId,
    queryFn: () =>
      authedFetch<{ records: LorryServiceRecord[] }>(
        `/lorry-service-records?lorryId=${encodeURIComponent(lorryId!)}`,
      ).then((r) => r.records),
    staleTime: 60_000,
  });
}

export function useUpdateLorryServiceRecord(lorryId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: Partial<Omit<NewLorryServiceRecord, 'lorryId'>> & { id: string }) =>
      authedFetch<{ record: LorryServiceRecord }>(`/lorry-service-records/${id}`, {
        method: 'PATCH', body: JSON.stringify(body),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lorry-service-records', lorryId] }),
    onError: writeFailed,
  });
}

export function useDeleteLorryServiceRecord(lorryId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      authedFetch<{ ok: true }>(`/lorry-service-records/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lorry-service-records', lorryId] }),
  });
}

/** The record's invoice as a blob object URL, for `window.open` / `<a href>`.
 *
 *  A correlated raw-body fetch rather than authedFetch: that helper JSON-parses its response
 *  and this endpoint streams bytes. Mirrors slip.ts's fetchSlipAsObjectUrl —
 *  the established shape for an authed binary in this tree — and reuses
 *  authed-fetch's exported API_URL rather than declaring a fourth copy of it.
 *
 *  The endpoint is behind auth (an invoice is a financial document), which is
 *  why this cannot be a plain <a href> the way the product-photo proxy can.
 *  The object URL is not revoked, matching slip.ts's accepted trade-off for
 *  view-then-navigate callers. */
export async function fetchServiceInvoiceUrl(recordId: string): Promise<{ url: string; contentType: string }> {
  const token = readAuthToken();
  if (!token) throw new Error('Your session has expired — please sign in again.');
  const res = await correlatedFetch(`${API_URL}/lorry-service-records/${encodeURIComponent(recordId)}/invoice`, {
    headers: {
      authorization: `Bearer ${token}`,
      ...companyHeader(),
    },
  });
  if (!res.ok) throw correlateError(
    new Error(humanApiError(res.status, await res.text().catch(() => ''))),
    requestIdFromResponse(res),
  );
  const contentType = res.headers.get('content-type') ?? 'application/octet-stream';
  return consumeCorrelated(res, async () => ({
    url: URL.createObjectURL(await res.blob()),
    contentType,
  }));
}

/** Upload / replace a record's invoice. FormData on purpose: authedFetch only
 *  stamps `content-type: application/json` for string bodies, so the multipart
 *  boundary survives (authed-fetch.ts:161). Do not set content-type here. */
export function useUploadServiceInvoice(lorryId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, file }: { id: string; file: File }) => {
      const prepared = await prepareImageForUpload(file, { wantThumb: false });
      const fd = new FormData();
      fd.append('file', prepared.file);
      return authedFetch<{ record: LorryServiceRecord }>(
        `/lorry-service-records/${id}/invoice`, { method: 'PUT', body: fd },
      );
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lorry-service-records', lorryId] }),
  });
}

export type LorryPosition = {
  lorry_id: string;
  plate: string;
  lat: number;
  lng: number;
  speed_kmh: number | null;
  heading: number | null;
  ignition: boolean | null;
  street: string | null;
  recorded_at: string;
  received_at: string;
  stops: LorryStop[];
};

export type LorryKmCost = {
  lorry_id: string;
  plate: string;
  km: number;
  cost_per_km_sen: number | null;
  cost_sen: number | null;
};

export function useLorryKmCost() {
  return useQuery({
    queryKey: ['lorries', 'km-cost', 'today'],
    queryFn: () => authedFetch<{ lorries: LorryKmCost[] }>('/lorries/km-cost').then((r) => r.lorries),
    refetchInterval: 5 * 60_000,
  });
}

export function useLorryPositions(enabled: boolean) {
  return useQuery({
    queryKey: ['lorries', 'positions', 'latest'],
    enabled,
    queryFn: () => authedFetch<{ positions: Array<Omit<LorryPosition, 'stops'> & { stops?: LorryStop[] }> }>('/lorries/positions/latest')
      .then((r) => r.positions.map((p) => ({ ...p, stops: p.stops ?? [] }))),
    refetchInterval: 30_000,
  });
}

/** Lorry ids whose tracker last reported the engine off; a lorry with no tracker is never in it. PURE. */
export function engineOffIds(positions: ReadonlyArray<Pick<LorryPosition, 'lorry_id' | 'ignition'>>): Set<string> {
  return new Set(positions.filter((p) => p.ignition === false).map((p) => p.lorry_id));
}

/** The engine-off set for lorry cards, from the latest positions (shared query, polled every minute). */
export function useEngineOffIds(): Set<string> {
  const positions = useLorryPositions(true);
  return useMemo(() => engineOffIds(positions.data ?? []), [positions.data]);
}

export type LorryTrack = {
  date: string;
  km: number;
  fixes: Array<{ lat: number; lng: number; recorded_at: string; speed_kmh: number | null; street: string | null; ignition: boolean | null }>;
  drops: Array<{ kind: 'do' | 'job'; ref: string; label: string; lat: number | null; lng: number | null; at: string; stopId: string | null }>;
  dropsError: string | null;
};

const lorryTrackQuery = (lorryId: string, date: string) => ({
  queryKey: ['lorries', 'track', lorryId, date],
  queryFn: () => authedFetch<LorryTrack>(`/lorries/${encodeURIComponent(lorryId)}/track?date=${date}`),
  enabled: !!lorryId,
});

export function useLorryTrack(lorryId: string, date: string) {
  return useQuery({ ...lorryTrackQuery(lorryId, date), refetchInterval: date === todayMY() ? 5 * 60_000 : (false as const) });
}

export function lorryTrackOnceQuery(lorryId: string, date: string) {
  return { ...lorryTrackQuery(lorryId, date), ...LOAD_ONCE };
}

export function useLorryTrackOnce(lorryId: string, date: string) {
  return useQuery(lorryTrackOnceQuery(lorryId, date));
}

/** Km per lorry per Malaysia day (GET /lorries/km-daily); null = no fixes that day. odoKm: by the iTrack odometer, null = no readings. */
export type LorryKmDaily = { days: string[]; lorries: Array<{ id: string; plate: string; km: Array<number | null>; odoKm: Array<number | null> }> };

export function useLorryKmDaily(from: string, to: string) {
  return useQuery({
    queryKey: ['lorries', 'km-daily', from, to],
    queryFn: () => authedFetch<LorryKmDaily>(`/lorries/km-daily?from=${from}&to=${to}`),
  });
}

/** GPS km per lorry-day for each whole month (one km-daily read per month, up to today); undefined while loading or on a failure. */
export function useLorryKmMonths(months: readonly string[]): { byMonth: Record<string, LorryKmDaily | undefined>; loading: boolean; failed: boolean } {
  const today = todayMY();
  const shown = months.filter((m) => `${m}-01` <= today);
  const results = useQueries({
    queries: shown.map((m) => {
      const [y, mo] = m.split('-').map(Number) as [number, number];
      const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
      const to = last < today ? last : today;
      return { queryKey: ['lorries', 'km-daily', `${m}-01`, to], queryFn: () => authedFetch<LorryKmDaily>(`/lorries/km-daily?from=${m}-01&to=${to}`), staleTime: 10 * 60_000 };
    }),
  });
  return {
    byMonth: Object.fromEntries(shown.map((m, i) => [m, results[i]?.data])),
    loading: results.some((r) => r.isLoading),
    failed: results.some((r) => r.isError),
  };
}
