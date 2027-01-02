import { useCallback, useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { useFleetDay } from '../../../vendor/scm/lib/fleet-day-queries';
import { assignRouteColors, routeColorFor } from '../../../vendor/scm/lib/fleet-colors';
import { useDeliveryGeo, useJobGeo } from '../../../vendor/scm/lib/delivery-geo-queries';
import { pinsFromGeoPoints, pinsFromJobPoints, type MapLatLng } from '../../../vendor/scm/lib/delivery-map-model';
import { type PlanningOrder } from '../../../vendor/scm/lib/delivery-planning-queries';
import { useBandedBoard, bandOfDay } from '../../../vendor/scm/lib/delivery-board-bands';
import { isEastMalaysiaOrSingaporeStop } from '../../../vendor/scm/lib/last-mile';
import {
  lastMileBoardOrders, lorryRowsOf, lorryRowStatuses, dayClockOf, dayDocsOf, dayStatsOfRuns,
} from '../../../../../shared/src/lib/fleet-day/day-model';
import { useDrivers } from '../../../vendor/scm/lib/drivers-queries';
import { useLorries, lorryTrackOnceQuery } from '../../../vendor/scm/lib/lorries-queries';
import { useJobProgressMap } from '../../../vendor/scm/lib/job-progress-queries';
import { buildLorryCards, buildLorryRoutes, noTripLorryColors, platekey, type LorryRun } from './board-data';
import { gpsLeftAt, jobTitleOf } from './control-room';
import { useToday } from '../../../hooks/useToday';

export type DayLoad = 'ready' | 'loading' | 'failed';

export const loadOf = (read: { data: unknown; isError: boolean }): DayLoad =>
  read.data !== undefined ? 'ready' : read.isError ? 'failed' : 'loading';

export type ListRead = { load: DayLoad; retry: () => void };

export const listReadOf = (read: { data: unknown; isError: boolean; refetch: () => unknown }): ListRead => ({
  load: loadOf(read),
  retry: () => void read.refetch(),
});

/** The day's lorry runs, drops and counts for Last Mile, from the same feeds on the desktop board and on a phone. */
export function useLastMileDay(date: string, warehouseId: string) {
  const today = useToday();
  const query = useFleetDay({ date, warehouseId: warehouseId || null });
  const trips = useMemo(() => query.data?.trips ?? [], [query.data]);
  const board = useBandedBoard({ state: 'ALL', first: bandOfDay(date, today) });
  const boardOrders = useMemo<PlanningOrder[]>(() => lastMileBoardOrders(board.orders), [board.orders]);
  const ordersLoad: DayLoad = board.parts.length > 0 ? 'ready' : board.failed ? 'failed' : 'loading';
  const tripsLoad = loadOf(query);
  const load: DayLoad = ordersLoad === 'failed' || tripsLoad === 'failed' ? 'failed'
    : ordersLoad === 'loading' || tripsLoad === 'loading' ? 'loading' : 'ready';
  const reload = () => {
    if (tripsLoad === 'failed') void query.refetch();
    if (ordersLoad === 'failed') board.refetch();
  };
  const driversQuery = useDrivers();
  const lorriesQuery = useLorries();
  const { data: drivers = [] } = driversQuery;
  const { data: lorries = [] } = lorriesQuery;
  const progressMap = useJobProgressMap(true);
  const clock = useMemo(() => dayClockOf(date, new Date()), [date, today]);
  const lorryRows = useMemo(() => lorryRowsOf(boardOrders, date), [boardOrders, date]);
  const statusByRef = useMemo(() => lorryRowStatuses(lorryRows, progressMap, date, new Date()), [lorryRows, progressMap, date, today]);
  const dayDocs = useMemo(() => dayDocsOf(lorryRows, statusByRef, clock, progressMap), [lorryRows, statusByRef, clock, progressMap]);
  const driversById = useMemo(() => new Map(drivers.map((d) => [d.id, d])), [drivers]);
  const colors = useMemo(() => assignRouteColors(trips.map((t) => t.id)), [trips]);
  const runs = useMemo(
    () => buildLorryCards(trips, dayDocs, lorries, driversById, (id) => routeColorFor(colors, id)),
    [trips, dayDocs, lorries, driversById, colors],
  );
  const stats = useMemo(() => dayStatsOfRuns(runs), [runs]);
  const silentLorryIds = useMemo(
    () => (date <= today ? runs.flatMap((r) => (r.status === 'NOT_DEPARTED' && r.rollup.drops > 0 && r.lorryId ? [r.lorryId] : [])) : []),
    [runs, date, today],
  );
  const silentTracks = useQueries({
    queries: silentLorryIds.map((id) => ({ ...lorryTrackOnceQuery(id, date), refetchInterval: date === today ? 5 * 60_000 : (false as const) })),
  });
  const gpsLeftSig = silentLorryIds.map((id, i) => `${id}=${gpsLeftAt(silentTracks[i]?.data?.fixes ?? []) ?? ''}`).join('|');
  const gpsLeftByLorry = useMemo(
    () => new Map(gpsLeftSig.split('|').flatMap((e) => { const [id, at] = e.split('='); return id && at ? [[id, at] as const] : []; })),
    [gpsLeftSig],
  );
  const runsByGps = useMemo(
    () => runs.map((r) => (r.lorryId && gpsLeftByLorry.has(r.lorryId) ? { ...r, status: 'ON_THE_WAY' as const } : r)),
    [runs, gpsLeftByLorry],
  );
  return { query, load, ordersLoad, reload, trips, board, boardOrders, drivers, lorries, driversRead: listReadOf(driversQuery), lorriesRead: listReadOf(lorriesQuery), progressMap, clock, lorryRows, statusByRef, dayDocs, runs, stats, gpsLeftByLorry, runsByGps };
}

/** Where the day's stops are and each lorry's numbered route through them; asks the server only while enabled. */
export function useLastMileGeo(input: { date: string; region: string; enabled: boolean; runs: LorryRun[]; tripCount: number }) {
  const { date, region, enabled, runs, tripCount } = input;
  const runByPlate = useMemo(() => new Map(runs.map((r) => [platekey(r.plate), r] as const)), [runs]);
  const geo = useDeliveryGeo({ date, region, enabled });
  const geoPoints = useMemo(
    () => (geo.data?.points ?? []).filter((p) => !isEastMalaysiaOrSingaporeStop({ region: p.region, state: p.state, country: p.country })),
    [geo.data?.points],
  );
  const jobRefs = useMemo(() => runs.flatMap((r) => r.docs).filter((d) => d.rowType !== 'so').map((d) => d.soDocNo), [runs]);
  const jobGeo = useJobGeo(jobRefs, enabled);
  const jobPoints = useMemo(() => jobGeo.data?.points ?? [], [jobGeo.data?.points]);
  const mapPins = useMemo(() => {
    const titles = new Map(runs.flatMap((r) => r.docs).map((d) => [d.soDocNo, jobTitleOf(d)] as const));
    return [...pinsFromGeoPoints(geoPoints), ...pinsFromJobPoints(jobPoints, (ref) => titles.get(ref) ?? null)];
  }, [geoPoints, jobPoints, runs]);
  const pointByRef = useMemo(() => {
    const m = new Map<string, MapLatLng>();
    for (const p of geoPoints) m.set(p.ref, { lat: p.lat, lng: p.lng });
    for (const p of jobPoints) m.set(p.ref, { lat: p.lat, lng: p.lng });
    return m;
  }, [geoPoints, jobPoints]);
  const approxRefs = useMemo(
    () => new Set([...geoPoints, ...jobPoints].filter((p) => p.approximate === true).map((p) => p.ref)),
    [geoPoints, jobPoints],
  );
  const reasonByRef = useMemo(
    () => new Map([...(geo.data?.ungeocoded ?? []), ...(jobGeo.data?.ungeocoded ?? [])].map((u) => [u.ref, u.reason] as const)),
    [geo.data?.ungeocoded, jobGeo.data?.ungeocoded],
  );
  const depotLL = useMemo<MapLatLng | null>(
    () => (geo.data?.depot ? { lat: geo.data.depot.lat, lng: geo.data.depot.lng } : null),
    [geo.data?.depot],
  );
  const lorryColors = useMemo(() => noTripLorryColors(runs, tripCount), [runs, tripCount]);
  const colorForPlate = useCallback((k: string): string => {
    const run = runByPlate.get(k);
    return run?.trip ? run.color : routeColorFor(lorryColors, k);
  }, [runByPlate, lorryColors]);
  const homeOfPlate = useCallback((k: string): MapLatLng | null => {
    const h = geo.data?.lorryDepots?.[k.replace(/[^A-Z0-9]/g, '')];
    return h ? { lat: h.lat, lng: h.lng } : depotLL;
  }, [geo.data?.lorryDepots, depotLL]);
  // Per-LORRY numbered routes (owner 2026-11-04): the office board shows each
  const lorryRoutes = useMemo(
    () => buildLorryRoutes(runs, pointByRef, approxRefs, reasonByRef, depotLL, homeOfPlate, colorForPlate),
    [runs, pointByRef, approxRefs, reasonByRef, depotLL, homeOfPlate, colorForPlate],
  );
  return { geo, geoPoints, jobRefs, jobGeo, jobPoints, mapPins, pointByRef, approxRefs, reasonByRef, depotLL, colorForPlate, homeOfPlate, lorryRoutes };
}
