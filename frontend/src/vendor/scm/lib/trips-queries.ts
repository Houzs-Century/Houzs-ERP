
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { writeFailedAs } from './mutation-error';

export type TripStatus = 'PLANNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

export type TripRow = {
  id: string;
  trip_no: string;
  trip_date: string | null;
  lorry_id: string | null;
  driver_id: string | null;
  warehouse_id: string | null;
  trip_type: string | null;
  status: TripStatus | string;
  is_outsourced: boolean | null;
  total_distance_km: number | string | null;
  notes: string | null;
  company_code?: string | null;
};

export type TripStop = {
  id: string;
  trip_id: string;
  stop_no: number;
  stop_type: string;
  customer_name: string | null;
  address: string | null;
  revenue_sen: number;
  leg_distance_m: number | null;
  leg_duration_s: number | null;
  eta_offset_s: number | null;
  route_optimised_at: string | null;
};

export function useTrips(opts: { from?: string; to?: string; status?: string } = {}) {
  const { from, to, status } = opts;
  return useQuery({
    queryKey: ['scm-trips', from ?? '', to ?? '', status ?? ''],
    queryFn: () => {
      const p = new URLSearchParams();
      if (from) p.set('from', from);
      if (to) p.set('to', to);
      if (status && status !== 'ALL') p.set('status', status);
      const qs = p.toString();
      return authedFetch<{ trips: TripRow[] }>(`/trips${qs ? `?${qs}` : ''}`);
    },
    staleTime: 30_000,
  });
}

export function useTrip(id: string | null) {
  return useQuery({
    queryKey: ['scm-trip', id ?? ''],
    queryFn: () => authedFetch<{ trip: TripRow; stops: TripStop[] }>(`/trips/${id}`),
    enabled: !!id,
    staleTime: 15_000,
  });
}

export type OptimizeResult = {
  configured: boolean;
  ok: boolean;
  reason?: string;
  applied: boolean;
  totalDistanceMetres: number;
  totalDurationSeconds: number;
  stops: Array<{ ref: string; order: number; etaSecondsFromDepart: number }>;
};

export function useOptimizeTripRoute() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, apply }: { id: string; apply: boolean }) =>
      authedFetch<OptimizeResult>(`/trips/${id}/optimize-route${apply ? '?apply=true' : ''}`, {
        method: 'POST',
        body: JSON.stringify({}),
      }),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ['scm-trip', v.id] });
      qc.invalidateQueries({ queryKey: ['scm-trips'] });
    },
  });
}

/* ── Trip crew update (Last Mile "Propose crew", owner 2026-08-08) ─────────────
   Labels the crew/vehicle onto an EXISTING trip via the long-standing
   PATCH /trips/:id (it has accepted lorryId / driverId / helper1Id / helper2Id
   since the TMS port — this is its first UI caller). The trip row is what the
   day map's crew line, the run-sheet and the per-assignee row scope read.
   NOTE: scm.trips carries ONE driver seat by schema; the second driver of a
   two-driver run lives on the DO crew record (delivery_order_crew.driver_2_id,
   written via useAssignDoCrew) — the two writes travel together in the page. */
export function useUpdateTrip() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: {
      id: string;
      lorryId?: string | null;
      driverId?: string | null;
      helper1Id?: string | null;
      helper2Id?: string | null;
      tripDate?: string | null;
      warehouseId?: string | null;
      notes?: string | null;
      plannedDepartAt?: string | null;
    }) =>
      authedFetch<{ trip: TripRow }>(`/trips/${id}`, {
        method: 'PATCH', body: JSON.stringify(body),
      }),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ['scm-trip', v.id] });
      qc.invalidateQueries({ queryKey: ['scm-trips'] });
      qc.invalidateQueries({ queryKey: ['fleet-day'] });
      void qc.invalidateQueries({ queryKey: ['delivery-planning'] });
    },
  });
}

export function useMoveStop() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ doId, targetTripId, position }: { doId: string; targetTripId: string; position: number }) =>
      authedFetch<{ ok: boolean; moved: number; failed?: number; crewSyncError?: string | null }>(`/trips/move-stop`, {
        method: 'POST', body: JSON.stringify({ doId, targetTripId, position }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['fleet-day'] });
      void qc.invalidateQueries({ queryKey: ['delivery-planning'] });
      void qc.invalidateQueries({ queryKey: ['scm-trips'] });
    },
  });
}

/** The dialog's estimate of both orders, kept with the decision. */
export type RouteEstimate = {
  beforeOrder: string[]; afterOrder: string[]; kmBefore: number; kmAfter: number; lateBefore: number; lateAfter: number;
};

/** Last Mile "Shorter route" -> Approve: the run's delivery stops take the approved stop numbers, and the server keeps
 *  the APPROVED decision in the same request. */
export function useApproveStopOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tripId, stops, record }: { tripId: string; stops: Array<{ soDocNo: string; stopNo: number }>; record: RouteEstimate }) =>
      authedFetch<{ ok: true; updated: number; recordError: string | null }>(`/trips/${tripId}/stop-order`, { method: 'PUT', body: JSON.stringify({ stops, record }) }),
    onSuccess: (r, v) => {
      void qc.invalidateQueries({ queryKey: ['scm-trip', v.tripId] });
      void qc.invalidateQueries({ queryKey: ['lorry-route', 'day'] });
      void qc.invalidateQueries({ queryKey: ['route-decisions'] });
      if (r.recordError) writeFailedAs('The new order is saved, but the decision was not recorded')(new Error(r.recordError));
    },
    onError: writeFailedAs('The new route was not saved'),
  });
}
export type RouteDecision = {
  id: string; trip_id: string; plate: string | null; route_date: string; decision: 'APPROVED' | 'DECLINED' | 'MOVED';
  to_plate: string | null;
  before_order: string[]; after_order: string[]; km_before: number; km_after: number;
  late_before: number; late_after: number; decided_by_name: string | null; decided_at: string;
};

/** Keep a declined suggested route. */
export function useRecordRouteDecision() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tripId, ...body }: RouteEstimate & { tripId: string }) =>
      authedFetch<{ ok: true }>(`/trips/${tripId}/route-decision`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['route-decisions'] }); },
    onError: writeFailedAs('The route decision was not recorded'),
  });
}

/** Keep a Re-plan move: the order left this run for the lorry `toLorryId` (MOVED). */
export function useRecordMove() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tripId, ...body }: RouteEstimate & { tripId: string; movedSoDocNo: string; toLorryId: string }) =>
      authedFetch<{ ok: true }>(`/trips/${tripId}/route-decision`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['route-decisions'] }); },
    onError: writeFailedAs('The order moved, but the move was not recorded'),
  });
}

/** A day's route decisions; read only while the Route decisions tab is open. */
export function useRouteDecisions(date: string) {
  return useQuery({
    queryKey: ['route-decisions', date],
    queryFn: () => authedFetch<{ decisions: RouteDecision[] }>(`/trips/route-decisions?date=${date}`).then((x) => x.decisions),
    staleTime: 60_000,
  });
}
