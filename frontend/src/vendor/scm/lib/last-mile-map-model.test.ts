import { describe, expect, it } from 'vitest';
import { LORRY_COAST, coasts, coastPath, coastShare, pathMetres, ACTUAL_STYLE, FLEET_LINE, PLAN_STYLE, ROUTE_LINE, ghostFade, stopOrderChanged, bearing, needsRefit, routeLines, cabColor, dashOf, headingAt, lineOnHover, routeOfVehicle, planPathOf, splitPlanAtVisited, stopLabelText, stopLook, vehiclesWithPlayhead, zoomBandOf, LORRY_GLIDE, glideAt, glideMetres, glideRoute, parkedStacks, stackReachM, PARKED_STACK_M } from './last-mile-map-model';
import type { MapRoute } from './delivery-map-model';
import type { VehiclePosition } from './vehicle-positions';

const p = (lat: number, lng = 0) => ({ lat, lng });
const stop = (order: number, lat: number, done: boolean) => ({ order, lat, lng: 0, done });

describe('splitPlanAtVisited', () => {
  const plan = [p(0), p(1), p(2), p(3), p(4), p(5)];

  it('cuts at the first pass on an out-and-back route even when the way back runs closer to the stop', () => {
    const outBack = [p(0, 0), p(1, 0.0003), p(2, 0.0003), p(1, 0), p(0, 0)];
    expect(splitPlanAtVisited(outBack, [stop(1, 1, true), stop(2, 2, false)]).remainingPlan).toEqual(outBack.slice(1));
  });

  it('keeps the whole plan when nothing is delivered', () => {
    expect(splitPlanAtVisited(plan, [stop(1, 2, false), stop(2, 4, false)])).toEqual({ visitedUpTo: -1, visitedPlan: [], remainingPlan: plan });
  });

  it('cuts at the vertex nearest the last delivered stop', () => {
    expect(splitPlanAtVisited(plan, [stop(1, 2.1, true), stop(2, 4, false)])).toEqual({ visitedUpTo: 1, visitedPlan: [p(0), p(1), p(2)], remainingPlan: [p(2), p(3), p(4), p(5)] });
  });

  it('uses the highest-order delivered stop when stops are done out of order', () => {
    expect(splitPlanAtVisited(plan, [stop(1, 2, false), stop(2, 4, true)]).remainingPlan).toEqual([p(4), p(5)]);
  });

  it('gives the driven part up to the cut, sharing the cut vertex, so a lorry without GPS still shows what it drove', () => {
    const { visitedPlan, remainingPlan } = splitPlanAtVisited(plan, [stop(1, 2, false), stop(2, 4, true)]);
    expect(visitedPlan).toEqual([p(0), p(1), p(2), p(3), p(4)]);
    expect(visitedPlan.at(-1)).toEqual(remainingPlan[0]);
  });

  it('cuts at the later pass when the route goes through the same spot twice', () => {
    const loop = [p(0), p(1), p(2), p(1), p(0)];
    expect(splitPlanAtVisited(loop, [stop(1, 2, true), stop(2, 1, true), stop(3, 0, false)]).remainingPlan).toEqual([p(1), p(0)]);
  });
});

describe('needsRefit', () => {
  const v = (base: string, focus: string | null) => ({ base, focus });

  it('fits on the first draw', () => {
    expect(needsRefit(null, v('d1', null))).toBe(true);
  });

  it('keeps the view the user zoomed to when one lorry goes back to all lorries', () => {
    expect(needsRefit(v('d1', 'VAA1'), v('d1', null))).toBe(false);
  });

  it('zooms to a lorry when one is picked, and to another when the pick changes', () => {
    expect(needsRefit(v('d1', null), v('d1', 'VAA1'))).toBe(true);
    expect(needsRefit(v('d1', 'VAA1'), v('d1', 'VBB2'))).toBe(true);
  });

  it('fits again when the date, region or stops change, focused or not', () => {
    expect(needsRefit(v('d1', 'VAA1'), v('d2', null))).toBe(true);
    expect(needsRefit(v('d1', null), v('d2', null))).toBe(true);
  });

  it('does nothing when nothing changed', () => {
    expect(needsRefit(v('d1', null), v('d1', null))).toBe(false);
  });
});

