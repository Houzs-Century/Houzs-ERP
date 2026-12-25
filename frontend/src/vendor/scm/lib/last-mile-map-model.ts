import type { MapLatLng, MapRoute } from './delivery-map-model';
import type { VehiclePosition } from './vehicle-positions';

/** Route line widths on the Last Mile map: normal, hovered, and the opacity of the routes that fade while another is hovered. */
export const ROUTE_LINE = { width: 5, hoverWidth: 9, dimWidth: 2, dimOpacity: 0.2 } as const;

/** The part of a run still to drive (planned): thin and dashed on every map (owner 2026-12-10). */
export const PLAN_STYLE = { weight: 3, opacity: 0.9, dashed: true } as const;

/** The part already driven: the lorry's GPS trail, or the planned road up to the last done stop when there is no GPS. Thick and solid. */
export const ACTUAL_STYLE = { weight: 6, opacity: 1, dashed: false } as const;
/** The way back from the last stop to the warehouse: dashed like the plan but faded and without arrows, so it does not read as a second route on the same road. */
export const BACK_STYLE = { weight: 3, opacity: 0.4, dashed: true } as const;

/**
 * Line look of the Last Mile fleet map (owner 2026-12-15: the thick lines hid the roads and the faded ones read as smudges).
 * Slimmer lines over a casing, a gentler grow on the picked lorry, and the other lorries in thin grey instead of a faded tint.
 */
export const FLEET_LINE = {
  driven: { weight: 4.5, opacity: 1, dashed: false },
  toGo: { weight: 2.5, opacity: 0.95, dashed: true },
  back: { weight: 2.5, opacity: 0.35, dashed: true },
  pickedGrow: 1.3,
  dimWeight: 1.5,
  dimOpacity: 0.55,
  dimColor: '#8b9692',
  casingExtra: 3,
  casingOpacity: 0.9,
  glowExtra: 10,
  glowOpacity: { day: 0.16, night: 0.3 },
  casing: { day: '#ffffff', night: '#0d1613' },
  flowPxPerSec: 26,
  flowAfterChangeMs: 15000,
} as const;

/** Day or night look of the Last Mile fleet map; null on every other map. */
export type FleetTheme = 'day' | 'night';

/** Standing lorries closer than this are always drawn as one stack, in metres; zoomed out, the reach grows to half an icon. */
export const PARKED_STACK_M = 60;

/** How close two standing lorries must be to stack at this zoom: half a lorry icon on screen, never less than PARKED_STACK_M. PURE. */
export function stackReachM(zoom: number, lat: number, iconPx: number): number {
  const metresPerPx = (156_543.03392 * Math.cos(lat * (Math.PI / 180))) / 2 ** zoom;
  return Math.max(PARKED_STACK_M, metresPerPx * iconPx * 0.5);
}

/** Lorries standing on one spot (within reachM of the first of them), so the map can draw them as one
 *  stack with a count instead of icons hiding each other (owner 2026-12-15). Keyed by lorry key; a lorry alone is left out. PURE. */
export function parkedStacks(
  lorries: ReadonlyArray<{ key: string; label: string; lat: number; lng: number; parked: boolean }>,
  reachM: number,
): Map<string, { id: string; index: number; size: number; labels: string[] }> {
  const groups: Array<{ lat: number; lng: number; members: Array<{ key: string; label: string }> }> = [];
  for (const l of lorries) {
    if (!l.parked) continue;
    const g = groups.find((x) => glideMetres(x, l) <= reachM);
    if (g) g.members.push({ key: l.key, label: l.label });
    else groups.push({ lat: l.lat, lng: l.lng, members: [{ key: l.key, label: l.label }] });
  }
  const out = new Map<string, { id: string; index: number; size: number; labels: string[] }>();
  for (const g of groups) {
    if (g.members.length < 2) continue;
    const id = g.members.map((m) => m.key).join('+');
    const labels = g.members.map((m) => m.label);
    g.members.forEach((m, index) => out.set(m.key, { id, index, size: g.members.length, labels }));
  }
  return out;
}

