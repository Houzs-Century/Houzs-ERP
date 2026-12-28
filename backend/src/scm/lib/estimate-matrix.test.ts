import { describe, expect, it } from 'vitest';
import { estimateMatrix } from './estimate-matrix';

describe('estimateMatrix', () => {
  it('one degree of latitude is about 111 km straight, so about 145 km and 4 h 8 min by road', () => {
    const m = estimateMatrix([{ lat: 3, lng: 101 }, { lat: 4, lng: 101 }]);
    expect(m.ok).toBe(true);
    expect(m.distanceMetres[0]![0]).toBe(0);
    expect(m.distanceMetres[0]![1]! / 1000).toBeCloseTo(144.6, 0);
    expect(m.durationSeconds[1]![0]! / 60).toBeCloseTo(247.8, 0);
  });
});
