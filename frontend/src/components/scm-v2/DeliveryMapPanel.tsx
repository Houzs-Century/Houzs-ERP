// ----------------------------------------------------------------------------
// DeliveryMapPanel — the Option B side map (owner decision 2026-08-08: LEFT
// board / RIGHT sticky map on Delivery Date Arrangement, Delivery Time
// Arrangement and Last Mile Delivery).
//
// ONE shared panel, three presentations via props:
//   Date      — depot + one pin per order for the picked date (pin colour =
//               zone/region), hover/click mini card, totals line.
//   Time      — everything above + the proposed/staged "Trip N" routes as
//               coloured polylines with numbered stops + per-stop window text.
//   Last Mile — the day's real trips with crew labels; the page's trip cards
//               render UNDER the map via `children`.
//
// Owner feedback 2026-08-08 (on prod), folded in:
//   - Plain pins CLUSTER at low zoom into coloured count bubbles (pure grid
//     fold, clusterPins); clicking a bubble zooms into its members.
//   - Every (date, region) load auto-fits to the loaded pins (viewKey); a
//     region with ZERO pins flies to the region's geographic extent and says
//     "0 orders in this region" instead of staring at the old viewport.
//   - A per-zone summary strip above the map ("KL/SEL 8 · Northern 2 · rest
//     0") so where-the-orders-are reads in one glance; the totals line stays.
//   - Trips draw with bolder polylines + direction arrows, and a TRIP LEGEND
//     under the map: colour swatch, Trip N, stop count, time range, per-stop
//     windows. Hovering a legend row dims the other trips (visual only);
//     clicking is the existing focus behaviour (dim + zoom + board filter).
//   - The roadmap layer is DECLUTTERED by default (POI/transit/road-shield
//     icons off — roadmapDeclutterStyles; classic raster map, no mapId, so
//     the styles array applies) with a small "Labels" toggle mirroring
//     Satellite's checkbox (off = all labels off). Satellite is untouched.
//
// The LOGIC (pins, routes, clusters, viewports, legend, focus filter,
// colours) is the pure model in vendor/scm/lib/delivery-map-model.ts; this
// file is the React/Maps shell.
//
// Maps infra: the SAME @vis.gl/react-google-maps + imperative useMap() overlay
// idiom as FleetDayMap / ScheduleRouteMap (classic raster map, no cloud mapId).
// VITE_GOOGLE_MAPS_API_KEY unset → a "key not configured" note; a runtime load
// failure degrades in place. Ungeocoded orders are LISTED beside the map with
// the owner's wording — never silently dropped.
//
// Two-way linkage: `selectedRef` (board row click) enlarges/outlines that pin
// and pans to it; clicking a pin fires `onPinClick(ref)` (the page scrolls the
// board). Trip focus: clicking a polyline/stop fires `onRouteClick(id)`; the
// focused route keeps full colour while the rest dim, and the viewport zooms
// to it.
//
// Open/closed persists per page via useMapPanelOpen (localStorage, the same
// personal-pref idiom as ResizableDrawer's panel-* width keys); the compact-
// columns DEFAULT persists beside it via useMapCompactColumns.
// ----------------------------------------------------------------------------

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { APIProvider, Map as GoogleMap, useMap } from '@vis.gl/react-google-maps';
import { X, MapPin as MapPinIcon, ChevronDown, Maximize2, Minimize2 } from 'lucide-react';
import { fmtSen, fmtTime } from '../../../../shared/src/vendor/shared/format';
import {
  clusterPins,
  legendFromRoutes,
  roadmapDeclutterStyles,
  viewportForPins,
  FIT_MAX_ZOOM,
  SINGLE_PIN_ZOOM,
  type MapFocus,
  type MapPin,
  type MapLatLng,
  type MapRoute,
  type ZoneSummary,
} from '../../vendor/scm/lib/delivery-map-model';
import { ACTUAL_STYLE, FLEET_LINE, LORRY_COAST, LORRY_GLIDE, coastPath, coastShare, coasts, pathMetres, ghostFade, glideAt, glideMetres, glideRoute, parkedStacks, stackReachM, stopOrderChanged, type FleetTheme, ARROW_MIN_ZOOM, BACK_STYLE, PLAN_STYLE, ROUTE_LINE, dashOf, lineOnHover, needsRefit, planPathOf, routeLines, routeOfVehicle, stopLabelText, stopLook, zoomBandOf, type LineStyle } from '../../vendor/scm/lib/last-mile-map-model';
import { LorryMapCard, NearPoint } from './LastMileMapCards';
import { fleetMapStyles, NIGHT_LAND } from '../../vendor/scm/lib/fleet-map-view';
import { useIsDarkTheme } from '../../lib/theme';
import { STOP_STATUS_COLOR, STOP_STATUS_LABEL, type StopStatus } from '../../vendor/scm/lib/delivery-stop-status';
import type { VehiclePosition } from '../../vendor/scm/lib/vehicle-positions';
import { noLorryPinSvg, pathKey, routeSegments, runSequence, segmentPaths, type RouteSegments } from '../../vendor/scm/lib/route-segments';
import { useRoadPaths } from '../../vendor/scm/lib/lorry-routes-queries';
import { LORRY_BOX_PX, LORRY_ICON_PX, lorryBoxUrl, lorryBoxViewSticky, lorryMotionOf, lorryStateOf, type LorryBoxView, lorryTagText, lorryTopIconUrl } from '../../vendor/scm/lib/lorry-icon';

const MAPS_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;

export function useMapPanelOpen(pageKey: string): [boolean, (open: boolean) => void] {
  const storageKey = `dmap-open.${pageKey}.v1`;
  const [open, setOpen] = useState<boolean>(() => {
    try { return window.localStorage.getItem(storageKey) !== '0'; } catch { return true; }
  });
  const set = (next: boolean) => {
    setOpen(next);
    try { window.localStorage.setItem(storageKey, next ? '1' : '0'); } catch { }
  };
  return [open, set];
}

/* ── Compact-columns persistence (owner bug 2026-08-08: "已经添加了 column
   可是它却没有出来" — the map-open narrowing overrode the Columns panel).
   The narrowing is now a DEFAULT, not a lock: this toggle starts ON, persists
   per page like the open/closed pref, renders as a visible pill on the panel
   header, and the page switches it OFF the moment the user makes an explicit
   column choice while the map is open (their picks win instantly). */
export function useMapCompactColumns(pageKey: string): [boolean, (on: boolean) => void] {
  const storageKey = `dmap-compact.${pageKey}.v1`;
  const [on, setOn] = useState<boolean>(() => {
    try { return window.localStorage.getItem(storageKey) !== '0'; } catch { return true; }
  });
  const set = (next: boolean) => {
    setOn(next);
    try { window.localStorage.setItem(storageKey, next ? '1' : '0'); } catch { }
  };
  return [on, set];
}

export type DeliveryMapDepot = { lat: number; lng: number; label?: string | null };

type OverlayProps = {
  pins: MapPin[];
  routes: MapRoute[];
  depot: DeliveryMapDepot | null;
  focus: MapFocus | null;
  selectedRef: string | null;
  emphasisRouteId: string | null;
  regionKey: string | null;
  viewKey: string;
  plateTags: boolean;
  fleetTheme: FleetTheme | null;
  fitRefs: readonly string[] | null;
  onPinClick?: (ref: string) => void;
  onRouteClick?: (routeId: string) => void;
  onHoverRef?: (ref: string | null) => void;
  onMapTypeChange?: (mapTypeId: string) => void;
  statusByRef: Map<string, StopStatus> | null;
  ringStops: boolean;
  zoomBands: boolean;
  vehicles: VehiclePosition[];
  onVehicleClick?: (v: VehiclePosition) => void;
  onHoverRoute: (routeId: string | null) => void;
  hoverRouteId: string | null;
  onHoverVehicle: (key: string | null) => void;
  actualPathByRoute: ReadonlyMap<string, MapLatLng[]> | null;
  followVehicleKey: string | null;
  doneStatusByRef: Map<string, StopStatus> | null;
  deliveredAtByRef: ReadonlyMap<string, string> | null;
};

function lineOptions(color: string, style: LineStyle, arrows: boolean): google.maps.PolylineOptions {
  const d = dashOf(style.weight);
  const dash = { icon: { path: d.path, strokeColor: color, strokeOpacity: style.opacity, scale: d.scale }, offset: '0', repeat: `${d.repeatPx}px` };
  const arrow = { icon: { path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW, scale: 2.4, fillColor: style.dashed ? color : '#ffffff', fillOpacity: 1, strokeColor: style.dashed ? '#ffffff' : color, strokeWeight: 1 }, offset: '30px', repeat: '90px' };
  return {
    strokeColor: color,
    strokeOpacity: style.dashed ? 0 : style.opacity,
    strokeWeight: style.weight,
    icons: [...(style.dashed ? [dash] : []), ...(arrows ? [arrow] : [])],
  };
}

/** The key to the route lines, shown whenever lines are drawn (owner 2026-12-10). Driven only exists where done stops or GPS do. */
function LineKey({ driven }: { driven: boolean }) {
  return (
    <>
      {driven && (
        <span className="inline-flex items-center gap-1">
          <svg width="24" height="8" aria-hidden="true"><line x1="1" y1="4" x2="23" y2="4" stroke="currentColor" strokeWidth="4" strokeLinecap="round" /></svg>
          Driven
        </span>
      )}
      <span className="inline-flex items-center gap-1">
        <svg width="24" height="8" aria-hidden="true"><line x1="1" y1="4" x2="23" y2="4" stroke="currentColor" strokeWidth="2" strokeDasharray="6 4" /></svg>
        Still to drive (next stops)
      </span>
      <span className="inline-flex items-center gap-1">
        <svg width="24" height="8" aria-hidden="true"><line x1="1" y1="4" x2="23" y2="4" stroke="currentColor" strokeOpacity="0.4" strokeWidth="2" strokeDasharray="6 4" /></svg>
        Back to warehouse
      </span>
    </>
  );
}