/** How a lorry glides between two positions on the fleet map (owner 2026-12-15: follow the route, natural motion). */
export const LORRY_GLIDE = { minMs: 150, maxMs: 2400, firstMs: 600, minMoveM: 1, maxJumpM: 8000, snapM: 250, maxDetour: 4, viewSlackDeg: 20 } as const;

/** Metres between two points, flat-earth; good for the short hops of a glide. PURE. */
export function glideMetres(a: MapLatLng, b: MapLatLng): number {
  const x = (b.lng - a.lng) * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.hypot(x, b.lat - a.lat) * 111_320;
}

/** The way a lorry glides from one position to the next: along its driven path when both ends sit on it and the
 *  stretch between them is no long detour, else straight. The path points nearest each end are left out, so the lorry
 *  never backs up to reach one. PURE. */
export function glideRoute(path: readonly MapLatLng[] | null, from: MapLatLng, to: MapLatLng): MapLatLng[] {
  const straight = [from, to];
  if (!path || path.length < 2) return straight;
  const nearest = (p: MapLatLng, lo: number, hi: number) => {
    let at = -1;
    let best = Infinity;
    for (let i = lo; i <= hi; i++) {
      const d = glideMetres(path[i]!, p);
      if (d < best) { best = d; at = i; }
    }
    return { at, d: best };
  };
  const a = nearest(from, 0, path.length - 1);
  if (a.d > LORRY_GLIDE.snapM) return straight;
  const ahead = nearest(to, a.at, path.length - 1);
  const behind = nearest(to, 0, a.at);
  const b = ahead.d <= LORRY_GLIDE.snapM ? ahead : behind;
  if (b.d > LORRY_GLIDE.snapM) return straight;
  const mid = b.at >= a.at ? path.slice(a.at + 1, b.at) : path.slice(b.at + 1, a.at).reverse();
  const along = [from, ...mid, to];
  let len = 0;
  for (let i = 1; i < along.length; i++) len += glideMetres(along[i - 1]!, along[i]!);
  return len <= LORRY_GLIDE.maxDetour * glideMetres(from, to) + 2 * LORRY_GLIDE.snapM ? along : straight;
}

/** Where a lorry is, and which way it points, a fraction t (0 to 1) of the way along a glide. PURE. */
export function glideAt(points: readonly MapLatLng[], t: number): { lat: number; lng: number; heading: number | null } {
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const lens = points.slice(1).map((p, i) => glideMetres(points[i]!, p));
  const total = lens.reduce((n, d) => n + d, 0);
  if (total === 0) return { lat: first.lat, lng: first.lng, heading: null };
  let left = Math.min(1, Math.max(0, t)) * total;
  for (let i = 0; i < lens.length; i++) {
    const d = lens[i]!;
    if (d === 0) continue;
    if (left <= d) {
      const a = points[i]!;
      const b = points[i + 1]!;
      const k = left / d;
      return { lat: a.lat + (b.lat - a.lat) * k, lng: a.lng + (b.lng - a.lng) * k, heading: bearing(a, b) };
    }
    left -= d;
  }
  return { lat: last.lat, lng: last.lng, heading: null };
}

/** True when a lorry's run was re-ordered or re-stopped since the last draw (owner 2026-12-15: the new route flows so the change is seen). */
export function stopOrderChanged(prev: readonly string[] | null, next: readonly string[]): boolean {
  if (prev == null || prev.length === 0 || next.length === 0) return false;
  return prev.join('|') !== next.join('|');
}

/** How far a ghost of the old route has faded, 1 at the change down to 0 when it should be removed. */
export function ghostFade(changedAt: number, now: number): number {
  const left = 1 - (now - changedAt) / FLEET_LINE.flowAfterChangeMs;
  return Math.max(0, Math.min(1, left));
}