describe('routeLines', () => {
  const depot = p(0);
  const plan = [depot, p(1), p(2), p(3), p(2), p(1), depot];
  const stops = (done1: boolean, done2: boolean) => [stop(1, 1, done1), stop(2, 3, done2)];
  const kinds = (ls: ReturnType<typeof routeLines>) => ls.map((l) => [l.kind, l.path.length]);

  it('splits the way back to the warehouse from the way out, so one road used both ways is not two routes', () => {
    expect(kinds(routeLines(plan, stops(false, false), null))).toEqual([['toGo', 4], ['back', 4]]);
  });

  it('draws the planned road up to the last done stop as driven when there is no GPS', () => {
    expect(kinds(routeLines(plan, stops(true, false), null))).toEqual([['driven', 2], ['toGo', 3], ['back', 4]]);
  });

  it('uses the GPS trail as driven when there is one', () => {
    const gps = [p(0, 0.001), p(1, 0.001)];
    expect(routeLines(plan, stops(true, false), gps)[0]).toEqual({ kind: 'driven', path: gps });
  });

  it('keeps only the way back after the last stop', () => {
    expect(kinds(routeLines(plan, stops(true, true), null))).toEqual([['driven', 4], ['back', 4]]);
  });
});

describe('routeOfVehicle', () => {
  it('matches the plate to the route id regardless of spaces and case', () => {
    const r = { id: 'VKA1234' } as MapRoute;
    expect(routeOfVehicle([r], { label: 'vka 1234' })).toBe(r);
    expect(routeOfVehicle([r], { label: 'Ali' })).toBeNull();
  });
});

describe('vehiclesWithPlayhead', () => {
  const live = { key: 'l1', lorryId: 'l1', tripId: 't1', label: 'VKA 1234', lat: 9, lng: 9, recordedAt: 'x', source: 'gps', speedKmh: 40, heading: null, ignition: null } satisfies VehiclePosition;
  const other = { ...live, key: 'l2', lorryId: 'l2' };
  const fix = { lat: 1, lng: 2, recorded_at: '2026-12-04T02:00:00Z', speed_kmh: 0 };

  it('moves the focused lorry to the playhead and keeps a stopped (0 km/h) fix', () => {
    const out = vehiclesWithPlayhead([live, other], { id: 'l1', plate: 'VKA 1234' }, fix, 90);
    expect(out).toEqual([other, expect.objectContaining({ lorryId: 'l1', lat: 1, lng: 2, speedKmh: 0, heading: 90 })]);
  });

  it('adds the lorry on a past day with no live marker, and changes nothing without a playhead', () => {
    expect(vehiclesWithPlayhead([], { id: 'l1', plate: 'VKA 1234' }, fix, 90)).toHaveLength(1);
    expect(vehiclesWithPlayhead([live], { id: 'l1', plate: 'VKA 1234' }, null, null)).toEqual([live]);
  });
});

describe('zoom bands', () => {
  it('splits far / middle / close at zoom 11 and 15', () => {
    expect([10, 11, 12, 14, 15, 18].map(zoomBandOf)).toEqual(['far', 'far', 'mid', 'mid', 'near', 'near']);
  });

  it('shrinks stops to dots only when far, and keeps late and selected stops as full pins', () => {
    expect(stopLook('far', { late: false, selected: false })).toEqual({ dot: true, label: false });
    expect(stopLook('far', { late: true, selected: false })).toEqual({ dot: false, label: false });
    expect(stopLook('far', { late: false, selected: true })).toEqual({ dot: false, label: false });
    expect(stopLook('mid', { late: false, selected: false })).toEqual({ dot: false, label: false });
    expect(stopLook('near', { late: false, selected: false })).toEqual({ dot: false, label: true });
  });

  it('labels a close stop with the customer and its window', () => {
    expect(stopLabelText({ label: 'Tan', windowLabel: '10:00-12:00' })).toBe('Tan · 10:00-12:00');
    expect(stopLabelText({ label: 'Tan', windowLabel: null })).toBe('Tan');
  });
});

