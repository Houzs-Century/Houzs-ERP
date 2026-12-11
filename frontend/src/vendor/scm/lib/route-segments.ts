import type { MapLatLng } from './delivery-map-model';

export type SegmentStop = MapLatLng & { order: number; done: boolean; doneAt: string | null };

/** The points of each line to draw by road; null = no such line. */
export type RouteSegments = { driven: MapLatLng[] | null; toGo: MapLatLng[] | null; back: MapLatLng[] | null };

const atLeastTwo = (pts: Array<MapLatLng | null | undefined>): MapLatLng[] | null => {
  const out = pts.filter((p): p is MapLatLng => p != null);
  return out.length >= 2 ? out : null;
};

/** A lorry's day as it really runs (owner 2026-12-11: "整个路线图很乱"): driven = warehouse
 *  then the done stops in the order they were done (left out when the GPS trail draws it);
 *  to go = from the last done stop through the stops not done, in run order; back = the
 *  last stop to the warehouse. Every stop sits on a line, whatever order the crew took. PURE. */
export function routeSegments(depot: MapLatLng | null, stops: readonly SegmentStop[], hasGps: boolean): RouteSegments {
  const done = stops.filter((s) => s.done).sort((a, b) => (a.doneAt ?? '\uffff').localeCompare(b.doneAt ?? '\uffff') || a.order - b.order);
  const open = stops.filter((s) => !s.done).sort((a, b) => a.order - b.order);
  const lastDone = done.at(-1) ?? null;
  return {
    driven: hasGps ? null : atLeastTwo([depot, ...done]),
    toGo: open.length ? atLeastTwo([lastDone ?? depot, ...open]) : null,
    back: depot ? atLeastTwo([open.at(-1) ?? lastDone, depot]) : null,
  };
}

/** The cache key of a path: its points rounded to about 1 m, the same rounding as the server. PURE. */
export const pathKey = (points: readonly MapLatLng[]): string => points.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join('|');

/** The lines to draw: the GPS trail or the driven path by road, then to go and back by
 *  road. A path not back from Google yet is left out (owner 2026-12-08: no straight lines). PURE. */
export function segmentPaths(
  seg: RouteSegments,
  gps: MapLatLng[] | null,
  roads: ReadonlyMap<string, MapLatLng[] | null>,
): Array<{ kind: 'driven' | 'toGo' | 'back'; path: MapLatLng[] }> {
  const road = (pts: MapLatLng[] | null) => (pts ? roads.get(pathKey(pts)) ?? null : null);
  return ([
    { kind: 'driven', path: gps != null && gps.length >= 2 ? gps : road(seg.driven) },
    { kind: 'toGo', path: road(seg.toGo) },
    { kind: 'back', path: road(seg.back) },
  ] as const).flatMap((l) => (l.path && l.path.length >= 2 ? [{ kind: l.kind, path: l.path }] : []));
}
