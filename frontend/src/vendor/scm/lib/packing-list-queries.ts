
import { useQuery } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';

export type PackingItem = {
  line_no: number;
  item_code: string;
  description: string | null;
  qty: number;
  rack: string | null;
  rack_locked: boolean;
  po: string | null;
  po_locked: boolean;
  worked_out: boolean;
  item_group: string | null;
  variants: Record<string, unknown> | null;
  description2: string | null;
  so_line_no: number | null;
};

export type PackingStop = {
  stop_no: number;
  stop_type: string | null;
  customer_name: string | null;
  address: string | null;
  do_id: string | null;
  do_number: string | null;
  do_status: string | null;
  do_missing: boolean;
  so_doc_no: string | null;
  phone: string | null;
  time_range: string | null;
  company_code: string | null;
  company_label: string | null;
  units: number;
  items: PackingItem[];
};

export type PackingListRow = {
  trip_id: string;
  trip_no: string | null;
  trip_date: string | null;
  trip_status: string | null;
  lorry_plate: string | null;
  driver_name: string | null;
  driver_phone: string | null;
  helper_1_name: string | null;
  helper_2_name: string | null;
  warehouse_name: string | null;
  stop_count: number;
  do_count: number;
  units: number;
  m3_milli: number | null;
  stops: PackingStop[];
  source: 'trip' | 'crew';
};

/** Owner 2026-12-01: the Delivery Orders module (and its phone card) is `company`, the active
 *  company's DOs only; Last Mile Delivery is `tms`, every granted company on one sheet. */
export type PackingScope = 'company' | 'tms';

export type PackingListsResponse = {
  date: string;
  lists: PackingListRow[];
};

/** The request path, exported so it can be asserted without a React tree. */
export function packingListsPath(date: string, warehouseId: string | null, scope: PackingScope): string {
  const p = new URLSearchParams();
  p.set('date', date);
  if (warehouseId) p.set('warehouseId', warehouseId);
  p.set('scope', scope);
  return `/trips/packing?${p.toString()}`;
}

/** One day's packing lists. Disabled until a date is set, like useFleetDay. */
export function usePackingLists(opts: { date: string | null; warehouseId: string | null; scope: PackingScope }) {
  const { date, warehouseId, scope } = opts;
  return useQuery({
    queryKey: ['packing-lists', date ?? '', warehouseId ?? '', scope],
    queryFn: () => authedFetch<PackingListsResponse>(packingListsPath(date as string, warehouseId, scope)),
    enabled: !!date,
    staleTime: 30_000,
  });
}

export type PackingRegionDo = {
  do_id: string;
  do_number: string | null;
  do_status: string | null;
  so_doc_no: string | null;
  customer_name: string | null;
  address: string | null;
  phone: string | null;
  time_range: string | null;
  debtor_code: string | null;
  m3_milli: number | null;
  lorry_plate: string | null;
  driver_name: string | null;
  driver_phone: string | null;
  helper_1_name: string | null;
  helper_2_name: string | null;
  trip_no: string | null;
  trip_stop_no: number | null;
  state: string | null;
  country: string | null;
  company_code: string | null;
  company_label: string | null;
  units: number;
  items: PackingItem[];
};

export type PackingRegionRow = {
  region: string;
  label: string;
  do_count: number;
  customer_count: number;
  units: number;
  lorry_plates: string[];
  not_arranged: number;
  dos: PackingRegionDo[];
};

export type PackingRegionsResponse = {
  date: string;
  unassigned_only: boolean;
  regions: PackingRegionRow[];
};

export function packingRegionsPath(date: string, unassignedOnly: boolean, scope: PackingScope): string {
  const p = new URLSearchParams();
  p.set('date', date);
  p.set('unassignedOnly', unassignedOnly ? '1' : '0');
  p.set('scope', scope);
  return `/trips/packing-regions?${p.toString()}`;
}

