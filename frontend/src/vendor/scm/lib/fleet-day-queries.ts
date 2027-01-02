import { useQuery } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import type { HistoryRow } from './fleet-day-cards';

import type { FleetDayRoom } from '../../../../../shared/src/lib/fleet-day/lorry-room';
import type { FleetDayResponse } from '../../../../../shared/src/lib/fleet-day/types';

export type { FleetDayWarehouse, FleetDayStop, FleetDayTrip, FleetDayResponse } from '../../../../../shared/src/lib/fleet-day/types';

/** The Last Mile History tab (phase 3c): delivered drops whose delivery day is
 *  in [from,to]. Disabled until both ends are set. */
export function useDeliveryHistory(from: string | null, to: string | null) {
  return useQuery({
    queryKey: ['fleet-history', from ?? '', to ?? ''],
    queryFn: () => authedFetch<{ rows: HistoryRow[] }>(
      `/trips/history?from=${encodeURIComponent(from ?? '')}&to=${encodeURIComponent(to ?? '')}`,
    ).then((r) => r.rows),
    enabled: !!from && !!to,
    staleTime: 60_000,
  });
}

/** Fetch a whole day's fleet. `date` is required (YYYY-MM-DD); `warehouseId`
 *  narrows to one depot. Disabled until a date is set. */
export function useFleetDay(opts: { date: string | null; warehouseId?: string | null }) {
  const { date, warehouseId } = opts;
  return useQuery({
    queryKey: ['fleet-day', date ?? '', warehouseId ?? ''],
    queryFn: () => {
      const p = new URLSearchParams();
      if (date) p.set('date', date);
      if (warehouseId) p.set('warehouseId', warehouseId);
      return authedFetch<FleetDayResponse>(`/trips/day?${p.toString()}`);
    },
    enabled: !!date,
    staleTime: 30_000,
  });
}

export const FLEET_DAY_ROOM_KEY = ['fleet-day-room'] as const;

/** Each lorry's sets and stops that day against its limits. */
export function useFleetDayRoom(date: string) {
  return useQuery({
    queryKey: [...FLEET_DAY_ROOM_KEY, date],
    queryFn: () => authedFetch<FleetDayRoom>(`/fleet-day/room?date=${encodeURIComponent(date)}`),
    staleTime: 60_000,
  });
}
