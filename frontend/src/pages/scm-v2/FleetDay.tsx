// ----------------------------------------------------------------------------
// Last Mile Delivery — the office execution board, redesigned around LORRIES
// (owner handoff 2026-11-01). One card per lorry run of the day: plate, crew,
// departure, progress and its documents; plus To-arrange / All-orders / History
// tabs, a day stat strip, the filter row, the order drawer and the crew modal.
//
// PHASE 1 is frontend-only: everything derives from the two feeds we already
// have (GET /trips/day for the runs, the shared delivery-planning feed for the
// drops) folded by fleet-day/board-data + fleet-day-model. Planned-departure, the
// remarks thread, change-lorry and the history feed are later phases (their UI
// here is a labelled placeholder). The page keeps the scm.transportation.last_mile
// gate (applied on the route) and the real Google-Maps panel.
// ----------------------------------------------------------------------------
import { decodePolyline, fmtDrive, fmtKm, legLabelsByRef, useRoadDay } from '../../vendor/scm/lib/lorry-routes-queries';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Printer, Truck, Map as MapIcon, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '../../components/Button';
import { TabStrip } from '../../components/TabStrip';
import { DateField } from '../../vendor/scm/components/DateField';
import { cn } from '../../lib/utils';
import { todayMY } from '../../../../shared/src/vendor/shared/format';
import { useFleetDay } from '../../vendor/scm/lib/fleet-day-queries';
import { assignRouteColors, routeColorFor } from '../../vendor/scm/lib/fleet-colors';
import { DeliveryMapPanel, useMapPanelOpen } from '../../components/scm-v2/DeliveryMapPanel';
import { useDeliveryGeo, useJobGeo } from '../../vendor/scm/lib/delivery-geo-queries';
import {
  pinsFromGeoPoints, pinsFromJobPoints, geoTotals, zoneSummary, refsInZone, type MapFocus, type MapLatLng,
} from '../../vendor/scm/lib/delivery-map-model';
import { type PlanningOrder } from '../../vendor/scm/lib/delivery-planning-queries';
import { useBandedBoard, bandOfDay } from '../../vendor/scm/lib/delivery-board-bands';
import { useBoardRefresh } from '../../vendor/scm/lib/board-change-poll';
import { BoardLoadStatus } from '../../vendor/scm/components/BoardLoadStatus';
import { isEastMalaysiaOrSingaporeStop } from '../../vendor/scm/lib/last-mile';
import {
  lastMileBoardOrders, lorryRowsOf, lorryRowStatuses, dayClockOf, dayDocsOf, toArrangeOrdersOf, dayStatsOfRuns, lateCountOf,
} from '../../../../shared/src/lib/fleet-day/day-model';
import { regionTabsFrom } from '../../vendor/scm/components/DeliveryPlanningBoard';
import { useDrivers } from '../../vendor/scm/lib/drivers-queries';
import { useHelpers } from '../../vendor/scm/lib/helpers-queries';
import { useLorries, useLorryPositions } from '../../vendor/scm/lib/lorries-queries';
import { useDriverLeave } from '../../vendor/scm/lib/delivery-zones-queries';
import { useStaffLookup } from '../../hooks/useStaffLookup';
import { useJobProgressMap } from '../../vendor/scm/lib/job-progress-queries';
import { useVehiclePositions } from '../../vendor/scm/lib/vehicle-positions';
import { lorryTrackOnceQuery, useLorryTrackOnce } from '../../vendor/scm/lib/lorries-queries';
import { drivenPath, useLorryRoadTrackOnce } from '../../vendor/scm/lib/lorry-road-track';
import { headingAt, vehiclesWithPlayhead } from '../../vendor/scm/lib/last-mile-map-model';
import { avgSiteMin, liveCounts, liveEtaByRef, type StopEta } from '../../vendor/scm/lib/live-eta';
import { atRiskByRef, type AtRiskReason } from '../../vendor/scm/lib/at-risk';
import { mytClock } from '../../vendor/scm/lib/delivery-stop-status';
import { gpsArrivalByRef, type GpsArrival } from '../../vendor/scm/lib/arrival-hint';
import { PlaybackBar, useDayPlayback } from '../fleet/DayPlayback';
import { PackingListsSection } from '../../vendor/scm/components/PackingListsSection';
import {
  buildLorryCards, buildLorryRoutes, applyFilters, filtersActive, EMPTY_FILTERS, clockMY, noTripLorryColors, platekey, stopArrivals, stopTimes,
  type FleetFilters, type FleetDocRow, type LorryRun,
} from './fleet-day/board-data';
import { FleetDayStats } from './fleet-day/Stats';
import { FleetDayFilterRow } from './fleet-day/FilterRow';
import { LorryCard } from './fleet-day/LorryCard';
import { OrderDrawer } from './fleet-day/OrderDrawer';
import { CrewModal } from './fleet-day/CrewModal';
import { RouteSuggestModal, suggestionsByPlate, type PlateSuggestion } from './fleet-day/RouteSuggest';
import { ReplanModal } from './fleet-day/ReplanModal';
import { atRiskDocs } from './fleet-day/replan';
import { ToArrangeTab } from './fleet-day/ToArrange';
import { AllOrdersTab, type AllOrderRow } from './fleet-day/AllOrders';
import { HistoryTab } from './fleet-day/History';
import { RouteDecisionsTab } from './fleet-day/RouteDecisions';
import { useRemarkFlags } from '../../vendor/scm/lib/delivery-remarks-queries';
import { useLocalStorage } from '../../hooks/useLocalStorage';
import { AttentionList, AvailableList, BoardPanel, FleetRing } from './fleet-day/Panels';
import { attentionRowsOf, availabilityOf, fleetSplitOf, gpsLeftAt } from './fleet-day/control-room';

