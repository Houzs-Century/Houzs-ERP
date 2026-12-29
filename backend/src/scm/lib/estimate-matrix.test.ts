import { describe, expect, it } from 'vitest';
import { estimateMatrix } from './estimate-matrix';

describe('estimateMatrix', () => {
  it('one degree of latitude is about 111 km straight, so about 145 km: 30 km of town and 115 km of highway, 2 h 17 min', () => {
    const m = estimateMatrix([{ lat: 3, lng: 101 }, { lat: 4, lng: 101 }]);
    expect(m.ok).toBe(true);
    expect(m.distanceMetres[0]![0]).toBe(0);
    expect(m.distanceMetres[0]![1]! / 1000).toBeCloseTo(144.6, 0);
    expect(m.durationSeconds[1]![0]! / 60).toBeCloseTo(137.4, 0);
  });

  it('keeps a short trip at town speed: 10 km takes 17 minutes', () => {
    const m = estimateMatrix([{ lat: 3, lng: 101 }, { lat: 3.0692, lng: 101 }]);
    expect(m.durationSeconds[0]![1]! / 60).toBeCloseTo(17.1, 0);
  });
});
