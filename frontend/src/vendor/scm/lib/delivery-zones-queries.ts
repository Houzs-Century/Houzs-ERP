
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';


export type ZoneRuleRow = {
  id: string;
  zone: string;
  prefixStart: number;
  prefixEnd: number;
  label: string | null;
  isActive: boolean;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type ZoneMapResponse = {
  zones: ZoneRuleRow[];
  usingDefault: boolean;
  defaultMap: { zone: string; prefixStart: number; prefixEnd: number }[];
  knownZones: string[];
};

export type NewZoneRule = {
  zone: string;
  prefixStart: number;
  prefixEnd: number;
  label?: string | null;
  isActive?: boolean;
};

export type ZoneRulePatch = Partial<NewZoneRule> & { id: string };

const ZONES_KEY = ['delivery-zones'] as const;

export function useZoneMap() {
  return useQuery({
    queryKey: ZONES_KEY,
    queryFn: () => authedFetch<ZoneMapResponse>('/delivery-zones'),
    staleTime: 60_000,
  });
}

export function useCreateZoneRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: NewZoneRule) =>
      authedFetch<{ zone: ZoneRuleRow }>('/delivery-zones', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ZONES_KEY }),
  });
}

export function useUpdateZoneRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: ZoneRulePatch) =>
      authedFetch<{ zone: ZoneRuleRow }>(`/delivery-zones/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ZONES_KEY }),
  });
}

export function useDeleteZoneRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => authedFetch<{ ok: true }>(`/delivery-zones/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ZONES_KEY }),
  });
}


export type ProposeBody = {
  soDocNos: string[];
  depotWarehouseId?: string | null;
  startDate?: string;
  defaultMaxSets?: number;
  defaultMaxRevenueSen?: number;
};

export type PackedLorry = {
  lorryId: string;
  plate: string;
  sets: number;
  revenueSen: number;
  ceilingSets: number | null;
  ceilingRevenueSen: number | null;
  layer: 'SETS' | 'REVENUE' | 'BOTH';
  partial: boolean;
  overCeiling: boolean;
  orders: string[];
};

export type PackedDay = {
  date: string;
  group: string;
  lorries: PackedLorry[];
};

export type PackProposal = {
  ref: string;
  zone: string;
  group: string;
  deliveryDate: string;
  lorryId: string;
  plate: string;
  sets: number;
  revenueSen: number;
  debtorName: string | null;
};

export type ProposeResponse = {
  startDate: string;
  usingDefaultZoneMap: boolean;
  depotWarehouseId: string | null;
  lorryCount: number;
  capacityDefaults: { maxSets: number; maxRevenueSen: number };
  proposals: PackProposal[];
  days: PackedDay[];
  unassigned: { ref: string; zone: string | null; reason: string }[];
};

/** Fire the auto-propose. Not a query — the dispatcher triggers it explicitly
 *  (it reads the fleet + zone map + SO lines), so it is a mutation. */
export function useProposeDelivery() {
  return useMutation({
    mutationFn: (body: ProposeBody) =>
      authedFetch<ProposeResponse>('/delivery-zones/propose', { method: 'POST', body: JSON.stringify(body) }),
  });
}


/** `dayPlan` = plan `startDate` only, with the own lorries and crew still free that day and estimated roads. */
export type SequenceAssignBody = {
  soDocNos: string[];
  depotWarehouseId?: string | null;
  startDate?: string;
  departTime?: string;
  defaultMaxSets?: number;
  defaultMaxRevenueSen?: number;
  maxTripsPerLorryPerDay?: number;
};

export type SequenceAssignRequest = SequenceAssignBody & { dayPlan: boolean };

export type AssignedSequenceStop = {
  ref: string;
  order: number;
  travelMinutes: number;
  distanceMetres: number;
  arrivalTime: string | null;
  waitMinutes: number;
  startServiceTime: string | null;
  finishTime: string | null;
  serviceMinutes: number;
  earliestTime: string | null;
  latestTime: string | null;
  windowViolated: boolean;
  etaOffsetS: number;
  legDistanceM: number;
  legDurationS: number;
};

export type AssignedTripStop = {
  ref: string;
  debtorName: string | null;
  buildingType: string | null;
  address: string;
  serviceMinutes: number;
  earliestTime: string | null;
  latestTime: string | null;
};

/** `driverNote` = why no driver is suggested, on a day plan only. */
export type AssignedTrip = {
  key: string;
  date: string;
  group: string;
  lorryId: string;
  plate: string;
  driverId: string | null;
  driverName: string | null;
  driverNote?: string | null;
  helperId: string | null;
  helperName: string | null;
  sets: number;
  revenueSen: number;
  ceilingSets: number | null;
  ceilingRevenueSen: number | null;
  overCeiling: boolean;
  departTime: string;
  stops: AssignedTripStop[];
  sequence: {
    departTime: string | null;
    sequence: AssignedSequenceStop[];
    totalTravelMinutes: number;
    totalDistanceMetres: number;
    returnTime: string | null;
    windowViolations: number;
  } | null;
  routeReason: string | null;
  ungeocoded: string[];
};

/** A3: a group the own fleet could not cover that day — a 3PL-assign candidate. */
export type OverflowGroup = {
  key: string;
  date: string;
  group: string;
  orders: string[];
  sets: number;
  revenueSen: number;
  reason: string;
};

/** A3: a 3PL carrier the dispatcher can assign overflow to (an OUTSOURCE lorry). */
export type ThreePlCarrier = { id: string; plate: string; warehouseId: string | null };