export type LineStyle = { weight: number; opacity: number; dashed: boolean };

/** The dash of a still-to-drive line: long dashes with clear gaps, so it never reads as solid at a thin weight. */
export function dashOf(weight: number): { path: string; scale: number; dashPx: number; repeatPx: number } {
  const dashPx = Math.max(10, weight * 4);
  const half = dashPx / (2 * weight);
  return { path: `M 0,-${half} 0,${half}`, scale: weight, dashPx, repeatPx: dashPx + Math.max(8, weight * 3) };
}

const HOVER_UNDER_SELECTED_Z = 60;

/** How a drawn route line looks while the mouse is over a route. Nothing selected: the hovered route grows and the rest fade.
 *  A route selected (owner 2026-12-09): a hovered other route comes back at half strength, the selected one is untouched. */
export function lineOnHover(
  line: { routeId: string; base: LineStyle; style: LineStyle; arrows: boolean; z: number },
  hoverRouteId: string | null,
  selectedRouteId: string | null,
): { style: LineStyle; arrows: boolean; z: number } {
  const drawn = { style: line.style, arrows: line.arrows, z: line.z };
  if (hoverRouteId == null) return drawn;
  const hovered = line.routeId === hoverRouteId;
  if (selectedRouteId == null) {
    return hovered
      ? { style: { ...line.style, weight: line.style.weight * (ROUTE_LINE.hoverWidth / ROUTE_LINE.width) }, arrows: line.arrows, z: line.z + 50 }
      : { style: { weight: ROUTE_LINE.dimWidth, opacity: ROUTE_LINE.dimOpacity, dashed: line.style.dashed }, arrows: false, z: line.z };
  }
  if (!hovered || line.routeId === selectedRouteId) return drawn;
  return { style: { ...line.base, opacity: line.base.opacity * 0.5 }, arrows: false, z: HOVER_UNDER_SELECTED_Z };
}

const NEAR_STOP_DEG_50M = 0.00045;

const dist2 = (a: MapLatLng, b: MapLatLng) => (a.lat - b.lat) ** 2 + (a.lng - b.lng) ** 2;

/** Cuts a planned path at the last delivered stop. Stops are matched to path vertices in order, each at or after the previous
 *  match, at the FIRST pass near the stop, so an out-and-back route that passes one area twice cuts at the right pass. Done out of order: the highest-order done stop wins.
 *  visitedUpTo is that stop's order, -1 when none is done. visitedPlan is the path up to the cut (it shares the cut vertex), the driven part when there is no GPS trail. */
export function splitPlanAtVisited(
  plan: readonly MapLatLng[],
  stops: ReadonlyArray<MapLatLng & { order: number; done: boolean }>,
): { visitedUpTo: number; visitedPlan: MapLatLng[]; remainingPlan: MapLatLng[] } {
  const ordered = [...stops].sort((a, b) => a.order - b.order);
  const lastDone = ordered.reduce((hi, s) => (s.done ? Math.max(hi, s.order) : hi), -1);
  if (lastDone < 0 || plan.length === 0) return { visitedUpTo: lastDone, visitedPlan: [], remainingPlan: [...plan] };
  let cursor = 0;
  for (const s of ordered) {
    if (s.order > lastDone) break;
    let min = Infinity;
    for (let i = cursor; i < plan.length; i++) min = Math.min(min, dist2(plan[i]!, s));
    const near = Math.max(min * 4, NEAR_STOP_DEG_50M ** 2);
    let first = cursor;
    while (first < plan.length - 1 && dist2(plan[first]!, s) > near) first++;
    cursor = first;
  }
  return { visitedUpTo: lastDone, visitedPlan: plan.slice(0, cursor + 1), remainingPlan: plan.slice(cursor) };
}

/** The route a lorry marker belongs to: route ids are plates with spaces removed, upper-cased. */
export function routeOfVehicle(routes: readonly MapRoute[], v: Pick<VehiclePosition, 'label'>): MapRoute | null {
  const key = v.label.replace(/\s+/g, '').toUpperCase();
  return routes.find((r) => r.id === key) ?? null;
}