describe('lorry heading', () => {
  it('measures a compass bearing', () => {
    expect(Math.round(bearing(p(0, 0), p(1, 0)))).toBe(0);
    expect(Math.round(bearing(p(0, 0), p(0, 1)))).toBe(90);
    expect(Math.round(bearing(p(1, 0), p(0, 0)))).toBe(180);
  });

  it('keeps the last driving direction while parked, null with no earlier spot', () => {
    const fixes = [p(0, 0), p(0, 1), p(0, 1), p(0, 1)];
    expect(Math.round(headingAt(fixes, 3)!)).toBe(90);
    expect(headingAt(fixes, 0)).toBeNull();
    expect(headingAt([p(0, 1), p(0, 1)], 1)).toBeNull();
    expect(headingAt(fixes, 9)).toBeNull();
  });
});

describe('cabColor', () => {
  it('darkens the route colour, falls back on a bad value', () => {
    expect(cabColor('#ffffff')).toBe('#737373');
    expect(cabColor('#1d4ed8')).toBe('#0d2361');
    expect(cabColor('blue')).toBe('#111827');
  });
});

describe('planPathOf: no straight lines on Last Mile (owner 2026-12-08)', () => {
  const road = [{ lat: 3.0, lng: 101.7 }, { lat: 3.1, lng: 101.6 }, { lat: 3.2, lng: 101.5 }];
  const straight = [{ lat: 3.026, lng: 101.734 }, { lat: 3.188, lng: 101.571 }, { lat: 3.026, lng: 101.734 }];
  it('a run by road is drawn by road', () => {
    expect(planPathOf(road, straight)).toEqual(road);
  });
  it('Last Mile with no road for the lorry (VNB9058 on 8 Dec) draws no line, only pins', () => {
    expect(planPathOf(null, straight)).toEqual([]);
  });
  it('a page that never draws by road still joins the pins', () => {
    expect(planPathOf(undefined, straight)).toEqual(straight);
  });
});

describe('lineOnHover', () => {
  const base = { weight: 5, opacity: 0.9, dashed: true };
  const dim = { weight: 2, opacity: 0.2, dashed: true };
  const line = (routeId: string, drawn = base) => ({ routeId, base, style: drawn, arrows: true, z: 100 });

  it('nothing selected: the hovered route grows, the others fade without arrows', () => {
    expect(lineOnHover(line('A'), 'A', null)).toEqual({ style: { ...base, weight: 9 }, arrows: true, z: 150 });
    expect(lineOnHover(line('B'), 'A', null)).toEqual({ style: { weight: 2, opacity: 0.2, dashed: true }, arrows: false, z: 100 });
  });

  it('one route selected: hovering another shows it at half strength, under the selected one', () => {
    const got = lineOnHover({ ...line('B', dim), z: 1 }, 'B', 'A');
    expect(got).toEqual({ style: { weight: 5, opacity: 0.45, dashed: true }, arrows: false, z: 60 });
    expect(got.z).toBeLessThan(100);
  });

  it('one route selected: the selected and the other faded routes keep their drawn look', () => {
    expect(lineOnHover(line('A'), 'B', 'A')).toEqual({ style: base, arrows: true, z: 100 });
    expect(lineOnHover({ ...line('C', dim), z: 1 }, 'B', 'A')).toEqual({ style: dim, arrows: true, z: 1 });
    expect(lineOnHover(line('A'), 'A', 'A')).toEqual({ style: base, arrows: true, z: 100 });
  });

  it('no hover: every line keeps its drawn look', () => {
    expect(lineOnHover(line('A'), null, null)).toEqual({ style: base, arrows: true, z: 100 });
  });
});

describe('dashOf', () => {
  it('a dash and the gap after it are each long enough to see at a thin weight', () => {
    for (const w of [2, 3, 4]) {
      const d = dashOf(w);
      expect(d.dashPx).toBeGreaterThanOrEqual(10);
      expect(d.repeatPx - d.dashPx).toBeGreaterThanOrEqual(8);
    }
  });

  it('the driven line is clearly thicker than the line still to drive', () => {
    expect(ACTUAL_STYLE.weight).toBeGreaterThanOrEqual(PLAN_STYLE.weight * 2);
    expect(PLAN_STYLE.dashed).toBe(true);
    expect(ACTUAL_STYLE.dashed).toBe(false);
  });
});

