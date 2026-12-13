import { describe, expect, test } from 'vitest';
import { assignRouteColors, routeColorAt, routeColorFor, FLEET_ROUTE_COLORS } from './fleet-colors';

describe('assignRouteColors', () => {
  test('assigns palette colours in order, one per trip', () => {
    const c = assignRouteColors(['a', 'b', 'c']);
    expect(c.get('a')).toBe(FLEET_ROUTE_COLORS[0]);
    expect(c.get('b')).toBe(FLEET_ROUTE_COLORS[1]);
    expect(c.get('c')).toBe(FLEET_ROUTE_COLORS[2]);
  });

  test('is deterministic for the same input', () => {
    const ids = ['t3', 't1', 't2'];
    expect([...assignRouteColors(ids)]).toEqual([...assignRouteColors(ids)]);
  });

  test('never reuses a colour, past the palette too', () => {
    const ids = Array.from({ length: 5000 }, (_, i) => `t${i}`);
    const colors = [...assignRouteColors(ids).values()];
    expect(new Set(colors).size).toBe(ids.length);
    expect(colors.every((c) => /^#[0-9a-f]{6}$/.test(c))).toBe(true);
    expect(colors[FLEET_ROUTE_COLORS.length]).not.toBe(FLEET_ROUTE_COLORS[0]);
  });

  test('routeColorAt matches the palette first, then stays distinct', () => {
    expect(routeColorAt(0)).toBe(FLEET_ROUTE_COLORS[0]);
    const seen = new Set(Array.from({ length: 200 }, (_, i) => routeColorAt(i)));
    expect(seen.size).toBe(200);
  });

  test('a duplicate id keeps its first colour and does not consume a slot', () => {
    const c = assignRouteColors(['a', 'a', 'b']);
    expect(c.get('a')).toBe(FLEET_ROUTE_COLORS[0]);
    expect(c.get('b')).toBe(FLEET_ROUTE_COLORS[1]);
  });

  test('routeColorFor falls back to the first colour for an unknown id', () => {
    const c = assignRouteColors(['a']);
    expect(routeColorFor(c, 'a')).toBe(FLEET_ROUTE_COLORS[0]);
    expect(routeColorFor(c, 'ghost')).toBe(FLEET_ROUTE_COLORS[0]);
  });
});