type Fix = { lat: number; lng: number; recorded_at: string; speed_kmh: number | null };

/** During playback the focused lorry is drawn at the playhead instead of its live position (added when it has no live marker). */
export function vehiclesWithPlayhead(
  vehicles: VehiclePosition[],
  lorry: { id: string; plate: string } | null,
  playhead: Fix | null,
  heading: number | null,
): VehiclePosition[] {
  if (!lorry || !playhead) return vehicles;
  const at: VehiclePosition = {
    key: lorry.id, lorryId: lorry.id, tripId: '', label: lorry.plate,
    lat: playhead.lat, lng: playhead.lng, recordedAt: playhead.recorded_at, source: 'gps', speedKmh: playhead.speed_kmh, heading, ignition: null,
  };
  return [...vehicles.filter((v) => v.lorryId !== lorry.id), at];
}

/** Stop pins change at two zoom levels (owner 2026-12-04): far = dots, middle = numbered pins, close = pins with a text label. */
export const STOP_ZOOM = { farMax: 11, nearMin: 15 } as const;

/** Below this zoom (state or country view) a route line drops its arrows: they pile up on short city runs and hide the dashes. */
export const ARROW_MIN_ZOOM = 10;

export type ZoomBand = 'far' | 'mid' | 'near';

export function zoomBandOf(zoom: number): ZoomBand {
  return zoom <= STOP_ZOOM.farMax ? 'far' : zoom >= STOP_ZOOM.nearMin ? 'near' : 'mid';
}

/** How one stop draws at a zoom band. Late and selected stops stay full numbered pins at every zoom (owner 2026-12-04). */
export function stopLook(band: ZoomBand, s: { late: boolean; selected: boolean }): { dot: boolean; label: boolean } {
  const big = s.late || s.selected;
  return { dot: band === 'far' && !big, label: band === 'near' };
}

/** The close-zoom label beside a stop: customer and time window. */
export function stopLabelText(s: { label: string; windowLabel?: string | null }): string {
  return s.windowLabel ? `${s.label} · ${s.windowLabel}` : s.label;
}

/** Compass bearing in degrees (0 = north, clockwise) from a to b. */
export function bearing(a: MapLatLng, b: MapLatLng): number {
  const r = Math.PI / 180;
  const y = Math.sin((b.lng - a.lng) * r) * Math.cos(b.lat * r);
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lng - a.lng) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

/** Heading at fix i during replay: from the last fix at a different spot, so a parked lorry (0 km/h) keeps facing the way it came. */
export function headingAt(fixes: readonly MapLatLng[], i: number): number | null {
  if (i < 0 || i >= fixes.length) return null;
  const here = fixes[i];
  for (let j = i - 1; j >= 0; j--) {
    const f = fixes[j];
    if (f.lat !== here.lat || f.lng !== here.lng) return bearing(f, here);
  }
  return null;
}