type Tab = 'board' | 'all' | 'history' | 'decisions';
const SIDE_TABS: readonly string[] = ['all', 'history', 'decisions'];

const EMPTY_REFS: ReadonlySet<string> = new Set();

function shiftDate(date: string, delta: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

export function FleetDay() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const date = params.get('date') || todayMY();
  const rawTab = params.get('tab') ?? '';
  const tab: Tab = SIDE_TABS.includes(rawTab) ? (rawTab as Tab) : 'board';
  const focusedPlate = params.get('lorry') || null;
  const warehouseId = params.get('warehouseId') || '';

  const setParam = (key: string, value: string | null) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set(key, value); else next.delete(key);
      return next;
    }, { replace: true });
  };

  const [filters, setFilters] = useState<FleetFilters>(EMPTY_FILTERS);
  const [selected, setSelected] = useState<FleetDocRow | null>(null);
  const [crewRun, setCrewRun] = useState<LorryRun | null>(null);
  const [suggestOpen, setSuggestOpen] = useState<{ run: LorryRun; suggestion: PlateSuggestion } | null>(null);
  const [replanRun, setReplanRun] = useState<LorryRun | null>(null);
  const [mapOpen, setMapOpen] = useMapPanelOpen('last-mile');
  const mapBoxRef = useRef<HTMLDivElement | null>(null);
  const [hideDone, setHideDone] = useLocalStorage<boolean>('fleet-day.hide-done.v1', false, undefined, (v) => v === true);
  const [mapZone, setMapZone] = useState<{ key: string | null; n: number }>({ key: null, n: 0 });

  const query = useFleetDay({ date, warehouseId: warehouseId || null });
  const trips = useMemo(() => query.data?.trips ?? [], [query.data]);
  const board = useBandedBoard({ state: 'ALL', first: bandOfDay(date, todayMY()) });
  const boardRefresh = useBoardRefresh({ changeFeed: false, countsState: null });
  const boardOrders = useMemo<PlanningOrder[]>(() => lastMileBoardOrders(board.orders), [board.orders]);
  const { data: drivers = [] } = useDrivers();
  const { data: helpers = [] } = useHelpers();
  const { data: lorries = [] } = useLorries();
  const leave = useDriverLeave();
  const staff = useStaffLookup();
  const progressMap = useJobProgressMap(true);
  const remarkFlags = useRemarkFlags();
  const remarkKeys = useMemo(() => new Set((remarkFlags.data ?? []).map((f) => f.soDocNo)), [remarkFlags.data]);

  const clock = useMemo(() => dayClockOf(date, new Date()), [date]);
  const lorryRows = useMemo(() => lorryRowsOf(boardOrders, date), [boardOrders, date]);
  const statusByRef = useMemo(() => lorryRowStatuses(lorryRows, progressMap, date, new Date()), [lorryRows, progressMap, date]);
  const dayDocs = useMemo(() => dayDocsOf(lorryRows, statusByRef, clock, progressMap), [lorryRows, statusByRef, clock, progressMap]);
  const driversById = useMemo(() => new Map(drivers.map((d) => [d.id, d])), [drivers]);
  const colors = useMemo(() => assignRouteColors(trips.map((t) => t.id)), [trips]);
  const runs = useMemo(
    () => buildLorryCards(trips, dayDocs, lorries, driversById, (id) => routeColorFor(colors, id)),
    [trips, dayDocs, lorries, driversById, colors],
  );
  const runByTripId = useMemo(() => {
    const m = new Map<string, LorryRun>();
    for (const r of runs) if (r.trip) m.set(r.trip.id, r);
    return m;
  }, [runs]);
  const runByPlate = useMemo(() => {
    const m = new Map<string, LorryRun>();
    for (const r of runs) m.set(platekey(r.plate), r);
    return m;
  }, [runs]);
  const runForDoc = useCallback((d: FleetDocRow): LorryRun | null => {
    if (d.order.trip_id) { const r = runByTripId.get(d.order.trip_id); if (r) return r; }
    const p = d.order.crew?.lorry_plate;
    return p ? runByPlate.get(platekey(p)) ?? null : null;
  }, [runByTripId, runByPlate]);
  const toArrangeOrders = useMemo(() => toArrangeOrdersOf(boardOrders, date), [boardOrders, date]);

  const stats = useMemo(() => dayStatsOfRuns(runs), [runs]);
  const silentLorryIds = useMemo(
    () => (date <= todayMY() ? runs.flatMap((r) => (r.status === 'NOT_DEPARTED' && r.rollup.drops > 0 && r.lorryId ? [r.lorryId] : [])) : []),
    [runs, date],
  );
  const silentTracks = useQueries({
    queries: silentLorryIds.map((id) => ({ ...lorryTrackOnceQuery(id, date), refetchInterval: date === todayMY() ? 5 * 60_000 : (false as const) })),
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
  const lateCount = useMemo(() => lateCountOf(dayDocs), [dayDocs]);
  const active = filtersActive(filters);

  const filteredDocs = useMemo(() => applyFilters(dayDocs, filters), [dayDocs, filters]);
  const filteredByCard = useMemo(() => {
    const m = new Map<string, FleetDocRow[]>();
    for (const d of filteredDocs) {
      const r = runForDoc(d); if (!r) continue;
      const k = platekey(r.plate);
      (m.get(k) ?? m.set(k, []).get(k)!).push(d);
    }
    return m;
  }, [filteredDocs, runForDoc]);
  const visibleRuns = useMemo(
    () => (active ? runs.filter((r) => (filteredByCard.get(platekey(r.plate))?.length ?? 0) > 0) : runs),
    [runs, active, filteredByCard],
  );
  const allOrderRows = useMemo<AllOrderRow[]>(() => {
    const rows: AllOrderRow[] = [];
    for (const d of filteredDocs) {
      const r = runForDoc(d);
      if (r) rows.push({ doc: d, run: r });
    }
    rows.sort((a, b) => a.run.plate.localeCompare(b.run.plate) || (a.doc.stopNo ?? 1e9) - (b.doc.stopNo ?? 1e9));
    return rows;
  }, [filteredDocs, runForDoc]);

  const regionTabs = useMemo(
    () => regionTabsFrom(board.regions).filter((t) => t.key !== 'EM').map((t) => ({ key: t.key, label: t.label })),
    [board.regions],
  );
  const salespeople = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of dayDocs) if (d.salespersonId) m.set(d.salespersonId, staff.nameOf(d.agent, d.salespersonId));
    return [...m].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [dayDocs, staff]);

  const selectedRun = selected ? runForDoc(selected) : null;

  const geo = useDeliveryGeo({ date, region: filters.region, enabled: mapOpen });
  const geoPoints = useMemo(
    () => (geo.data?.points ?? []).filter((p) => !isEastMalaysiaOrSingaporeStop({ region: p.region, state: p.state, country: p.country })),
    [geo.data?.points],
  );
  // The lorries' NON-SO stops (service legs, setup / dismantle, supplier pickup,
  // transfer, lorry service): /geo above locates SOs only, so these are located
  // by their row keys (owner 2026-11-18: every stop gets a pin).
  const jobRefs = useMemo(() => runs.flatMap((r) => r.docs).filter((d) => d.rowType !== 'so').map((d) => d.soDocNo), [runs]);
  const jobGeo = useJobGeo(jobRefs, mapOpen);
  const jobPoints = useMemo(() => jobGeo.data?.points ?? [], [jobGeo.data?.points]);
  const mapPins = useMemo(() => [...pinsFromGeoPoints(geoPoints), ...pinsFromJobPoints(jobPoints)], [geoPoints, jobPoints]);
  const mapTotals = useMemo(() => geoTotals(geoPoints), [geoPoints]);
  const zonePoints = useMemo(() => {
    const regionOf = new Map(dayDocs.map((d) => [d.soDocNo, d.region] as const));
    return [
      ...geoPoints.map((p) => ({ ref: p.ref, region: p.region })),
      ...jobPoints.map((p) => ({ ref: p.ref, region: regionOf.get(p.ref) ?? '' })),
    ];
  }, [geoPoints, jobPoints, dayDocs]);
  const mapZones = useMemo(() => zoneSummary(zonePoints, regionTabs, filters.region), [zonePoints, regionTabs, filters.region]);
  const zoneFitRefs = useMemo(() => refsInZone(zonePoints, mapZone.key), [zonePoints, mapZone.key]);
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
  const lorryColors = useMemo(() => noTripLorryColors(runs, trips.length), [runs, trips.length]);
  const colorForPlate = useCallback((k: string): string => {
    const run = runByPlate.get(k);
    return run?.trip ? run.color : routeColorFor(lorryColors, k);
  }, [runByPlate, lorryColors]);
  const homeOfPlate = useCallback((k: string): MapLatLng | null => {
    const h = geo.data?.lorryDepots?.[k.replace(/[^A-Z0-9]/g, '')];
    return h ? { lat: h.lat, lng: h.lng } : depotLL;
  }, [geo.data?.lorryDepots, depotLL]);
  // Per-LORRY numbered routes (owner 2026-11-04): the office board shows each
  // lorry's run as its own numbered, coloured route — not the per-trip dots — and
  // surfaces every drop it could not locate instead of silently dropping it.
  const lorryRoutes = useMemo(
    () => buildLorryRoutes(runs, pointByRef, approxRefs, reasonByRef, depotLL, homeOfPlate, colorForPlate),
    [runs, pointByRef, approxRefs, reasonByRef, depotLL, homeOfPlate, colorForPlate],
  );
  const suggestions = useMemo(() => (mapOpen ? suggestionsByPlate(runs, pointByRef, homeOfPlate) : new Map<string, PlateSuggestion>()), [mapOpen, runs, pointByRef, homeOfPlate]);
  /* Each lorry's run by road, from its home and back (owner 2026-11-08), worked out on
     the server for the whole day; the board's region filter does not change it. */
  const roadDay = useRoadDay(date);
  const roadLabelOf = (plate: string): string | null => {
    const id = runByPlate.get(platekey(plate))?.lorryId;
    const f = id ? roadDay.data?.get(id) : undefined;
    return f ? `${fmtKm(f.distanceM)} · ${fmtDrive(f.durationS)}` : null;
  };
  const roadTotal = (() => {
    const figs = [...(roadDay.data?.values() ?? [])];
    return figs.length ? `All lorries, Google: ${fmtKm(figs.reduce((a, f) => a + f.distanceM, 0))} · ${fmtDrive(figs.reduce((a, f) => a + f.durationS, 0))}` : null;
  })();
  const legByRef = useMemo(() => legLabelsByRef(roadDay.data?.values() ?? []), [roadDay.data]);
  const mapNoByRef = lorryRoutes.noByRef;
  const panelRoutes = lorryRoutes.routes.map((r) => {
    const id = runByPlate.get(platekey(r.title))?.lorryId;
    const poly = id ? roadDay.data?.get(id)?.polyline : null;
    return { ...r, roadLabel: roadLabelOf(r.title), roadPath: poly ? decodePolyline(poly) : null };
  });
  const mapUnlocated = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ ref: string; label?: string; reason: string }> = [];
    for (const u of lorryRoutes.unlocated) {
      if (seen.has(u.ref)) continue;
      seen.add(u.ref);
      out.push({ ref: u.ref, label: u.label, reason: u.reason });
    }
    for (const u of geo.data?.ungeocoded ?? []) {
      if (seen.has(u.ref)) continue;
      seen.add(u.ref);
      out.push({ ref: u.ref, reason: u.reason });
    }
    return out;
  }, [lorryRoutes.unlocated, geo.data?.ungeocoded]);
  const mapFocus = useMemo<MapFocus | null>(() => {
    if (!focusedPlate) return null;
    const run = runByPlate.get(focusedPlate);
    if (!run) return null;
    return { routeId: focusedPlate, refs: run.docs.map((d) => d.soDocNo) };
  }, [focusedPlate, runByPlate]);
  const liveVehicles = useVehiclePositions(trips, mapOpen, date === todayMY());
  const isToday = date === todayMY();
  const isLive = mapOpen && isToday;
  const etaByRef = useMemo(() => {
    if (!isLive) return new Map<string, StopEta>();
    const legS = new Map<string, number>();
    for (const f of roadDay.data?.values() ?? []) for (const l of f.legs ?? []) if (l.ref) legS.set(l.ref, l.durationS);
    const windows = new Map(dayDocs.map((d) => [d.soDocNo, d.order.time_range ?? null]));
    const siteMin = avgSiteMin(runs.flatMap((r) => [...stopTimes(r.docs).values()].map((t) => t.siteMin)));
    return liveEtaByRef(lorryRoutes.routes, liveVehicles, statusByRef, windows, legS, siteMin, new Date());
  }, [isLive, roadDay.data, dayDocs, runs, lorryRoutes.routes, liveVehicles, statusByRef]);
  const replanCtx = useMemo(() => ({
    pointByRef, homeOf: homeOfPlate, vehicles: liveVehicles, now: new Date(),
    capacityOf: (id: string | null) => lorries.find((l) => l.id === id) ?? null,
  }), [pointByRef, homeOfPlate, liveVehicles, lorries]);
  const trackers = useLorryPositions(isLive);
  const gpsArrivals = useMemo(
    () => (isLive ? gpsArrivalByRef(lorryRoutes.routes, trackers.data ?? [], new Map(dayDocs.map((d) => [d.soDocNo, d] as const))) : new Map<string, GpsArrival>()),
    [isLive, lorryRoutes.routes, trackers.data, dayDocs],
  );
  const arrivalByRef = useMemo(
    () => stopArrivals(etaByRef, runs.flatMap((r) => r.docs), new Map(dayDocs.map((d) => [d.soDocNo, d.order.time_range ?? null]))),
    [etaByRef, runs, dayDocs],
  );
  const atRisk = useMemo(() => {
    const out = new Map<string, AtRiskReason>();
    if (!isToday) return out;
    const nowMin = mytClock(new Date()).nowMinutes;
    for (const r of runs) {
      const stops = r.docs.map((d) => ({ ref: d.soDocNo, status: d.status, timeRange: d.order.time_range ?? null }));
      for (const [ref, why] of atRiskByRef(stops, etaByRef, nowMin)) out.set(ref, why);
    }
    return out;
  }, [isToday, runs, etaByRef]);
  const live = useMemo(() => (isLive ? liveCounts(liveVehicles, etaByRef, statusByRef, atRisk, new Date()) : null), [isLive, liveVehicles, etaByRef, statusByRef, atRisk]);
  const driven = mapOpen && date <= todayMY();
  const deliveredAtByRef = useMemo(
    () => new Map(runs.flatMap((r) => r.docs).flatMap((d) => (d.deliveredAt ? [[d.soDocNo, d.deliveredAt] as const] : []))),
    [runs],
  );
  const focusedRun = focusedPlate ? runByPlate.get(focusedPlate) ?? null : null;
  const replayLorryId = focusedRun?.lorryId ?? null;
  const replayPlate = focusedRun?.plate ?? '';
  const focusedLorryId = driven && replayLorryId ? replayLorryId : '';
  const roadTrack = useLorryRoadTrackOnce(focusedLorryId, date);
  const actualPathByRoute = useMemo(() => {
    const p = drivenPath(roadTrack.data, []).path;
    return focusedRun && p.length >= 2 ? new Map([[platekey(focusedRun.plate), p]]) : new Map<string, typeof p>();
  }, [roadTrack.data, focusedRun]);
  const replayTrack = useLorryTrackOnce(focusedLorryId, date);
  const replayFixes = useMemo(() => replayTrack.data?.fixes ?? [], [replayTrack.data]);
  const playback = useDayPlayback(replayFixes, `${replayLorryId ?? ''}|${date}`);
  const vehicles = useMemo(
    () => vehiclesWithPlayhead(liveVehicles, replayLorryId ? { id: replayLorryId, plate: replayPlate } : null, playback.playhead, playback.playhead ? headingAt(replayFixes, playback.position) : null),
    [liveVehicles, replayLorryId, replayPlate, playback.playhead, playback.position, replayFixes],
  );
  const toggleFocus = (routeId: string) => {
    setMapZone((z) => ({ key: null, n: z.n }));
    setParam('lorry', focusedPlate === routeId ? null : routeId);
  };
  const pickZone = (key: string | null) => {
    if (focusedPlate) setParam('lorry', null);
    setMapZone((z) => ({ key, n: z.n + 1 }));
  };
  const locatedKnown = mapOpen && geo.data != null && (jobRefs.length === 0 || jobGeo.data != null);
  const unlocatedRefs = useMemo(
    () => new Set(locatedKnown ? lorryRoutes.unlocated.map((u) => u.ref) : []),
    [locatedKnown, lorryRoutes.unlocated],
  );
  const rowApproxRefs = locatedKnown ? approxRefs : EMPTY_REFS;
  const rowClock = { now: new Date(), day: date, today: clock.today };

  const goPrint = (tripId?: string) => {
    const p = new URLSearchParams();
    p.set('date', date);
    if (warehouseId) p.set('warehouseId', warehouseId);
    const t = tripId ?? (focusedPlate ? runByPlate.get(focusedPlate)?.trip?.id ?? null : null);
    if (t) p.set('trip', t);
    navigate(`/scm/fleet-run-sheet?${p.toString()}`);
  };

  const refetchAll = () => { void board.refetch(); void query.refetch(); };
  const liveTime = clockMY(new Date().toISOString()) ?? '';
  // "Today" header button: always shown, inert (disabled + greyed) when the board
  // is already on today, so the control never disappears (owner 2026-11-14).
  const onToday = date === todayMY();

  // Own fleet (in-house, always pinned) above outsourced (shown only on a day it
  // carries drops — owner rule 2026-11-01).
  const inHouseRuns = visibleRuns.filter((r) => r.isInternal);
  const outsourcedRuns = visibleRuns.filter((r) => !r.isInternal);
  const renderCard = (r: LorryRun) => (
    <LorryCard
      key={r.trip?.id ?? `lorry:${platekey(r.plate)}`}
      run={runsByGps.find((x) => x.plate === r.plate) ?? r}
      gpsLeftAt={r.lorryId ? gpsLeftByLorry.get(r.lorryId) ?? null : null}
      visibleDocs={active ? (filteredByCard.get(platekey(r.plate)) ?? []) : r.docs}
      filtersActive={active}
      searchActive={filters.query.trim().length >= 2}
      actionable={!!r.trip}
      focused={focusedPlate === platekey(r.plate)}
      selectedKey={selected?.key ?? null}
      remarkKeys={remarkKeys}
      road={roadLabelOf(r.plate)}
      legByRef={legByRef}
      etaByRef={etaByRef}
      atRisk={atRisk}
      gpsArrivalByRef={gpsArrivals}
      mapNoByRef={mapNoByRef}
      approxRefs={rowApproxRefs}
      unlocatedRefs={unlocatedRefs}
      clock={rowClock}
      hideDone={hideDone}
      onToggleHideDone={() => setHideDone(!hideDone)}
      onFocus={() => toggleFocus(platekey(r.plate))}
      onOpenDoc={(d) => setSelected(d)}
      onCrew={() => setCrewRun(r)}
      onRunSheet={() => { if (r.trip) goPrint(r.trip.id); }}
      onQr={() => { if (r.trip) goPrint(r.trip.id); }}
      shorterKm={(() => { const s = suggestions.get(platekey(r.plate)); return s ? s.current.km - s.suggested.km : null; })()}
      onSuggest={() => { const s = suggestions.get(platekey(r.plate)); if (s) setSuggestOpen({ run: r, suggestion: s }); }}
      replanCount={atRiskDocs(r, etaByRef).length}
      onReplan={() => setReplanRun(r)}
    />
  );

  const fleetSplit = fleetSplitOf(runsByGps);
  const attention = attentionRowsOf(runs, atRisk);
  const availability = availabilityOf({ runs, trips, drivers, helpers, leave: leave.data, date });

  const lorryCards = query.isLoading ? (
          <p className="p-4 text-[13px] text-ink-muted">Loading the day…</p>
        ) : (
          <div className="space-y-5">
            <section className="space-y-2.5">
              <h2 className="font-mono text-[11px] font-semibold uppercase tracking-brand text-ink-muted">Own fleet</h2>
              {inHouseRuns.length === 0 ? (
                <p className="rounded-md border border-border bg-surface p-4 text-[12.5px] text-ink-muted">No own-fleet lorry matches the current filters.</p>
              ) : (
                <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-2">{inHouseRuns.map(renderCard)}</div>
              )}
            </section>
            <section className="space-y-2.5">
              <h2 className="font-mono text-[11px] font-semibold uppercase tracking-brand text-ink-muted">Outsourced</h2>
              {outsourcedRuns.length === 0 ? (
                <p className="rounded-md border border-dashed border-border bg-surface p-4 text-center text-[12.5px] text-ink-muted">
                  {runs.some((r) => !r.isInternal) ? 'No outsourced lorry matches the current filters.' : 'No outsourced lorries today.'}
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-2">{outsourcedRuns.map(renderCard)}</div>
              )}
            </section>
          </div>
        );

  const mapBlock = mapOpen && (
        <div className="min-w-0 scroll-mt-4" ref={mapBoxRef}>
        <DeliveryMapPanel
          className=""
          title="Day map"
          trafficToggle={isLive}
          onClose={() => setMapOpen(false)}
          pins={mapPins}
          routes={panelRoutes}
          depot={geo.data?.depot ? { lat: geo.data.depot.lat, lng: geo.data.depot.lng, label: geo.data.depot.name } : null}
          depotReason={geo.data?.depotReason ?? null}
          focus={mapFocus}
          onRouteClick={toggleFocus}
          selectedRef={selected?.soDocNo ?? null}
          onPinClick={(ref) => { const d = dayDocs.find((x) => x.soDocNo === ref); if (d) setSelected(d); }}
          totals={mapTotals}
          regionKey={filters.region}
          viewKey={`${date}|${filters.region}|${mapZone.key ?? 'ALL'}|${mapZone.n}`}
          zoneSummary={mapZones}
          activeZoneKey={mapZone.key}
          onZoneClick={pickZone}
          fitRefs={zoneFitRefs}
          ungeocoded={mapUnlocated}
          serverConfigured={geo.data?.configured ?? true}
          isLoading={geo.isLoading || query.isLoading}
          statusByRef={statusByRef}
          routeStopRings
          fleetLook
          mapHeight={520}
          vehicles={vehicles}
          onVehicleClick={(v) => { if (v.lorryId) navigate(`/fleet-health/${v.lorryId}`); }}
          actualPathByRoute={actualPathByRoute}
          followVehicleKey={playback.playing ? replayLorryId : null}
          deliveredAtByRef={deliveredAtByRef}
          arrivalByRef={arrivalByRef}
          belowMap={replayLorryId && replayFixes.length > 0 ? (
            <div className="space-y-1">
              <span className="text-[11.5px] font-semibold text-ink-secondary">Replay {replayPlate}</span>
              <PlaybackBar p={playback} count={replayFixes.length} />
            </div>
          ) : focusedLorryId && replayTrack.isSuccess ? (
            <p className="text-[11.5px] text-ink-muted">No GPS for {replayPlate} on {date}, so there is no replay.</p>
          ) : null}
        />
        {roadTotal && <p className="mt-2 text-right text-[12.5px] font-semibold text-ink-secondary">{roadTotal}</p>}
        </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-brand text-accent">
            <span className="h-px w-[22px] bg-accent" />Delivery
          </div>
          <h1 className="text-[26px] font-bold leading-tight tracking-tight text-ink">Last Mile Delivery</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="flex items-center gap-1.5 text-[12px] text-ink-secondary">
            <span className="h-[7px] w-[7px] rounded-full bg-synced" /> Live · {liveTime}
          </span>
          <div className="flex items-center overflow-hidden rounded-lg border border-border bg-surface">
            <button type="button" aria-label="Previous day" onClick={() => { setParam('date', shiftDate(date, -1)); }} className="px-2 py-1.5 text-ink-secondary hover:bg-surface-2"><ChevronLeft size={16} /></button>
            <DateField value={date} onChange={(iso) => setParam('date', iso || null)} className="border-0 bg-transparent px-1 py-1 text-center text-[12.5px] font-semibold text-ink" />
            <button type="button" aria-label="Next day" onClick={() => { setParam('date', shiftDate(date, 1)); }} className="px-2 py-1.5 text-ink-secondary hover:bg-surface-2"><ChevronRight size={16} /></button>
          </div>
          <button
            type="button"
            onClick={() => setParam('date', null)}
            disabled={onToday}
            aria-label="Jump to today"
            className={`rounded-lg border border-border bg-surface px-2.5 py-1.5 text-[12px] font-semibold ${
              onToday ? 'cursor-default text-ink-muted opacity-60' : 'text-ink-secondary hover:bg-surface-2'
            }`}
          >
            Today
          </button>
          <Button variant="secondary" icon={<Printer size={14} />} onClick={() => goPrint()} disabled={trips.length === 0}>
            Print all run-sheets
          </Button>
        </div>
      </div>

      <TabStrip<Tab>
        className="mb-0"
        value={tab}
        onChange={(v) => setParam('tab', v === 'board' ? null : v)}
        options={[
          { value: 'board', label: 'Board' },
          { value: 'all', label: 'All orders', count: dayDocs.length },
          { value: 'history', label: 'History' },
          { value: 'decisions', label: 'Route decisions' },
        ]}
      />

      <BoardLoadStatus updatedAt={board.updatedAt} bands={board} onRefresh={boardRefresh.refreshNow} />
      {board.failed && board.parts.length === 0 && (
        <p className="rounded-md border border-err/40 bg-err-bg p-4 text-[13px] text-err">
          Could not load the day's orders. {board.failed.error instanceof Error ? board.failed.error.message : ''}
        </p>
      )}

      {tab === 'board' && (
        <>
          <div className={cn('grid gap-4', mapOpen && 'lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start')}>
            {mapBlock}
            <div className={cn('grid gap-4', !mapOpen && 'md:grid-cols-2')}>
              <BoardPanel
                title="Today"
                count={null}
                tone="default"
                right={mapOpen ? null : <Button variant="ghost" icon={<MapIcon size={14} strokeWidth={1.75} />} onClick={() => setMapOpen(true)}>Show map</Button>}
              >
                <FleetDayStats stats={stats} live={live} atRisk={isToday ? atRisk.size : null} />
              </BoardPanel>
              <BoardPanel title="Fleet status" count={null} tone="default" right={null}>
                <FleetRing split={fleetSplit} />
              </BoardPanel>
            </div>
          </div>

          <BoardPanel title="Lorries" count={visibleRuns.filter((r) => r.rollup.drops > 0).length} tone="default" right={null}>
            <div className="space-y-4">
              <FleetDayFilterRow filters={filters} onChange={setFilters} regionTabs={regionTabs} salespeople={salespeople} lateCount={lateCount} />
              {lorryCards}
            </div>
          </BoardPanel>

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] xl:items-start">
            <BoardPanel title="To arrange" count={toArrangeOrders.length} tone="warn" right={null} className="min-w-0">
              <ToArrangeTab
                orders={toArrangeOrders}
                date={date}
                drivers={drivers}
                helpers={helpers}
                lorries={lorries}
                salespersonOf={(o) => staff.nameOf(o.agent, o.salesperson_id)}
                onAssigned={refetchAll}
              />
            </BoardPanel>
            <BoardPanel title="Lorries and crew free" count={null} tone="default" right={null}>
              <AvailableList data={availability} />
            </BoardPanel>
          </div>

          <BoardPanel title="Needs attention" count={attention.length} tone="err" right={null}>
            <AttentionList rows={attention} onOpen={(d) => { setSelected(d); mapBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }} />
          </BoardPanel>

          <PackingListsSection
            date={date}
            warehouseId={warehouseId || null}
            onDateChange={(iso) => setParam('date', iso)}
            byRegion={params.get('packing') === 'region'}
            onByRegionChange={(r) => setParam('packing', r ? 'region' : null)}
          />
        </>
      )}
      {tab === 'all' && (
        <>
          <FleetDayFilterRow filters={filters} onChange={setFilters} regionTabs={regionTabs} salespeople={salespeople} lateCount={lateCount} />
          <AllOrdersTab rows={allOrderRows} onOpen={(d) => setSelected(d)} />
        </>
      )}
      {tab === 'history' && <HistoryTab />}
      {tab === 'decisions' && <RouteDecisionsTab date={date} />}

      <p className="flex items-center gap-1.5 text-[11px] text-ink-muted">
        <Truck size={12} strokeWidth={1.75} />
        Crew and arrange actions write through the same schedule path as the rest of the delivery pipeline.
      </p>

      <OrderDrawer
        doc={selected}
        run={selectedRun}
        runs={runs}
        gpsArrival={selected ? gpsArrivals.get(selected.soDocNo) ?? null : null}
        salespersonName={selected ? staff.nameOf(selected.agent, selected.salespersonId) : '—'}
        onClose={() => setSelected(null)}
      />
      <CrewModal
        run={crewRun}
        trips={trips}
        drivers={drivers}
        helpers={helpers}
        lorries={lorries}
        leave={leave.data}
        date={date}
        onClose={() => setCrewRun(null)}
        onApplied={refetchAll}
      />
      {replanRun && (
        <ReplanModal
          run={replanRun}
          atRisk={atRiskDocs(replanRun, etaByRef)}
          etaByRef={etaByRef}
          runs={runs}
          ctx={replanCtx}
          lorries={lorries}
          date={date}
          hasShorter={suggestions.has(platekey(replanRun.plate))}
          onShorter={() => { const s = suggestions.get(platekey(replanRun.plate)); setReplanRun(null); if (s) setSuggestOpen({ run: replanRun, suggestion: s }); }}
          onClose={() => setReplanRun(null)}
          onApplied={refetchAll}
        />
      )}
      {suggestOpen && (
        <RouteSuggestModal
          run={suggestOpen.run}
          suggestion={suggestOpen.suggestion}
          date={date}
          onClose={() => setSuggestOpen(null)}
          onApplied={refetchAll}
        />
      )}
    </div>
  );
}