/** A3: a driver withheld from the auto-pick because they are on leave. */
export type ExcludedDriver = { id: string; name: string | null; from: string; to: string; reason: string | null };

export type SequenceAssignResponse = {
  startDate: string;
  departTime: string;
  configured: boolean;
  usingDefaultZoneMap: boolean;
  depotWarehouseId: string | null;
  depot: { warehouseId: string | null; address: string; lat: number; lng: number } | null;
  lorryCount: number;
  dispatchableCount: number;
  trips: AssignedTrip[];
  excludedLorries: { id: string; plate: string; status: string }[];
  excludedDrivers: ExcludedDriver[];
  overflow: OverflowGroup[];
  carriers: ThreePlCarrier[];
  unassigned: { key: string | null; date: string | null; group: string | null; orders: string[]; reason: string }[];
};

/** The suggested lorries, crew and stop order for one day; writes nothing. While `paused` the plan on screen
 *  stays as it is, so saving a run does not re-plan between two stops. */
export function useDayPlan(date: string, depotWarehouseId: string | null, soDocNos: readonly string[], paused: boolean) {
  return useQuery({
    queryKey: ['delivery-day-locks', 'day-plan', date, depotWarehouseId, soDocNos.join(',')],
    enabled: soDocNos.length > 0 && depotWarehouseId != null && !paused,
    queryFn: () => authedFetch<SequenceAssignResponse>('/delivery-zones/sequence-assign', {
      method: 'POST', body: JSON.stringify({ soDocNos, depotWarehouseId, startDate: date, dayPlan: true } satisfies Omit<SequenceAssignRequest, 'soDocNos'> & { soDocNos: readonly string[] }),
    }),
    placeholderData: (prev) => (paused ? prev : undefined),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

/** Fire A2 sequence + assign for the picked orders. A mutation (it reads the
 *  fleet + Module-B status + geocodes + one Distance Matrix call per trip), so
 *  the dispatcher triggers it explicitly per locked day. */
export function useSequenceAssign() {
  return useMutation({
    mutationFn: (body: SequenceAssignRequest) =>
      authedFetch<SequenceAssignResponse>('/delivery-zones/sequence-assign', { method: 'POST', body: JSON.stringify(body) }),
  });
}

/** Reply of POST /delivery-zones/geoapify-plan (backend/src/scm/routes/delivery-zones.ts). */
export type GeoapifyPlanResponse =
  | { configured: false; ok: false }
  | { configured: true; ok: false; reason: string }
  | {
      configured: true;
      ok: true;
      lorries: { lorryId: string; refs: string[] }[];
      unrouted: string[];
      notPlanned: string[];
      ungeocoded: string[];
    };

/** Spends one of the day's Geoapify plans; writes no trip. */
export function useGeoapifyPlan() {
  return useMutation({
    mutationFn: (body: SequenceAssignBody) =>
      authedFetch<GeoapifyPlanResponse>('/delivery-zones/geoapify-plan', { method: 'POST', body: JSON.stringify(body) }),
  });
}


export type DayLock = {
  id: string;
  warehouseId: string | null;
  deliveryDate: string;
  notes: string | null;
  lockedBy: string | null;
  lockedAt: string | null;
};

export function useDayLocks(opts: { warehouseId?: string | null; from?: string; to?: string }) {
  const { warehouseId, from, to } = opts;
  return useQuery({
    queryKey: ['delivery-day-locks', warehouseId ?? null, from ?? null, to ?? null],
    queryFn: () => {
      const p = new URLSearchParams();
      if (warehouseId) p.set('warehouseId', warehouseId);
      if (from) p.set('from', from);
      if (to) p.set('to', to);
      const qs = p.toString();
      return authedFetch<{ locks: DayLock[] }>(`/delivery-zones/locks${qs ? `?${qs}` : ''}`).then((r) => r.locks);
    },
    staleTime: 30_000,
  });
}

export function useLockDay() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { deliveryDate: string; warehouseId?: string | null; notes?: string | null }) =>
      authedFetch<{ lock: DayLock }>('/delivery-zones/locks', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['delivery-day-locks'] }),
  });
}

export function useUnlockDay() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => authedFetch<{ ok: true }>(`/delivery-zones/locks/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['delivery-day-locks'] }),
  });
}


export type DriverLeaveRow = {
  id: string;
  driverId: string | null;
  helperId: string | null;
  startDate: string;
  endDate: string;
  reason: string | null;
  createdAt: string | null;
};

const DRIVER_LEAVE_KEY = ['driver-leave'] as const;
const refreshLeave = (qc: QueryClient) => Promise.all([qc.invalidateQueries({ queryKey: DRIVER_LEAVE_KEY }), qc.invalidateQueries({ queryKey: ['delivery-day-locks'] })]);

export function useDriverLeave() {
  return useQuery({
    queryKey: DRIVER_LEAVE_KEY,
    queryFn: () => authedFetch<{ leave: DriverLeaveRow[] }>('/driver-leave').then((r) => r.leave),
    staleTime: 30_000,
  });
}

export function useCreateDriverLeave() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { driverId?: string; helperId?: string; startDate: string; endDate: string; reason?: string | null }) =>
      authedFetch<{ leave: DriverLeaveRow }>('/driver-leave', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => refreshLeave(qc),
  });
}

export function useDeleteDriverLeave() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => authedFetch<{ ok: true }>(`/driver-leave/${id}`, { method: 'DELETE' }),
    onSuccess: () => refreshLeave(qc),
  });
}