/** The lorry's cab: its route colour darkened, so the top-down lorry reads as one vehicle in the route colour. */
export function cabColor(hex: string): string {
  if (!/^#?[0-9a-f]{6}$/i.test(hex)) return '#111827';
  const n = Number.parseInt(hex.replace('#', ''), 16);
  const ch = (shift: number) => Math.round(((n >> shift) & 255) * 0.45).toString(16).padStart(2, '0');
  return `#${ch(16)}${ch(8)}${ch(0)}`;
}


/** The plan line to draw: the run by road; none when the page draws by road but has
 *  no road for this route (roadPath null, owner 2026-12-08: no straight lines across
 *  the city); the straight pin-to-pin path on pages that never draw by road. PURE. */
export function planPathOf(roadPath: readonly MapLatLng[] | null | undefined, straight: readonly MapLatLng[]): MapLatLng[] {
  if (roadPath && roadPath.length >= 2) return [...roadPath];
  return roadPath === null ? [] : [...straight];
}

/** Fit the map again only for a new day, region or stop set (base), or when a lorry is picked. Going back from one lorry to all keeps the user's view (owner 2026-12-10). */
export function needsRefit(prev: { base: string; focus: string | null } | null, next: { base: string; focus: string | null }): boolean {
  if (prev == null || prev.base !== next.base) return true;
  return next.focus != null && next.focus !== prev.focus;
}

export type RouteLineKind = 'driven' | 'toGo' | 'back';

/** One route as lines: driven (GPS trail, else the plan up to the last done stop), toGo (the plan to the last stop) and back (last stop to the warehouse).
 *  The way back is its own line so a road used both ways does not read as two routes (owner 2026-12-10). */
export function routeLines(
  plan: readonly MapLatLng[],
  stops: ReadonlyArray<MapLatLng & { order: number; done: boolean }>,
  gps: MapLatLng[] | null,
): Array<{ kind: RouteLineKind; path: MapLatLng[] }> {
  const ends = stops.length > 0 ? splitPlanAtVisited(plan, stops.map((s) => ({ ...s, done: true }))) : null;
  const out = ends ? ends.visitedPlan : [...plan];
  const split = splitPlanAtVisited(out, stops);
  const driven = gps != null && gps.length >= 2 ? gps : split.visitedPlan;
  return ([
    { kind: 'driven', path: driven },
    { kind: 'toGo', path: split.remainingPlan },
    { kind: 'back', path: ends ? ends.remainingPlan : [] },
  ] as const).filter((l) => l.path.length >= 2).map((l) => ({ kind: l.kind, path: l.path }));
}

/** Moving a lorry on between two tracker fixes (owner 2026-12-16): only a lorry driving at minKmh or more with a fix
 *  no older than maxFixAgeMs, only along its planned line when the fix sits within snapM of it, at `pace` of the
 *  reported speed so it seldom runs past the next fix, and for maxMs at most. */
export const LORRY_COAST = { minKmh: 8, maxFixAgeMs: 180_000, maxMs: 120_000, snapM: 300, pace: 0.8, holdHeadingM: 250 } as const;

/** Whether a fix is one to move the lorry on from. PURE. */
export function coasts(fix: { speedKmh: number | null; ignition: boolean | null; recordedAt: string }, nowMs: number): boolean {
  if (fix.ignition === false || fix.speedKmh == null || fix.speedKmh < LORRY_COAST.minKmh) return false;
  const age = nowMs - Date.parse(fix.recordedAt);
  return Number.isFinite(age) && age <= LORRY_COAST.maxFixAgeMs;
}

/** The planned line from where the lorry is to its end, or null when the lorry is not on that line. PURE. */
export function coastPath(plan: readonly MapLatLng[] | null, at: MapLatLng): MapLatLng[] | null {
  if (!plan || plan.length < 2) return null;
  let best = 0;
  let bestM = Infinity;
  plan.forEach((p, i) => {
    const m = glideMetres(at, p);
    if (m < bestM) { bestM = m; best = i; }
  });
  if (bestM > LORRY_COAST.snapM || best >= plan.length - 1) return null;
  return [at, ...plan.slice(best + 1)];
}

/** Length of a line in metres. PURE. */
export function pathMetres(points: readonly MapLatLng[]): number {
  return points.slice(1).reduce((sum, p, i) => sum + glideMetres(points[i]!, p), 0);
}

/** How far along its line (0 to 1) a coasting lorry is after elapsedMs at speedKmh. PURE. */
export function coastShare(totalM: number, speedKmh: number, elapsedMs: number): number {
  if (totalM <= 0) return 1;
  const metres = (speedKmh / 3.6) * LORRY_COAST.pace * (Math.min(Math.max(0, elapsedMs), LORRY_COAST.maxMs) / 1000);
  return Math.min(1, metres / totalM);
}