describe('FLEET_LINE', () => {
  it('draws the Last Mile lines slimmer than the classic ones, with the driven part still the heaviest', () => {
    expect(FLEET_LINE.driven.weight).toBeLessThan(ACTUAL_STYLE.weight);
    expect(FLEET_LINE.driven.weight).toBeGreaterThan(FLEET_LINE.toGo.weight);
    expect(FLEET_LINE.driven.dashed).toBe(false);
    expect(FLEET_LINE.toGo.dashed).toBe(true);
    expect(FLEET_LINE.back.opacity).toBeLessThan(FLEET_LINE.toGo.opacity);
  });

  it('grows the picked lorry less than the classic hover and keeps the others as a thin grey line', () => {
    expect(FLEET_LINE.pickedGrow).toBeLessThan(ROUTE_LINE.hoverWidth / ROUTE_LINE.width);
    expect(FLEET_LINE.dimWeight).toBeLessThan(FLEET_LINE.toGo.weight);
    expect(FLEET_LINE.dimColor).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe('stopOrderChanged', () => {
  it('is true when a stop moves from fifth to fourth, and when a stop is added or dropped', () => {
    expect(stopOrderChanged(['a', 'b', 'c', 'd', 'e'], ['a', 'b', 'c', 'e', 'd'])).toBe(true);
    expect(stopOrderChanged(['a', 'b'], ['a', 'b', 'c'])).toBe(true);
    expect(stopOrderChanged(['a', 'b', 'c'], ['a', 'c'])).toBe(true);
  });

  it('is false on the first draw, on an unchanged run, and when either side has no stops', () => {
    expect(stopOrderChanged(null, ['a', 'b'])).toBe(false);
    expect(stopOrderChanged(['a', 'b'], ['a', 'b'])).toBe(false);
    expect(stopOrderChanged([], ['a'])).toBe(false);
    expect(stopOrderChanged(['a'], [])).toBe(false);
  });
});

describe('ghostFade', () => {
  it('runs from 1 at the change to 0 once the flow window has passed, never outside that range', () => {
    expect(ghostFade(1000, 1000)).toBe(1);
    expect(ghostFade(1000, 1000 + FLEET_LINE.flowAfterChangeMs / 2)).toBeCloseTo(0.5);
    expect(ghostFade(1000, 1000 + FLEET_LINE.flowAfterChangeMs)).toBe(0);
    expect(ghostFade(1000, 1000 + FLEET_LINE.flowAfterChangeMs * 3)).toBe(0);
    expect(ghostFade(1000, 500)).toBe(1);
  });
});

describe('lorry glide', () => {
  const road = [{ lat: 3, lng: 101 }, { lat: 3, lng: 101.01 }, { lat: 3.01, lng: 101.01 }, { lat: 3.01, lng: 101.02 }];

  it('follows the driven path between two positions on it, forwards and backwards', () => {
    const from = { lat: 3.0001, lng: 101.001 };
    const to = { lat: 3.0101, lng: 101.019 };
    expect(glideRoute(road, from, to)).toEqual([from, road[1], road[2], to]);
    expect(glideRoute(road, to, from)).toEqual([to, road[2], road[1], from]);
  });

  it('goes straight with no path, off the path, or when the path is a long detour', () => {
    const from = { lat: 3, lng: 101 };
    const far = { lat: 3.2, lng: 101.2 };
    expect(glideRoute(null, from, far)).toEqual([from, far]);
    expect(glideRoute(road, from, far)).toEqual([from, far]);
    const loop = [from, { lat: 3.05, lng: 101 }, { lat: 3.05, lng: 101.001 }, { lat: 3, lng: 101.001 }];
    const near = { lat: 3, lng: 101.001 };
    expect(glideMetres(from, near)).toBeLessThan(LORRY_GLIDE.snapM);
    expect(glideRoute(loop, from, { lat: 3, lng: 101.004 })).toHaveLength(2);
  });

  it('moves at an even pace along the glide and points along the leg it is on', () => {
    const pts = [{ lat: 3, lng: 101 }, { lat: 3, lng: 101.01 }, { lat: 3.01, lng: 101.01 }];
    const start = glideAt(pts, 0);
    const quarter = glideAt(pts, 0.25);
    const late = glideAt(pts, 0.9);
    expect(start.lng).toBe(101);
    expect(quarter.lat).toBe(3);
    expect(quarter.lng).toBeGreaterThan(101.004);
    expect(quarter.lng).toBeLessThan(101.006);
    expect(Math.round(quarter.heading ?? -1)).toBe(90);
    expect(Math.round(late.heading ?? -1)).toBe(0);
    expect(glideAt(pts, 1)).toMatchObject({ lat: 3.01, lng: 101.01 });
    expect(glideAt([pts[0]!, pts[0]!], 0.5).heading).toBeNull();
  });
});

describe('parkedStacks', () => {
  const at = (key: string, lat: number, parked: boolean) => ({ key, label: key.toUpperCase(), lat, lng: 101.5, parked });

  it('stacks engine-off lorries on one spot and leaves out a moving lorry and a lorry alone', () => {
    const stacks = parkedStacks([at('a', 3, true), at('b', 3.0001, true), at('c', 3.0002, false), at('d', 3.0003, true), at('e', 3.5, true)], PARKED_STACK_M);
    expect([...stacks.keys()]).toEqual(['a', 'b', 'd']);
    expect(stacks.get('a')).toEqual({ id: 'a+b+d', index: 0, size: 3, labels: ['A', 'B', 'D'] });
    expect(stacks.get('d')?.index).toBe(2);
  });

  it('reaches further when zoomed out, so icons that would cover each other stack', () => {
    expect(stackReachM(18, 3, 80)).toBe(PARKED_STACK_M);
    expect(stackReachM(9, 3, 80)).toBeGreaterThan(10_000);
    expect(parkedStacks([at('a', 3, true), at('b', 3.05, true)], stackReachM(9, 3, 80)).size).toBe(2);
    expect(parkedStacks([at('a', 3, true), at('b', 3.05, true)], stackReachM(15, 3, 80)).size).toBe(0);
  });
});

describe('moving a lorry on between two tracker fixes (owner 2026-12-16)', () => {
  const now = Date.parse('2026-12-16T03:00:00Z');
  const fix = (speedKmh: number | null, ageMs: number, ignition: boolean | null = true) => ({ speedKmh, ignition, recordedAt: new Date(now - ageMs).toISOString() });
  const plan = [{ lat: 3, lng: 101 }, { lat: 3, lng: 101.01 }, { lat: 3, lng: 101.02 }];

  it('only a driving lorry with a recent fix is moved on', () => {
    expect(coasts(fix(40, 30_000), now)).toBe(true);
    expect(coasts(fix(5, 30_000), now)).toBe(false);
    expect(coasts(fix(null, 30_000), now)).toBe(false);
    expect(coasts(fix(40, 30_000, false), now)).toBe(false);
    expect(coasts(fix(40, LORRY_COAST.maxFixAgeMs + 1, true), now)).toBe(false);
  });

  it('follows the planned line from where the lorry is, and not at all when the lorry is off it', () => {
    const at = { lat: 3.0005, lng: 101.0101 };
    expect(coastPath(plan, at)).toEqual([at, plan[2]]);
    expect(coastPath(plan, { lat: 3.05, lng: 101.01 })).toBeNull();
    expect(coastPath(plan, plan[2]!)).toBeNull();
    expect(coastPath(null, at)).toBeNull();
  });

  it('goes slower than the reported speed, stops at the time limit and at the end of the line', () => {
    const total = pathMetres(plan);
    expect(total).toBeGreaterThan(2200);
    expect(total).toBeLessThan(2230);
    expect(coastShare(1000, 36, 10_000)).toBeCloseTo(0.08, 5);
    expect(coastShare(100_000, 36, 10 * LORRY_COAST.maxMs)).toBeCloseTo(coastShare(100_000, 36, LORRY_COAST.maxMs), 9);
    expect(coastShare(10, 90, 60_000)).toBe(1);
    expect(coastShare(0, 90, 1000)).toBe(1);
  });
});