/** One day's DOs by Delivery Planning region, lorry or not. */
export function usePackingRegions(opts: { date: string | null; unassignedOnly: boolean; enabled: boolean; scope: PackingScope }) {
  const { date, unassignedOnly, enabled, scope } = opts;
  return useQuery({
    queryKey: ['packing-regions', date ?? '', unassignedOnly, scope],
    queryFn: () => authedFetch<PackingRegionsResponse>(packingRegionsPath(date as string, unassignedOnly, scope)),
    enabled: enabled && !!date,
    staleTime: 30_000,
  });
}

/** The most delivery orders one packing list QR covers (backend LORRY_DAY_MAX_DOS). */
export const PACKING_QR_MAX_DOS = 60;

/** One lorry's or region's packing list scan times for a day (owner 2026-11-28):
 *  prepared = first scan of the sheet QR, loaded = second scan. */
export type PackingScanStatus = {
  kind: 'lorry' | 'region';
  key: string;
  prepared_at: string | null;
  loaded_at: string | null;
  parts_total: number;
  parts_prepared: number;
  parts_loaded: number;
};

/** "1 of 2 parts" while a sheet printed in parts is only partly scanned, else null.
 *  Before any part is scanned, `expectedParts` (from the DO count) says how many there are. */
export function scanPartsLine(
  times: PackingScanStatus | null,
  what: 'prepared' | 'loaded',
  expectedParts: number,
): string | null {
  const total = times?.parts_total ?? expectedParts;
  if (total <= 1) return null;
  const done = (what === 'loaded' ? times?.parts_loaded : times?.parts_prepared) ?? 0;
  return `${done} of ${total} parts`;
}

export type PackingScanStatusResponse = { date: string; sheets: PackingScanStatus[] };

export function packingScanStatusPath(date: string): string {
  return `/trips/packing-scan-status?${new URLSearchParams({ date }).toString()}`;
}

/** The day's scan times, polled every 30 s so a scan at the lorry shows in the office. */
export function usePackingScanStatus(date: string | null) {
  return useQuery({
    queryKey: ['packing-scan-status', date ?? ''],
    queryFn: () => authedFetch<PackingScanStatusResponse>(packingScanStatusPath(date as string)),
    enabled: !!date,
    refetchInterval: 30_000,
    staleTime: 15_000,
  });
}

/** The server's plate key: letters and digits only, uppercased (backend plate-normalize.ts). */
export function packingPlateKey(plate: string | null | undefined): string {
  return String(plate ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

/** The scan times for one lorry (by plate) or one region (by region key), or null. */
export function packingScanTimesFor(
  sheets: readonly PackingScanStatus[] | undefined,
  kind: 'lorry' | 'region',
  key: string | null,
): PackingScanStatus | null {
  const want = kind === 'lorry' ? packingPlateKey(key) : String(key ?? '').trim();
  if (!want || !sheets) return null;
  return sheets.find((s) => s.kind === kind && s.key === want) ?? null;
}

/** A lorry's scan times, filled from its region's sheet where the lorry's own sheet has none:
 *  the region is the parent of its lorries (owner 2026-12-10, option A). */
export function lorryScanTimesWithRegion(
  sheets: readonly PackingScanStatus[] | undefined,
  plate: string | null,
  regions: readonly PackingRegionRow[],
): PackingScanStatus | null {
  const own = packingScanTimesFor(sheets, 'lorry', plate);
  const key = packingPlateKey(plate);
  const region = key ? regions.find((r) => r.lorry_plates.some((p) => packingPlateKey(p) === key)) : undefined;
  const parent = region ? packingScanTimesFor(sheets, 'region', region.region) : null;
  if (!parent) return own;
  if (!own) return { ...parent, kind: 'lorry', key };
  return {
    ...own,
    prepared_at: own.prepared_at ?? parent.prepared_at,
    loaded_at: own.loaded_at ?? parent.loaded_at,
  };
}
