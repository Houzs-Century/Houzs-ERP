import { describe, expect, it } from 'vitest';
import { gpsArrivalByRef } from './arrival-hint';
import type { MapRoute } from './delivery-map-model';
import type { LorryStop } from '../../../../../shared/src/vendor/scm/lib/gps-stops';

const at = (hhmm: string) => `2026-12-10T${hhmm}:00.000Z`;
const stay = (lat: number, start: string, end: string, minutes: number): LorryStop => ({
  lat, lng: 101.6, street: null, start: at(start), end: at(end), minutes, approx: false, engineOffMin: null,
});
const route: MapRoute = {
  id: 'VQE9058', color: '#000', title: 'VQE 9058', crewLabel: null, depot: null, allRefs: ['A', 'B', 'C', 'D'],
  stops: [
    { ref: 'A', lat: 3.1, lng: 101.6, order: 1, label: 'A', windowLabel: null },
    { ref: 'B', lat: 3.2, lng: 101.6, order: 2, label: 'B', windowLabel: null },
    { ref: 'C', lat: 3.3, lng: 101.6, order: 3, label: 'C', windowLabel: null, approximate: true },
    { ref: 'D', lat: 3.4, lng: 101.6, order: 4, label: 'D', windowLabel: null },
  ],
};
const noTap = { arrivedAt: null, deliveredAt: null };

describe('gpsArrivalByRef', () => {
  it('suggests the time the lorry stopped within 150 m of a drop nobody tapped Arrived on', () => {
    const hints = gpsArrivalByRef([route], [{ plate: 'VQE 9058', stops: [stay(3.1004, '02:40', '03:05', 25)] }], new Map([['A', noTap]]));
    expect(hints.get('A')).toEqual({ from: at('02:40'), to: at('03:05'), minutes: 25 });
  });

  it('never second-guesses a crew tap: a drop with Arrived tapped gets no hint', () => {
    const hints = gpsArrivalByRef([route], [{ plate: 'VQE 9058', stops: [stay(3.1, '02:40', '03:05', 25)] }],
      new Map([['A', { arrivedAt: at('02:50'), deliveredAt: null }]]));
    expect(hints.size).toBe(0);
  });

  it('ignores a short halt (traffic light, one 5-min gap) and a stay more than 150 m away', () => {
    const hints = gpsArrivalByRef([route], [{ plate: 'VQE 9058', stops: [stay(3.1, '02:40', '02:45', 5), stay(3.2036, '03:00', '03:30', 30)] }],
      new Map([['A', noTap], ['B', noTap]]));
    expect(hints.size).toBe(0);
  });

  it('skips an approximate pin, and a lorry with no run on the board', () => {
    expect(gpsArrivalByRef([route], [{ plate: 'VQE 9058', stops: [stay(3.3, '02:40', '03:05', 25)] }], new Map([['C', noTap]])).size).toBe(0);
    expect(gpsArrivalByRef([route], [{ plate: 'WXX 1', stops: [stay(3.1, '02:40', '03:05', 25)] }], new Map([['A', noTap]])).size).toBe(0);
  });

  it('a completed drop takes the stay that began before it was completed, not a later pass', () => {
    const hints = gpsArrivalByRef([route], [{ plate: 'VQE 9058', stops: [stay(3.4, '02:00', '02:30', 30), stay(3.4, '06:00', '06:20', 20)] }],
      new Map([['D', { arrivedAt: null, deliveredAt: at('02:25') }]]));
    expect(hints.get('D')?.from).toBe(at('02:00'));
    const late = gpsArrivalByRef([route], [{ plate: 'VQE 9058', stops: [stay(3.4, '06:00', '06:20', 20)] }],
      new Map([['D', { arrivedAt: null, deliveredAt: at('02:25') }]]));
    expect(late.size).toBe(0);
  });
});