const SELECTED_STOP_ZOOM = 14;

type LorryMark = {
  marker: google.maps.Marker; heard: google.maps.MapsEventListener[]; v: VehiclePosition; routeId: string | null;
  iconUrl: string; tagSig: string; hovering: boolean; stackId: string | null; stackOpen: boolean;
  at: MapLatLng; to: MapLatLng; heading: number | null; view: LorryBoxView | null; changedAt: number; ms: number;
  coast: { pts: MapLatLng[]; totalM: number; start: number; kmh: number } | null;
};

function PanelOverlay({
  pins, routes, depot, focus, selectedRef, emphasisRouteId, regionKey, viewKey, fitRefs, plateTags, fleetTheme,
  onPinClick, onRouteClick, onHoverRef, onMapTypeChange, statusByRef, ringStops, zoomBands, vehicles, onVehicleClick,
  onHoverRoute, onHoverVehicle, actualPathByRoute, followVehicleKey, doneStatusByRef, deliveredAtByRef, hoverRouteId,
}: OverlayProps) {
  const map = useMap();
  const { segsByRoute, seqByRoute } = useMemo(() => {
    const segs = new Map<string, RouteSegments>();
    const seqs = new Map<string, Map<number, number>>();
    for (const r of routes) {
      if (r.roadPath === undefined) continue;
      const doneAt = (x: string) => (doneStatusByRef?.get(x) === 'done' ? deliveredAtByRef?.get(x) ?? null : null);
      const stops = r.stops.map((st) => {
        const refs = st.spotRefs ?? [st.ref];
        const times = refs.flatMap((x) => { const t = deliveredAtByRef?.get(x); return t ? [t] : []; }).sort();
        return { lat: st.lat, lng: st.lng, order: st.order, done: refs.every((x) => doneStatusByRef?.get(x) === 'done'), doneAt: times.at(-1) ?? null };
      });
      segs.set(r.id, routeSegments(r.depot, stops, false));
      seqs.set(r.id, runSequence(r.stops.flatMap((st) => {
        const orders = st.pinLabel ? st.pinLabel.split(',').map((n) => Number(n.trim())) : [st.order];
        const refs = st.spotRefs ?? [st.ref];
        return orders.map((order, i) => { const ref = refs[i] ?? st.ref; return { order, done: doneStatusByRef?.get(ref) === 'done', doneAt: doneAt(ref) }; });
      })));
    }
    return { segsByRoute: segs, seqByRoute: seqs };
  }, [routes, doneStatusByRef, deliveredAtByRef]);
  const pathRequests = useMemo(() => {
    const byKey = new Map<string, { key: string; points: MapLatLng[] }>();
    for (const sg of segsByRoute.values()) for (const pts of [sg.driven, sg.toGo, sg.back]) if (pts) byKey.set(pathKey(pts), { key: pathKey(pts), points: pts });
    return [...byKey.values()];
  }, [segsByRoute]);
  const roads = useRoadPaths(pathRequests);
  const objectsRef = useRef<Array<{ setMap: (m: google.maps.Map | null) => void }>>([]);
  const listenersRef = useRef<google.maps.MapsEventListener[]>([]);
  const linesRef = useRef<Array<{ routeId: string; line: google.maps.Polyline; color: string; base: LineStyle; style: LineStyle; arrows: boolean; z: number; flows: boolean; toGo: boolean; under: Array<{ line: google.maps.Polyline; extra: number; opacity: number }> }>>([]);
  const orderRef = useRef<Map<string, string[]>>(new Map());
  const pathsRef = useRef<Map<string, google.maps.LatLngLiteral[][]>>(new Map());
  const flowSinceRef = useRef<Map<string, number>>(new Map());
  const ghostsRef = useRef<Array<{ line: google.maps.Polyline; since: number }>>([]);

  const [zoomBucket, setZoomBucket] = useState<number>(11);
  useEffect(() => {
    if (!map) return;
    const l = map.addListener('idle', () => {
      const z = Math.floor(map.getZoom() ?? 11);
      setZoomBucket((cur) => (cur === z ? cur : z));
    });
    return () => l.remove();
  }, [map]);

  useEffect(() => {
    if (!map || !onMapTypeChange) return;
    onMapTypeChange(String(map.getMapTypeId() ?? 'roadmap'));
    const l = map.addListener('maptypeid_changed', () =>
      onMapTypeChange(String(map.getMapTypeId() ?? 'roadmap')));
    return () => l.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one listener per map; the caller passes a new callback every render
  }, [map]);

  const fitBase = useMemo(
    () => JSON.stringify([
      viewKey,
      pins.map((p) => p.ref),
      routes.map((r) => [r.id, r.stops.length]),
      depot ? [depot.lat, depot.lng] : null,
      fitRefs,
    ]),
    [viewKey, pins, routes, depot, fitRefs],
  );
  const fitFocus = focus?.routeId ?? null;
  const fitSig = `${fitBase}|${fitFocus ?? ''}`;
  const appliedFitRef = useRef<{ base: string; focus: string | null } | null>(null);
  const roadSig = routes.map((r) => `${r.roadPath?.length ?? 0}:${actualPathByRoute?.get(r.id)?.length ?? 0}`).join(',');

  const routesRef = useRef(routes);
  routesRef.current = routes;
  const actualRef = useRef(actualPathByRoute);
  actualRef.current = actualPathByRoute;
  const followRef = useRef(followVehicleKey);
  followRef.current = followVehicleKey;
  const lateRouteKey = routes.filter((r) => r.stops.some((st) => (st.spotRefs ?? [st.ref]).some((x) => doneStatusByRef?.get(x) === 'overdue'))).map((r) => r.id).join('|');
  const lorryMarksRef = useRef(new Map<string, LorryMark>());
  const vehicleClickRef = useRef(onVehicleClick);
  vehicleClickRef.current = onVehicleClick;
  const [openStack, setOpenStack] = useState<string | null>(null);
  useEffect(() => {
    if (!map) return;
    const l = map.addListener('click', () => setOpenStack(null));
    return () => l.remove();
  }, [map]);
  const routeColorKey = routes.map((r) => `${r.id}:${r.color}`).join(',');
  useEffect(() => {
    const marks = lorryMarksRef.current;
    return () => {
      for (const m of marks.values()) {
        for (const l of m.heard) l.remove();
        m.marker.setMap(null);
      }
      marks.clear();
    };
  }, [map]);
  useEffect(() => {
    if (!map || typeof google === 'undefined') return;
    const marks = lorryMarksRef.current;
    const seen = new Set<string>();
    const lateRouteIds = lateRouteKey.split('|');
    const pickedRouteId = focus?.routeId ?? null;
    const standing = (v: VehiclePosition) => (lorryStateOf(v) === 'off' || (v.speedKmh ?? 0) < 3) && (pickedRouteId == null || routeOfVehicle(routesRef.current, v)?.id !== pickedRouteId);
    const reachM = stackReachM(map.getZoom() ?? 12, vehicles[0]?.lat ?? 3, LORRY_BOX_PX.w);
    const stacks = fleetTheme ? parkedStacks(vehicles.map((v) => ({ key: v.key, label: v.label, lat: v.lat, lng: v.lng, parked: standing(v) })), reachM) : new Map<string, never>();
    const gliding: Array<{ mark: LorryMark; pts: MapLatLng[] | null; start: number; ms: number; shown: number | null; hold: boolean; coastKmh: number | null; icon: (heading: number | null, view: LorryBoxView) => google.maps.Icon }> = [];
    for (const v of vehicles) {
      seen.add(v.key);
      const at = fmtTime(v.recordedAt);
      const routeId = routeOfVehicle(routesRef.current, v)?.id ?? null;
      const color = routeOfVehicle(routesRef.current, v)?.color ?? '#334155';
      const target = { lat: v.lat, lng: v.lng };
      const now = performance.now();
      const was = marks.get(v.key) ?? null;
      const retargeted = was == null || was.to.lat !== target.lat || was.to.lng !== target.lng;
      const ms = was == null ? LORRY_GLIDE.firstMs : retargeted ? Math.min(LORRY_GLIDE.maxMs, Math.max(LORRY_GLIDE.minMs, now - was.changedAt)) : was.ms;
      const from = was?.at ?? target;
      const hop = glideMetres(from, target);
      const keepCoast = !retargeted && was.coast != null;
      const settles = retargeted && was?.coast != null && hop <= LORRY_COAST.holdHeadingM;
      const glides = fleetTheme != null && was != null && !keepCoast && hop > LORRY_GLIDE.minMoveM && hop <= LORRY_GLIDE.maxJumpM;
      const pts = !glides ? null : settles ? [from, target] : glideRoute(actualRef.current?.get(routeId ?? '') ?? null, from, target);
      const heading = keepCoast || settles ? was.heading ?? v.heading : pts ? glideAt(pts, 0).heading ?? was?.heading ?? v.heading : was != null && hop <= LORRY_GLIDE.minMoveM ? was.heading ?? v.heading : v.heading;
      const view = lorryBoxViewSticky(heading, was?.view ?? null, LORRY_GLIDE.viewSlackDeg);
      const position = pts || keepCoast ? from : target;
      const state = lorryStateOf(v);
      const motion = lorryMotionOf(v);
      const late = routeId != null && lateRouteIds.includes(routeId);
      const title = `${v.label} · ${v.source === 'gps' ? 'Tracker' : 'Phone'} fix ${at} (${Math.max(0, Math.round((Date.now() - Date.parse(v.recordedAt)) / 60_000))} min ago)${state === 'off' ? ' · engine off' : motion === 'idle' ? ' · standing, engine on' : ''}${late ? ' · has a late stop' : ''}`;
      const half = LORRY_ICON_PX / 2;
      const far = !!zoomBands && zoomBandOf(zoomBucket) === 'far';
      const showTag = plateTags || !far;
      const stack = stacks.get(v.key) ?? null;
      const stackOpen = stack != null && openStack === stack.id;
      const stackHead = stack != null && !stackOpen && stack.index === 0;
      const shift = stack != null && stackOpen ? (stack.index - (stack.size - 1) / 2) * LORRY_BOX_PX.w * 0.85 : 0;
      const tagText = stackHead ? `${stack.size} lorries here` : far ? v.label : lorryTagText(v.label, v.recordedAt, state, Date.now());
      const tagColor = fleetTheme === 'night' ? (state === 'off' ? '#9aa7a2' : '#ffffff') : state === 'off' ? '#4b5563' : color;
      const tagClass = fleetTheme === 'night' ? 'map-halo-label-night' : 'map-halo-label';
      const tagSig = showTag ? `${tagText}|${tagColor}|${tagClass}` : '';
      const iconOf = (h: number | null, vw: LorryBoxView): google.maps.Icon => ({
        url: fleetTheme ? lorryBoxUrl(color, h, motion, vw, late) : lorryTopIconUrl(color, h, state),
        scaledSize: fleetTheme ? new google.maps.Size(LORRY_BOX_PX.w, LORRY_BOX_PX.h) : new google.maps.Size(LORRY_ICON_PX, LORRY_ICON_PX),
        anchor: fleetTheme ? new google.maps.Point(LORRY_BOX_PX.w / 2 - shift, LORRY_BOX_PX.h / 2) : new google.maps.Point(half, half),
        labelOrigin: fleetTheme ? new google.maps.Point(LORRY_BOX_PX.w / 2, LORRY_BOX_PX.h + 6) : new google.maps.Point(half, LORRY_ICON_PX + 6),
      });
      const icon = iconOf(heading, view);
      const iconSig = `${icon.url}|${shift}`;
      let mark = was;
      if (mark == null) {
        const made: LorryMark = { marker: new google.maps.Marker({ position, map, icon }), heard: [], v, routeId, iconUrl: iconSig, tagSig: '', hovering: false, stackId: null, stackOpen: false, at: position, to: target, heading, view, changedAt: now, ms, coast: null };
        made.heard.push(made.marker.addListener('click', () => (made.stackId != null && !made.stackOpen ? setOpenStack(made.stackId) : vehicleClickRef.current?.(made.v))));
        made.heard.push(made.marker.addListener('mouseover', () => { made.hovering = true; onHoverVehicle(made.v.key); onHoverRoute(made.routeId); }));
        made.heard.push(made.marker.addListener('mouseout', () => { made.hovering = false; onHoverVehicle(null); onHoverRoute(null); }));
        marks.set(v.key, made);
        mark = made;
      } else {
        mark.marker.setPosition(position);
        if (mark.iconUrl !== iconSig) mark.marker.setIcon(icon);
        if (retargeted) mark.changedAt = now;
      }
      Object.assign(mark, { v, routeId, iconUrl: iconSig, stackId: stack?.id ?? null, stackOpen, at: position, to: target, heading, view, ms });
      mark.marker.setTitle(stackHead ? `${stack.labels.join(', ')} · click to spread out` : title);
      mark.marker.setVisible(stack == null || stackOpen || stack.index === 0);
      mark.marker.setZIndex(state === 'off' ? 3990 : 4000);
      if (mark.tagSig !== tagSig) {
        mark.marker.setLabel(showTag ? { text: tagText, color: tagColor, fontWeight: 'bold', fontSize: '11px', className: tagClass } : null);
        mark.tagSig = tagSig;
      }
      if (retargeted) mark.coast = null;
      const coastKmh = fleetTheme != null && v.speedKmh != null && stack == null && !standing(v) && coasts({ speedKmh: v.speedKmh, ignition: v.ignition ?? null, recordedAt: v.recordedAt }, Date.now()) ? v.speedKmh : null;
      if (pts || coastKmh != null) gliding.push({ mark, pts, start: now, ms, shown: null, hold: settles, coastKmh, icon: iconOf });
    }
    for (const [key, m] of marks) {
      if (seen.has(key)) continue;
      if (m.hovering) { onHoverVehicle(null); onHoverRoute(null); }
      for (const l of m.heard) l.remove();
      m.marker.setMap(null);
      marks.delete(key);
    }
    let raf = 0;
    const tick = (t: number) => {
      let moving = false;
      for (const g of gliding) {
        const k = g.pts ? Math.min(1, Math.max(0, (t - g.start) / g.ms)) : 1;
        let p: { lat: number; lng: number; heading: number | null } | null = g.pts && (k < 1 || g.coastKmh == null) ? glideAt(g.pts, k) : null;
        if (p == null && g.coastKmh != null) {
          if (g.mark.coast == null) {
            const plan = linesRef.current.find((l) => l.toGo && l.routeId === g.mark.routeId)?.line.getPath().getArray().map((q) => ({ lat: q.lat(), lng: q.lng() })) ?? null;
            const ahead = coastPath(plan, g.mark.to);
            if (ahead == null) { g.coastKmh = null; continue; }
            g.mark.coast = { pts: ahead, totalM: pathMetres(ahead), start: t, kmh: g.coastKmh };
            g.hold = false;
          }
          const c = g.mark.coast;
          const share = coastShare(c.totalM, c.kmh, t - c.start);
          p = glideAt(c.pts, share);
          if (share < 1 && t - c.start < LORRY_COAST.maxMs) moving = true;
        }
        if (p == null) continue;
        g.mark.at = { lat: p.lat, lng: p.lng };
        g.mark.marker.setPosition(g.mark.at);
        if (followRef.current === g.mark.v.key) {
          const b = map.getBounds();
          const ne = b?.getNorthEast();
          const sw = b?.getSouthWest();
          if (ne && sw) {
            const padLat = (ne.lat() - sw.lat()) * 0.2;
            const padLng = (ne.lng() - sw.lng()) * 0.2;
            const inside = p.lat < ne.lat() - padLat && p.lat > sw.lat() + padLat && p.lng < ne.lng() - padLng && p.lng > sw.lng() + padLng;
            if (!inside) map.panTo(g.mark.at);
          }
        }
        if (p.heading != null && !g.hold) {
          const vw = lorryBoxViewSticky(p.heading, g.mark.view, LORRY_GLIDE.viewSlackDeg);
          const step = Math.round(p.heading / 10);
          if (vw !== g.mark.view || step !== g.shown) {
            const icon = g.icon(p.heading, vw);
            if (`${icon.url}|0` !== g.mark.iconUrl) g.mark.marker.setIcon(icon);
            g.mark.iconUrl = `${icon.url}|0`;
          }
          g.mark.view = vw;
          g.mark.heading = p.heading;
          g.shown = step;
        }
        if (k < 1) moving = true;
      }
      if (moving) raf = requestAnimationFrame(tick);
    };
    if (gliding.length > 0) raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- markers update when the lorries move; the hover callbacks are state setters
  }, [map, vehicles, zoomBucket, zoomBands, routeColorKey, plateTags, fleetTheme, openStack, focus?.routeId, lateRouteKey]);

  useEffect(() => {
    if (!map || typeof google === 'undefined') return;
    for (const l of listenersRef.current) l.remove();
    listenersRef.current = [];
    for (const o of objectsRef.current) o.setMap(null);
    objectsRef.current = [];
    linesRef.current = [];
    onHoverRoute(null);

    const fitPoints: google.maps.LatLngLiteral[] = [];
    const extend = (p: google.maps.LatLngLiteral, counts: boolean) => {
      if (counts) fitPoints.push(p);
    };

    const focused = focus?.routeId ?? null;
    const focusRefs = new Set(focus?.refs ?? []);
    const emphasis = focused ?? emphasisRouteId;
    const emphasisRefs = focused != null
      ? focusRefs
      : new Set(routes.find((r) => r.id === emphasisRouteId)?.allRefs ?? []);
    const onRouteRefs = new Set<string>();
    for (const r of routes) for (const s of r.stops) onRouteRefs.add(s.ref);

    const statusOf = (ref: string): StopStatus | null => statusByRef?.get(ref) ?? null;


    if (depot) {
      const d = { lat: depot.lat, lng: depot.lng };
      extend(d, focused == null);
      const marker = new google.maps.Marker({
        position: d,
        map,
        title: depot.label ? `Depot — ${depot.label}` : 'Depot',
        zIndex: 2000,
        label: { text: 'D', color: '#ffffff', fontWeight: 'bold', fontSize: '11px' },
        icon: {
          path: google.maps.SymbolPath.CIRCLE,
          scale: 12,
          fillColor: '#0c3f39',
          fillOpacity: emphasis == null ? 1 : 0.55,
          strokeColor: '#ffffff',
          strokeWeight: 2,
        },
      });
      objectsRef.current.push(marker);
    }

    const wirePinEvents = (marker: google.maps.Marker, ref: string, routeId: string | null) => {
      if (onPinClick) listenersRef.current.push(marker.addListener('click', () => onPinClick(ref)));
      if (onHoverRef) {
        listenersRef.current.push(marker.addListener('mouseover', () => onHoverRef(ref)));
        listenersRef.current.push(marker.addListener('mouseout', () => onHoverRef(null)));
      }
      if (routeId) {
        listenersRef.current.push(marker.addListener('mouseover', () => onHoverRoute(routeId)));
        listenersRef.current.push(marker.addListener('mouseout', () => onHoverRoute(null)));
      }
    };

    for (const route of routes) {
      const dimmed = emphasis != null && route.id !== emphasis;
      const countsForFit = !(focused != null && route.id !== focused);
      const opacity = dimmed ? 0.2 : 1;
      const path: google.maps.LatLngLiteral[] = [];
      if (route.depot) path.push({ lat: route.depot.lat, lng: route.depot.lng });
      for (const s of route.stops) {
        const p = { lat: s.lat, lng: s.lng };
        path.push(p);
        extend(p, countsForFit);
        if (s.covered) continue;
        const spotRefs = s.spotRefs ?? [s.ref];
        const seq = seqByRoute.get(route.id);
        const renum = (o: number) => String(seq?.get(o) ?? o);
        const pinText = s.pinLabel ? s.pinLabel.split(',').map((n) => renum(Number(n.trim()))).join(', ') : renum(s.order);
        const isSel = selectedRef != null && spotRefs.includes(selectedRef);
        const st = statusOf(s.ref);
        let fillColor: string; let strokeColor: string; let strokeWeight: number; let labelColor: string;
        if (ringStops) {
          const delivered = st === 'done';
          const ring = st === 'overdue' ? STOP_STATUS_COLOR.overdue : route.color;
          fillColor = delivered ? route.color : fleetTheme === 'night' ? '#0d1613' : '#ffffff';
          strokeColor = isSel ? '#111111' : ring;
          strokeWeight = isSel || !delivered ? 3.5 : 2;
          labelColor = delivered || fleetTheme === 'night' ? '#ffffff' : ring;
        } else {
          fillColor = st ? STOP_STATUS_COLOR[st] : route.color;
          strokeColor = isSel ? '#111111' : st ? route.color : '#ffffff';
          strokeWeight = isSel || st ? 3 : 2;
          labelColor = '#ffffff';
        }
        const look = stopLook(zoomBands ? zoomBandOf(zoomBucket) : 'mid', { late: (doneStatusByRef?.get(s.ref) ?? st) === 'overdue', selected: isSel });
        if (fleetTheme && !dimmed && !look.dot) {
          objectsRef.current.push(new google.maps.Marker({
            position: p, map, clickable: false, zIndex: 499,
            icon: { path: google.maps.SymbolPath.CIRCLE, scale: (isSel ? 15 : 12) + (pinText.length > 3 ? 4 : 0) + 6, fillColor: st === 'overdue' ? STOP_STATUS_COLOR.overdue : route.color, fillOpacity: FLEET_LINE.glowOpacity[fleetTheme], strokeOpacity: 0, strokeWeight: 0 },
          }));
        }
        const marker = new google.maps.Marker({
          position: p,
          map,
          title: `${route.title} · ${s.pinLabel ? `Stops ${pinText} (same address)` : `${pinText}.`} ${s.label}${s.windowLabel ? ` (${s.windowLabel})` : ''}${s.approximate ? ' · approximate location (postcode area)' : ''}`,
          zIndex: isSel ? 3000 : dimmed ? 1 : 500,
          label: look.dot ? null : { text: pinText, color: labelColor, fontWeight: 'bold', fontSize: pinText.length > 3 ? '10px' : '12px' },
          icon: {
            path: google.maps.SymbolPath.CIRCLE,
            scale: look.dot ? 5 : (isSel ? 15 : 12) + (pinText.length > 3 ? 4 : 0),
            fillColor,
            fillOpacity: opacity,
            strokeColor,
            strokeWeight: look.dot ? Math.min(strokeWeight, 2.5) : strokeWeight,
          },
        });
        objectsRef.current.push(marker);
        if (look.label && !dimmed) {
          objectsRef.current.push(new google.maps.Marker({
            position: p, map, clickable: false, zIndex: isSel ? 3001 : 501,
            label: { text: stopLabelText(s), color: fleetTheme === 'night' ? '#e8efe9' : '#0f172a', fontWeight: '600', fontSize: '11px', className: fleetTheme === 'night' ? 'map-halo-label-night' : 'map-halo-label' },
            icon: { path: 'M 0 0', scale: 1, strokeOpacity: 0, labelOrigin: new google.maps.Point(0, 28) },
          }));
        }
        wirePinEvents(marker, s.ref, route.id);
      }
      if (route.depot && route.stops.length > 0) path.push({ lat: route.depot.lat, lng: route.depot.lng });
      if (path.length >= 2) {
        const onRoads = (route.roadPath?.length ?? 0) >= 2;
        const hovered = !dimmed && emphasisRouteId === route.id;
        const fleet = fleetTheme != null;
        const sized = (st: LineStyle): LineStyle => dimmed
          ? { weight: fleet ? FLEET_LINE.dimWeight : ROUTE_LINE.dimWidth, opacity: fleet ? FLEET_LINE.dimOpacity : ROUTE_LINE.dimOpacity, dashed: st.dashed }
          : hovered ? { ...st, weight: st.weight * (fleet ? FLEET_LINE.pickedGrow : ROUTE_LINE.hoverWidth / ROUTE_LINE.width) } : st;
        const lineColor = fleet && dimmed ? FLEET_LINE.dimColor : route.color;
        const actual = actualPathByRoute?.get(route.id) ?? null;
        const done = route.stops.map((st) => ({ lat: st.lat, lng: st.lng, order: st.order, done: (st.spotRefs ?? [st.ref]).every((r) => doneStatusByRef?.get(r) === 'done') }));
        const styleOf: Record<'driven' | 'toGo' | 'back', { style: LineStyle; z: number }> = fleet
          ? { driven: { style: FLEET_LINE.driven, z: 110 }, toGo: { style: FLEET_LINE.toGo, z: 100 }, back: { style: FLEET_LINE.back, z: 90 } }
          : { driven: { style: ACTUAL_STYLE, z: 110 }, toGo: { style: PLAN_STYLE, z: 100 }, back: { style: BACK_STYLE, z: 90 } };
        const segs = segsByRoute.get(route.id);
        const lines = (segs ? segmentPaths(segs, actual, roads) : routeLines(planPathOf(route.roadPath, path), done, actual)).map((l) => ({ path: l.path, ...styleOf[l.kind] }));
        const arrowsOn = (st: LineStyle) => !dimmed && st !== styleOf.back.style && zoomBucket >= ARROW_MIN_ZOOM;
        for (const ln of lines) {
          const z = dimmed ? 1 : hovered ? ln.z + 50 : ln.z;
          const under = (fleetTheme && !dimmed && !ln.style.dashed
            ? [
              { color: route.color, extra: FLEET_LINE.glowExtra, opacity: FLEET_LINE.glowOpacity[fleetTheme], z: z - 2 },
              { color: FLEET_LINE.casing[fleetTheme], extra: FLEET_LINE.casingExtra, opacity: FLEET_LINE.casingOpacity, z: z - 1 },
            ]
            : []
          ).map((u) => ({
            line: new google.maps.Polyline({ path: ln.path, map, geodesic: !onRoads, clickable: false, strokeColor: u.color, strokeOpacity: u.opacity, strokeWeight: sized(ln.style).weight + u.extra, zIndex: u.z }),
            extra: u.extra,
            opacity: u.opacity,
          }));
          for (const u of under) objectsRef.current.push(u.line);
          const line = new google.maps.Polyline({
            ...lineOptions(lineColor, sized(ln.style), arrowsOn(ln.style)),
            path: ln.path,
            map,
            geodesic: !onRoads,
            zIndex: z,
          });
          objectsRef.current.push(line);
          linesRef.current.push({ routeId: route.id, line, color: lineColor, base: ln.style, style: sized(ln.style), arrows: arrowsOn(ln.style), z, flows: fleet && !dimmed && ln.style === styleOf.toGo.style, toGo: ln.style === styleOf.toGo.style, under });
          if (onRouteClick) listenersRef.current.push(line.addListener('click', () => onRouteClick(route.id)));
          listenersRef.current.push(line.addListener('mouseover', () => onHoverRoute(route.id)));
          listenersRef.current.push(line.addListener('mouseout', () => onHoverRoute(null)));
        }
      }
    }

    if (fleetTheme) {
      const now = performance.now();
      const nextPaths = new Map<string, google.maps.LatLngLiteral[][]>();
      for (const l of linesRef.current) nextPaths.set(l.routeId, [...(nextPaths.get(l.routeId) ?? []), (l.line.getPath().getArray()).map((q) => ({ lat: q.lat(), lng: q.lng() }))]);
      for (const route of routes) {
        const order = route.stops.map((st) => st.ref);
        if (stopOrderChanged(orderRef.current.get(route.id) ?? null, order)) {
          flowSinceRef.current.set(route.id, now);
          for (const old of pathsRef.current.get(route.id) ?? []) {
            ghostsRef.current.push({
              line: new google.maps.Polyline({ path: old, map, clickable: false, strokeColor: FLEET_LINE.dimColor, strokeOpacity: 0.7, strokeWeight: 3, zIndex: 80 }),
              since: now,
            });
          }
        }
        orderRef.current.set(route.id, order);
      }
      pathsRef.current = nextPaths;
    }

    const plainPins = pins.filter((p) => !onRouteRefs.has(p.ref));
    const selPin = selectedRef != null ? plainPins.find((p) => p.ref === selectedRef) ?? null : null;
    const { clusters, singles } = clusterPins(
      selPin ? plainPins.filter((p) => p.ref !== selPin.ref) : plainPins,
      zoomBucket,
    );
    const pinByRef = new Map(plainPins.map((p) => [p.ref, p]));
    const noLorryLook = segsByRoute.size > 0;

    const drawPlainPin = (pin: MapPin) => {
      const dimmed = emphasis != null && !emphasisRefs.has(pin.ref);
      const countsForFit = !(focused != null && !focusRefs.has(pin.ref));
      const p = { lat: pin.lat, lng: pin.lng };
      extend(p, countsForFit);
      const isSel = selectedRef != null && pin.ref === selectedRef;
      const dot = statusOf(pin.ref) ? STOP_STATUS_COLOR[statusOf(pin.ref) as StopStatus] : pin.color;
      const marker = new google.maps.Marker({
        position: p,
        map,
        title: `${pin.card.soDocNo}${pin.card.customer ? ` — ${pin.card.customer}` : ''}${noLorryLook ? ' · on no lorry yet' : ''}`,
        zIndex: isSel ? 3000 : dimmed ? 1 : 400,
        opacity: dimmed ? 0.35 : 1,
        label: noLorryLook && !fleetTheme && zoomBucket >= 12 ? { text: 'No lorry', color: '#4b5563', fontWeight: 'bold', fontSize: '10px', className: 'map-halo-label' } : undefined,
        icon: noLorryLook ? {
          url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(noLorryPinSvg(dot, isSel))}`,
          scaledSize: new google.maps.Size(isSel ? 30 : 24, isSel ? 30 : 24),
          anchor: new google.maps.Point(isSel ? 15 : 12, isSel ? 15 : 12),
          labelOrigin: new google.maps.Point(isSel ? 15 : 12, isSel ? 40 : 34),
        } : {
          path: google.maps.SymbolPath.CIRCLE,
          scale: isSel ? 12 : 8,
          fillColor: statusOf(pin.ref) ? STOP_STATUS_COLOR[statusOf(pin.ref) as StopStatus] : pin.color,
          fillOpacity: dimmed ? 0.25 : 0.95,
          strokeColor: isSel ? '#111111' : '#ffffff',
          strokeWeight: isSel ? 3 : 1.5,
        },
      });
      objectsRef.current.push(marker);
      wirePinEvents(marker, pin.ref, null);
    };

    for (const pin of singles) drawPlainPin(pin);
    if (selPin) drawPlainPin(selPin);

    for (const cluster of clusters) {
      const dimmed = emphasis != null && !cluster.refs.some((r) => emphasisRefs.has(r));
      const countsForFit = !(focused != null && !cluster.refs.some((r) => focusRefs.has(r)));
      const p = { lat: cluster.lat, lng: cluster.lng };
      for (const ref of cluster.refs) {
        const member = pinByRef.get(ref);
        if (member) extend({ lat: member.lat, lng: member.lng }, countsForFit);
      }
      const marker = new google.maps.Marker({
        position: p,
        map,
        title: `${cluster.count} orders${noLorryLook ? ' on no lorry yet' : ''} — click to zoom in`,
        zIndex: dimmed ? 1 : 450,
        label: { text: String(cluster.count), color: '#ffffff', fontWeight: 'bold', fontSize: '12px' },
        icon: {
          path: google.maps.SymbolPath.CIRCLE,
          scale: cluster.count >= 10 ? 18 : 15,
          fillColor: noLorryLook ? '#6b7280' : cluster.color,
          fillOpacity: dimmed ? 0.25 : 0.92,
          strokeColor: '#ffffff',
          strokeWeight: 2,
        },
      });
      objectsRef.current.push(marker);
      listenersRef.current.push(marker.addListener('click', () => {
        const b = new google.maps.LatLngBounds();
        for (const ref of cluster.refs) {
          const member = pinByRef.get(ref);
          if (member) b.extend({ lat: member.lat, lng: member.lng });
        }
        if (!b.isEmpty()) {
          map.fitBounds(b, 56);
          google.maps.event.addListenerOnce(map, 'idle', () => {
            if ((map.getZoom() ?? 0) > FIT_MAX_ZOOM) map.setZoom(FIT_MAX_ZOOM);
          });
        }
      }));
    }

    const fitNow = { base: fitBase, focus: fitFocus };
    const refit = needsRefit(appliedFitRef.current, fitNow);
    appliedFitRef.current = fitNow;
    if (refit) {
      let pointsToFit = fitPoints;
      if (fitRefs) {
        const want = new Set(fitRefs);
        const zone = [
          ...routes.flatMap((r) => r.stops).filter((st) => want.has(st.ref)),
          ...pins.filter((pn) => want.has(pn.ref)),
        ].map((pt) => ({ lat: pt.lat, lng: pt.lng }));
        if (zone.length > 0) pointsToFit = zone;
      }
      const vp = viewportForPins(pointsToFit, regionKey);
      if (vp.kind === 'center') {
        map.setCenter(vp.center);
        map.setZoom(SINGLE_PIN_ZOOM);
      } else {
        map.fitBounds(new google.maps.LatLngBounds(
          { lat: vp.bounds.south, lng: vp.bounds.west },
          { lat: vp.bounds.north, lng: vp.bounds.east },
        ), 56);
        google.maps.event.addListenerOnce(map, 'idle', () => {
          if ((map.getZoom() ?? 0) > FIT_MAX_ZOOM) map.setZoom(FIT_MAX_ZOOM);
        });
      }
    }

    return () => {
      for (const l of listenersRef.current) l.remove();
      listenersRef.current = [];
      for (const o of objectsRef.current) o.setMap(null);
      objectsRef.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- routes and pins redraw through fitSig and roadSig; the arrays are new every render
  }, [map, fitSig, roadSig, selectedRef, zoomBucket, zoomBands, emphasisRouteId, statusByRef, doneStatusByRef, segsByRoute, seqByRoute, roads, fleetTheme]);

  useEffect(() => {
    if (!fleetTheme || typeof google === 'undefined') return;
    const picked = focus?.routeId ?? emphasisRouteId;
    let frame = 0;
    let drawnAt = 0;
    const tick = (t: number) => {
      frame = requestAnimationFrame(tick);
      if (t - drawnAt < 66) return;
      drawnAt = t;
      const now = performance.now();
      ghostsRef.current = ghostsRef.current.filter((g) => {
        const left = ghostFade(g.since, now);
        if (left <= 0) { g.line.setMap(null); return false; }
        g.line.setOptions({ strokeOpacity: 0.7 * left });
        return true;
      });
      for (const r of linesRef.current) {
        if (!r.flows) continue;
        const since = flowSinceRef.current.get(r.routeId);
        if (r.routeId !== picked && (since == null || ghostFade(since, now) <= 0)) continue;
        const d = dashOf(r.style.weight);
        const icons = lineOptions(r.color, r.style, r.arrows).icons ?? [];
        if (icons.length === 0) continue;
        icons[0]!.offset = `${((t / 1000) * FLEET_LINE.flowPxPerSec) % d.repeatPx}px`;
        r.line.set('icons', icons);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      for (const g of ghostsRef.current) g.line.setMap(null);
      ghostsRef.current = [];
    };
  }, [fleetTheme, focus, emphasisRouteId]);

  useEffect(() => {
    if (typeof google === 'undefined') return;
    const selected = focus?.routeId ?? emphasisRouteId;
    for (const r of linesRef.current) {
      const look = lineOnHover(r, hoverRouteId, selected);
      r.line.setOptions({ ...lineOptions(r.color, look.style, look.arrows), zIndex: look.z });
      for (const u of r.under) u.line.setOptions({ strokeWeight: look.style.weight + u.extra, strokeOpacity: look.style.opacity >= 0.9 ? u.opacity : 0 });
    }
  }, [hoverRouteId, focus, emphasisRouteId]);

  useEffect(() => {
    if (!map || !selectedRef) return;
    const inRoutes = routes.flatMap((r) => r.stops).find((s) => (s.spotRefs ?? [s.ref]).includes(selectedRef));
    const pin = inRoutes ?? pins.find((p) => p.ref === selectedRef);
    if (!pin) return;
    map.panTo({ lat: pin.lat, lng: pin.lng });
    if (fleetTheme && (map.getZoom() ?? 0) < SELECTED_STOP_ZOOM) map.setZoom(SELECTED_STOP_ZOOM);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pan only when the selection changes, not when stops reload
  }, [map, selectedRef]);

  return null;
}

function TrafficOverlay() {
  const map = useMap();
  useEffect(() => {
    if (!map) return;
    const layer = new google.maps.TrafficLayer();
    layer.setMap(map);
    return () => layer.setMap(null);
  }, [map]);
  return null;
}

export type DeliveryMapPanelProps = {
  title: string;
  onClose: () => void;
  headerControls?: ReactNode;
  pins: MapPin[];
  routes?: MapRoute[];
  depot?: DeliveryMapDepot | null;
  depotReason?: string | null;
  focus?: MapFocus | null;
  onRouteClick?: (routeId: string) => void;
  selectedRef?: string | null;
  onPinClick?: (ref: string) => void;
  totals?: { orders: number; sets: number; revenueSen: number } | null;
  regionKey?: string | null;
  viewKey?: string;
  zoneSummary?: ZoneSummary | null;
  onZoneClick?: (key: string | null) => void;
  activeZoneKey?: string | null;
  fitRefs?: readonly string[] | null;
  compactColumns?: boolean | null;
  onCompactColumnsChange?: (on: boolean) => void;
  ungeocoded?: Array<{ ref: string; label?: string; reason: string }>;
  serverConfigured?: boolean;
  isLoading?: boolean;
  mapHeight?: number;
  children?: ReactNode;
  statusByRef?: Map<string, StopStatus> | null;
  routeStopRings?: boolean;
  fleetLook?: boolean;
  vehicles?: VehiclePosition[];
  onVehicleClick?: (v: VehiclePosition) => void;
  actualPathByRoute?: ReadonlyMap<string, MapLatLng[]> | null;
  followVehicleKey?: string | null;
  lorryList?: boolean;
  deliveredAtByRef?: ReadonlyMap<string, string> | null;
  stopDurationByRef?: ReadonlyMap<string, string> | null;
  arrivalByRef?: ReadonlyMap<string, { estimate: string | null; actual: string | null; late: boolean }> | null;
  aboveMap?: ReactNode;
  className?: string;
  trafficToggle: boolean;
};

const NO_VEHICLES: VehiclePosition[] = [];
const LEGEND_LORRY = lorryTopIconUrl('#4b5563', 90, 'plain');

export function DeliveryMapPanel({
  title,
  onClose,
  headerControls,
  pins,
  routes = [],
  depot = null,
  depotReason = null,
  focus = null,
  onRouteClick,
  selectedRef = null,
  onPinClick,
  totals = null,
  regionKey = null,
  viewKey = '',
  zoneSummary = null,
  onZoneClick,
  activeZoneKey = null,
  fitRefs = null,
  compactColumns = null,
  onCompactColumnsChange,
  ungeocoded = [],
  serverConfigured = true,
  isLoading = false,
  mapHeight = 440,
  children,
  className,
  statusByRef = null,
  routeStopRings = false,
  fleetLook = false,
  vehicles = NO_VEHICLES,
  onVehicleClick,
  actualPathByRoute = null,
  followVehicleKey = null,
  lorryList = true,
  deliveredAtByRef = null,
  stopDurationByRef = null,
  arrivalByRef = null,
  aboveMap,
  trafficToggle,
}: DeliveryMapPanelProps) {
  const [colorBy, setColorBy] = useState<'status' | 'trip'>('status');
  const activeStatus = statusByRef && colorBy === 'status' ? statusByRef : null;
  const ringStops = routeStopRings && activeStatus != null;
  const statusCounts = useMemo(() => {
    const n: Record<StopStatus, number> = { done: 0, active: 0, overdue: 0, scheduled: 0 };
    for (const st of activeStatus?.values() ?? []) n[st] += 1;
    return n;
  }, [activeStatus]);
  const [failed, setFailed] = useState(false);
  const [hoverRef, setHoverRef] = useState<string | null>(null);
  const [legendHoverId, setLegendHoverId] = useState<string | null>(null);
  const [mapHoverRouteId, setMapHoverRouteId] = useState<string | null>(null);
  const [hoverVehicleKey, setHoverVehicleKey] = useState<string | null>(null);
  const [pinnedVehicleKey, setPinnedVehicleKey] = useState<string | null>(null);
  const shownVehicle = vehicles.find((v) => v.key === (hoverVehicleKey ?? pinnedVehicleKey)) ?? null;
  /* Which per-lorry rows have their stop-time windows expanded (owner 2026-11-04:
     the windows are secondary — a compact span shows on the row, per-stop times
     open on demand). */
  const [expandedRoutes, setExpandedRoutes] = useState<Set<string>>(() => new Set());
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFull(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [full]);
  const shownMapHeight: number | string = full ? 'max(440px, calc(100vh - 300px))' : mapHeight;
  const toggleRouteExpanded = (id: string) =>
    setExpandedRoutes((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  /* Roadmap declutter (owner addendum 2026-08-08): decluttered by default;
     the Labels toggle mirrors Satellite's checkbox (off = all labels off).
     Only shown while the ROADMAP layer is active — satellite keeps Google's
     own Labels checkbox untouched. */
  const [roadLabels, setRoadLabels] = useState(true);
  const [traffic, setTraffic] = useState(false);
  if (!trafficToggle && traffic) setTraffic(false);
  const [mapTypeId, setMapTypeId] = useState<string>('roadmap');
  const [satellite, setSatellite] = useState(false);
  const dark = useIsDarkTheme();
  const roadStyles = useMemo(
    () => (fleetLook ? fleetMapStyles(dark, roadLabels) : roadmapDeclutterStyles(roadLabels)) as google.maps.MapTypeStyle[],
    [roadLabels, fleetLook, dark],
  );

  const cardRef = hoverRef ?? selectedRef;
  const card = useMemo(() => {
    if (!cardRef) return null;
    return pins.find((p) => p.ref === cardRef)?.card ?? null;
  }, [pins, cardRef]);
  const cardArrival = cardRef ? arrivalByRef?.get(cardRef) ?? null : null;
  const cardStop = useMemo(() => {
    if (!cardRef) return null;
    for (const r of routes) {
      const s = r.stops.find((st) => st.ref === cardRef);
      if (s) return { title: r.title, order: s.order, windowLabel: s.windowLabel, approximate: s.approximate === true };
    }
    return null;
  }, [routes, cardRef]);

  const cardAt = useMemo(() => {
    if (!cardRef) return null;
    const pin = pins.find((p) => p.ref === cardRef);
    if (pin) return { lat: pin.lat, lng: pin.lng };
    const st = routes.flatMap((r) => r.stops).find((x) => x.ref === cardRef || (x.spotRefs ?? []).includes(cardRef));
    return st ? { lat: st.lat, lng: st.lng } : null;
  }, [pins, routes, cardRef]);

  const legend = useMemo(() => legendFromRoutes(routes), [routes]);

  const center = pins[0]
    ? { lat: pins[0].lat, lng: pins[0].lng }
    : depot
      ? { lat: depot.lat, lng: depot.lng }
      : { lat: 3.139, lng: 101.6869 };

  return (
    <aside
      data-full={full ? 'true' : undefined}
      className={full
        ? 'fixed inset-0 z-[60] overflow-y-auto bg-surface'
        : ['min-w-0 rounded-md border border-border bg-surface lg:sticky lg:top-4 lg:self-start lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto', className].filter(Boolean).join(' ')}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <MapPinIcon size={14} strokeWidth={1.75} className="text-ink-secondary" />
        <span className="text-[12.5px] font-semibold text-ink">{title}</span>
        {totals && (
          <span className="text-[11.5px] text-ink-muted">
            {totals.orders} order{totals.orders === 1 ? '' : 's'} · {totals.sets} sets · {fmtSen(totals.revenueSen)}
          </span>
        )}
        <span className="flex-1" />
        {statusByRef && (
          <span className="inline-flex overflow-hidden rounded-full border border-border text-[11px]" role="group" aria-label="Colour stops by">
            {(['status', 'trip'] as const).map((k) => (
              <button key={k} type="button" onClick={() => setColorBy(k)} aria-pressed={colorBy === k}
                className={colorBy === k ? 'bg-accent/10 px-2.5 py-0.5 font-semibold text-accent' : 'px-2.5 py-0.5 text-ink-secondary'}>
                {k === 'status' ? 'By status' : 'By trip'}
              </button>
            ))}
          </span>
        )}
        {compactColumns != null && onCompactColumnsChange && (
          <button
            type="button"
            onClick={() => onCompactColumnsChange(!compactColumns)}
            title={compactColumns
              ? 'The board shows only the essential columns while the map is open — click for your full column set (any change in the Columns panel also switches this off)'
              : 'Click to narrow the board to the essential columns while the map is open'}
            className={[
              'rounded-full border px-2.5 py-0.5 text-[11px]',
              compactColumns
                ? 'border-accent bg-accent/10 font-semibold text-accent'
                : 'border-border text-ink-secondary',
            ].join(' ')}
          >
            Compact columns
          </button>
        )}
        <button
          type="button"
          onClick={() => setFull((f) => !f)}
          title={full ? 'Back to the side panel (Esc)' : 'Full screen, with the replay, legend and lorry list'}
          aria-label={full ? 'Exit full screen' : 'Full screen'}
          aria-pressed={full}
          className="rounded p-1 text-ink-secondary hover:bg-surface-raised hover:text-ink"
        >
          {full ? <Minimize2 size={14} strokeWidth={1.75} /> : <Maximize2 size={14} strokeWidth={1.75} />}
        </button>
        <button
          type="button"
          onClick={() => { setFull(false); onClose(); }}
          title="Close the map — the board returns to full width"
          aria-label="Close map"
          className="rounded p-1 text-ink-secondary hover:bg-surface-raised hover:text-ink"
        >
          <X size={14} strokeWidth={1.75} />
        </button>
      </div>

      {headerControls && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          {headerControls}
        </div>
      )}

      {zoneSummary && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-1.5">
          {zoneSummary.entries.length === 0 && (
            <span className="text-[11.5px] text-ink-muted">No orders this day</span>
          )}
          {onZoneClick && zoneSummary.entries.length > 0 && (
            <button
              type="button"
              onClick={() => onZoneClick(null)}
              aria-pressed={activeZoneKey == null}
              className={['rounded-full border px-2 py-0.5 text-[11px]', activeZoneKey == null ? 'border-accent bg-accent/10 font-semibold text-accent' : 'border-transparent bg-surface-dim text-ink-secondary hover:bg-surface-raised'].join(' ')}
            >
              All
            </button>
          )}
          {zoneSummary.entries.map((e) => (onZoneClick ? (
            <button
              key={e.key}
              type="button"
              onClick={() => onZoneClick(e.key)}
              aria-pressed={activeZoneKey === e.key}
              title={`Fit the map to ${e.label}`}
              className={['rounded-full border px-2 py-0.5 text-[11px]', activeZoneKey === e.key ? 'border-accent bg-accent/10 font-semibold text-accent' : 'border-transparent bg-surface-dim text-ink-secondary hover:bg-surface-raised'].join(' ')}
            >
              {e.label} <span className="font-semibold text-ink">{e.count}</span>
            </button>
          ) : (
            <span key={e.key} className="rounded-full bg-surface-dim px-2 py-0.5 text-[11px] text-ink-secondary">
              {e.label} <span className="font-semibold text-ink">{e.count}</span>
            </span>
          )))}
          {zoneSummary.zeroCount > 0 && zoneSummary.entries.length > 0 && (
            <span className="text-[11px] text-ink-muted">rest 0</span>
          )}
        </div>
      )}

      {aboveMap && <div className="border-b border-border px-3 py-1.5">{aboveMap}</div>}
      <div className="relative">
        {!MAPS_KEY || failed ? (
          <div
            className="flex items-center justify-center border-b border-border bg-surface-dim px-6 text-center text-[12.5px] text-ink-muted"
            style={{ height: shownMapHeight }}
          >
            {failed
              ? 'The map could not load. Ask IT to check the Google Maps key.'
              : 'The map is not set up yet. Ask IT to add the Google Maps key. The board and its lists still work.'}
          </div>
        ) : (
          <APIProvider apiKey={MAPS_KEY} onError={() => setFailed(true)}>
            <GoogleMap
              defaultCenter={center}
              defaultZoom={11}
              gestureHandling="greedy"
              disableDefaultUI={false}
              fullscreenControl={false}
              streetViewControl={false}
              cameraControl={false}
              mapTypeControl={!fleetLook}
              mapTypeControlOptions={{ style: 2 as google.maps.MapTypeControlStyle }}
              {...(fleetLook ? { mapTypeId: satellite ? (roadLabels ? 'hybrid' : 'satellite') : 'roadmap', ...(dark ? { backgroundColor: NIGHT_LAND } : {}) } : {})}
              styles={roadStyles}
              style={{ width: '100%', height: shownMapHeight }}
            >
              <PanelOverlay
                pins={pins}
                routes={routes}
                depot={depot}
                focus={focus}
                selectedRef={selectedRef}
                emphasisRouteId={legendHoverId}
                hoverRouteId={mapHoverRouteId}
                regionKey={regionKey}
                viewKey={`${viewKey}|${full ? 'full' : 'side'}`}
                plateTags={fleetLook}
                fleetTheme={fleetLook ? (dark ? 'night' : 'day') : null}
                fitRefs={fitRefs}
                onPinClick={onPinClick}
                onRouteClick={onRouteClick}
                onHoverRef={setHoverRef}
                onMapTypeChange={setMapTypeId}
                statusByRef={activeStatus}
                ringStops={ringStops}
                zoomBands={routeStopRings}
                vehicles={vehicles}
                onVehicleClick={(v) => setPinnedVehicleKey((k) => (k === v.key ? null : v.key))}
                onHoverRoute={setMapHoverRouteId}
                onHoverVehicle={setHoverVehicleKey}
                actualPathByRoute={actualPathByRoute}
                followVehicleKey={followVehicleKey}
                doneStatusByRef={statusByRef}
                deliveredAtByRef={deliveredAtByRef}
              />
              {trafficToggle && traffic && <TrafficOverlay />}
              {card && cardAt && (
                <NearPoint lat={cardAt.lat} lng={cardAt.lng}>
                  <div className="pointer-events-none w-max max-w-[300px] rounded-md border border-border bg-surface/95 px-3 py-2 shadow-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[12px] font-semibold text-ink">{card.soDocNo}</span>
                      {card.zone && <span className="text-[10.5px] font-semibold uppercase text-ink-secondary">{card.zone}</span>}
                    </div>
                    <div className="text-[12px] text-ink">{card.customer ?? '—'}</div>
                    {cardStop && (
                      <div className="text-[11.5px] font-semibold text-ink-secondary">
                        {cardStop.title} · Stop {cardStop.order}
                        {cardStop.windowLabel ? ` · ${cardStop.windowLabel}` : ''}
                      </div>
                    )}
                    {cardRef && statusByRef?.get(cardRef) && (
                      <div className="text-[11.5px] text-ink-secondary">
                        {STOP_STATUS_LABEL[statusByRef.get(cardRef)!]}
                        {deliveredAtByRef?.get(cardRef) ? ` · ${fmtTime(deliveredAtByRef.get(cardRef)!)}` : ''}
                      </div>
                    )}
                    {cardArrival && (
                      <div className="mt-0.5 grid grid-cols-[auto_1fr] gap-x-2 text-[11.5px]">
                        <span className="text-ink-muted">Estimated</span>
                        <span className={cardArrival.late && cardArrival.estimate ? 'font-semibold text-err' : 'text-ink-secondary'}>
                          {cardArrival.estimate ?? (cardStop?.windowLabel ? `Slot ${cardStop.windowLabel}` : '—')}
                        </span>
                        <span className="text-ink-muted">Actual</span>
                        <span className={cardArrival.late && cardArrival.actual ? 'font-semibold text-err' : 'text-ink-secondary'}>
                          {cardArrival.actual ?? 'Not arrived yet'}
                        </span>
                      </div>
                    )}
                    {cardRef && stopDurationByRef?.get(cardRef) && (
                      <div className="text-[11.5px] text-ink-secondary">Time on site: {stopDurationByRef.get(cardRef)}</div>
                    )}
                    <div className="text-[11.5px] text-ink-secondary">
                      {card.sets} set{card.sets === 1 ? '' : 's'} · {fmtSen(card.revenueSen)}
                    </div>
                    {card.address && <div className="text-[11px] text-ink-muted">{card.address}</div>}
                    {(card.approximate || cardStop?.approximate) && (
                      <div className="text-[11px] font-semibold text-warning-text">Approximate location — postcode area, not the address</div>
                    )}
                  </div>
                </NearPoint>
              )}
            </GoogleMap>
          </APIProvider>
        )}

        {MAPS_KEY && !failed && fleetLook && (
          <div className="absolute left-2 top-2 flex items-center gap-1.5 text-[11.5px]">
            <span className="inline-flex overflow-hidden rounded-full border border-border bg-surface/95 shadow-sm" role="group" aria-label="Map type">
              {([['Map', false], ['Satellite', true]] as const).map(([name, sat]) => (
                <button key={name} type="button" onClick={() => setSatellite(sat)} aria-pressed={satellite === sat}
                  className={satellite === sat ? 'bg-accent/10 px-3 py-1 font-semibold text-accent' : 'px-3 py-1 text-ink-secondary'}>
                  {name}
                </button>
              ))}
            </span>
            <button type="button" onClick={() => setRoadLabels((v) => !v)} aria-pressed={roadLabels}
              className={`rounded-full border border-border bg-surface/95 px-3 py-1 shadow-sm ${roadLabels ? 'font-semibold text-accent' : 'text-ink-secondary'}`}>
              Labels
            </button>
            {trafficToggle && (
              <button type="button" onClick={() => setTraffic((v) => !v)} aria-pressed={traffic}
                title="Google's live traffic on the roads: green flowing, orange slow, red heavy. Check it against each lorry's remaining route line."
                className={`rounded-full border border-border bg-surface/95 px-3 py-1 shadow-sm ${traffic ? 'font-semibold text-accent' : 'text-ink-secondary'}`}>
                Traffic
              </button>
            )}
          </div>
        )}

        {MAPS_KEY && !failed && !fleetLook && mapTypeId === 'roadmap' && (
          <label className="absolute right-14 top-2 flex cursor-pointer items-center gap-1 rounded-md border border-border bg-surface/95 px-2 py-1 text-[11px] text-ink-secondary shadow-sm">
            <input
              type="checkbox"
              checked={roadLabels}
              onChange={(e) => setRoadLabels(e.target.checked)}
            />
            Labels
          </label>
        )}

        {MAPS_KEY && !failed && !fleetLook && trafficToggle && (
          <label
            className={`absolute right-14 ${mapTypeId === 'roadmap' ? 'top-10' : 'top-2'} flex cursor-pointer items-center gap-1 rounded-md border border-border bg-surface/95 px-2 py-1 text-[11px] text-ink-secondary shadow-sm`}
            title="Google's live traffic on the roads: green flowing, orange slow, red heavy. Check it against each lorry's remaining route line."
          >
            <input type="checkbox" checked={traffic} onChange={(e) => setTraffic(e.target.checked)} />
            Traffic
          </label>
        )}

        {MAPS_KEY && !failed && !isLoading && pins.length === 0 && (
          <div className="pointer-events-none absolute left-2 top-2 rounded-md border border-border bg-surface/95 px-2.5 py-1 text-[11.5px] text-ink-secondary shadow-sm">
            {(regionKey ?? 'ALL') === 'ALL' ? '0 orders on this day' : '0 orders in this region'}
          </div>
        )}

        {shownVehicle && (
          <LorryMapCard
            vehicle={shownVehicle}
            route={routeOfVehicle(routes, shownVehicle)}
            pinned={pinnedVehicleKey === shownVehicle.key}
            onClose={() => setPinnedVehicleKey(null)}
            onOpen={onVehicleClick && shownVehicle.lorryId ? () => onVehicleClick(shownVehicle) : null}
          />
        )}
      </div>

      {ringStops && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1.5 text-[11.5px] text-ink-secondary">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-ink-secondary" />
            Delivered <span className="font-semibold tabular-nums text-ink">{statusCounts.done}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-ink-secondary bg-transparent" />
            To deliver <span className="font-semibold tabular-nums text-ink">{statusCounts.active + statusCounts.scheduled}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-full border-2 bg-transparent" style={{ borderColor: STOP_STATUS_COLOR.overdue }} />
            Late <span className="font-semibold tabular-nums text-ink">{statusCounts.overdue}</span>
          </span>
          {vehicles.length > 0 && (
            <span className="inline-flex items-center gap-1">
              <img src={LEGEND_LORRY} alt="" className="inline-block h-5 w-5" /> Lorry now <span className="font-semibold tabular-nums text-ink">{vehicles.length}</span>
            </span>
          )}
          <LineKey driven />
        </div>
      )}
      {activeStatus && !ringStops && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1.5 text-[11.5px] text-ink-secondary">
          {(['done', 'active', 'overdue', 'scheduled'] as const).map((k) => (
            <span key={k} className="inline-flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: STOP_STATUS_COLOR[k] }} />
              {STOP_STATUS_LABEL[k]} <span className="font-semibold tabular-nums text-ink">{statusCounts[k]}</span>
            </span>
          ))}
          {vehicles.length > 0 && (
            <span className="inline-flex items-center gap-1">
              <img src={LEGEND_LORRY} alt="" className="inline-block h-5 w-5" /> Lorry now <span className="font-semibold tabular-nums text-ink">{vehicles.length}</span>
            </span>
          )}
          <LineKey driven={routeStopRings} />
        </div>
      )}
      {!activeStatus && routes.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1.5 text-[11.5px] text-ink-secondary">
          <LineKey driven={routeStopRings} />
        </div>
      )}
      {/* Per-lorry picker (owner 2026-11-04: "车辆那里 — button"). Last Mile draws
          each lorry as a tappable BUTTON card — plate the label, driver + a
          delivered/total progress bar supporting it — and tapping it filters the
          map to that lorry's route; an "All" button (and tapping the active card
          again) clears back to every lorry. Per-stop times are secondary, behind
          the chevron. The proposal pages (no delivered/total) keep the plain row. */}
      {lorryList && legend.length > 0 && legend.some((r) => r.delivered != null && r.total != null) && (
        <div className="border-b border-border px-3 py-2.5">
          <div className="mb-2 flex items-center gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-brand text-ink-muted">By lorry</span>
            <button
              type="button"
              onClick={() => { if (focus) onRouteClick?.(focus.routeId); }}
              aria-pressed={!focus}
              className={[
                'rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold transition-colors',
                !focus ? 'border-accent bg-accent/10 text-accent' : 'border-border text-ink-secondary hover:bg-surface-raised',
              ].join(' ')}
            >
              All lorries
            </button>
            <span className="text-[10.5px] text-ink-muted">tap one to show just its route</span>
          </div>
          <div className="space-y-2">
            {legend.map((row) => {
              const isFocused = focus?.routeId === row.routeId;
              const windowed = row.stops.filter((s) => s.windowLabel);
              const expanded = expandedRoutes.has(row.routeId);
              const total = row.total ?? 0;
              const delivered = row.delivered ?? 0;
              const pct = total > 0 ? Math.round((delivered / total) * 100) : 0;
              return (
                <div
                  key={row.routeId}
                  className="relative"
                  onMouseEnter={() => setLegendHoverId(row.routeId)}
                  onMouseLeave={() => setLegendHoverId(null)}
                >
                  <button
                    type="button"
                    onClick={() => onRouteClick?.(row.routeId)}
                    aria-pressed={isFocused}
                    title={isFocused ? 'Showing only this lorry — tap to show all' : "Tap to show only this lorry's route"}
                    className={[
                      'block w-full rounded-lg border px-2.5 py-2 pr-9 text-left transition-colors',
                      isFocused ? 'border-accent bg-accent/5 ring-1 ring-accent' : 'border-border hover:bg-surface-raised',
                    ].join(' ')}
                  >
                    <span className="flex items-center gap-2">
                      <span className="inline-block h-3.5 w-3.5 flex-none rounded-full" style={{ background: row.color }} />
                      <span className="flex-none text-[13px] font-bold text-ink">{row.title}</span>
                      <span className="min-w-0 flex-1 truncate text-[11px] text-ink-muted">{row.crewLabel ?? ''}</span>
                      <span className="flex flex-none items-center gap-1.5">
                        <span className="h-1.5 w-12 overflow-hidden rounded-full bg-surface-dim">
                          <span className="block h-full rounded-full" style={{ width: `${pct}%`, background: row.color }} />
                        </span>
                        <span className="tabular-nums text-[11.5px] text-ink-secondary">
                          <span className="font-semibold text-ink">{delivered}</span>/{total}
                        </span>
                      </span>
                    </span>
                    {(row.timeRange || isFocused || row.roadLabel) && (
                      <span className="mt-0.5 flex items-center gap-2 pl-[22px] text-[10.5px]">
                        {row.timeRange && <span className="tabular-nums text-ink-muted">{row.timeRange}</span>}
                        {row.roadLabel && <span className="tabular-nums font-semibold text-ink-secondary">{row.roadLabel}</span>}
                        {isFocused && <span className="font-semibold text-accent">Showing only this lorry</span>}
                      </span>
                    )}
                    {expanded && windowed.length > 0 && (
                      <span className="mt-1 flex flex-wrap gap-1.5 pl-[22px]">
                        {windowed.map((s) => (
                          <span key={s.ref} className="rounded bg-surface-dim px-1.5 py-0.5 text-[10.5px] tabular-nums text-ink-secondary">
                            <span className="text-ink-muted">{s.order}.</span> {s.windowLabel}
                          </span>
                        ))}
                      </span>
                    )}
                  </button>
                  {windowed.length > 0 && (
                    <button
                      type="button"
                      onClick={() => toggleRouteExpanded(row.routeId)}
                      aria-expanded={expanded}
                      aria-label={expanded ? 'Hide stop times' : 'Show stop times'}
                      className="absolute right-1.5 top-2 rounded p-0.5 text-ink-muted hover:bg-surface-raised hover:text-ink"
                    >
                      <ChevronDown size={14} className={expanded ? 'rotate-180' : ''} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {legend.length > 0 && !legend.some((r) => r.delivered != null && r.total != null) && (
        <div className="border-b border-border">
          {legend.map((row) => {
            const isFocused = focus?.routeId === row.routeId;
            const windowed = row.stops.filter((s) => s.windowLabel);
            return (
              <button
                key={row.routeId}
                type="button"
                onClick={() => onRouteClick?.(row.routeId)}
                onMouseEnter={() => setLegendHoverId(row.routeId)}
                onMouseLeave={() => setLegendHoverId(null)}
                title={isFocused
                  ? 'Click to unfocus this trip'
                  : 'Click to focus this trip — the map zooms to it and the board filters to its stops'}
                className={[
                  'block w-full px-3 py-1.5 text-left hover:bg-surface-raised',
                  isFocused ? 'bg-accent/5' : '',
                ].join(' ')}
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span
                    className="inline-block h-3 w-3 flex-none rounded-full"
                    style={{ background: row.color }}
                  />
                  <span className="text-[12px] font-semibold text-ink">{row.title}</span>
                  <span className="text-[11.5px] text-ink-secondary">
                    {row.stopCount} stop{row.stopCount === 1 ? '' : 's'}
                  </span>
                  {row.timeRange && (
                    <span className="text-[11.5px] tabular-nums text-ink-secondary">{row.timeRange}</span>
                  )}
                  {row.crewLabel && (
                    <span className="text-[11px] text-ink-muted">{row.crewLabel}</span>
                  )}
                </span>
                {windowed.length > 0 && (
                  <span className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 pl-5">
                    {windowed.map((s) => (
                      <span key={s.ref} className="text-[10.5px] tabular-nums text-ink-muted">
                        #{s.order} {s.windowLabel}
                      </span>
                    ))}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      <div className="space-y-1.5 px-3 py-2">
        {isLoading && <p className="text-[11.5px] text-ink-muted">Loading the day&rsquo;s map…</p>}
        {!serverConfigured && (
          <p className="text-[11.5px] text-ink-muted">
            The map is not fully set up, so only addresses placed before show as pins. Ask IT to add the Google Maps key.
          </p>
        )}
        {depot == null && depotReason && (
          <p className="text-[11.5px] text-ink-muted">No depot marker: {depotReason}.</p>
        )}
        {ungeocoded.length > 0 && (
          <details className="group rounded-md border border-border bg-surface-dim text-[11px] text-ink-muted">
            <summary className="flex cursor-pointer select-none items-center gap-1.5 px-2.5 py-1.5 text-ink-secondary marker:content-['']">
              <ChevronDown size={13} className="flex-none transition-transform group-open:rotate-180" />
              <span className="font-semibold">{ungeocoded.length} couldn&rsquo;t be located</span>
              <span className="text-ink-muted">— check the address</span>
            </summary>
            <ul className="list-disc space-y-0.5 px-2.5 pb-2 pl-7">
              {ungeocoded.map((u) => (
                <li key={u.ref}>
                  <span className="font-mono">{u.label ?? u.ref}</span> — {u.reason}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {children && <div className="border-t border-border p-3">{children}</div>}
    </aside>
  );
}
