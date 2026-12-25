import { describe, expect, it } from 'vitest';
import { FADED, contrastWithWhite, fleetMapStyles, fmtVsPlan, kmVsPlan, lorryColour, trailStyle } from './fleet-map-view';

describe('kmVsPlan', () => {
  it('GPS 118 km against a 100 km plan is 18 km and 18% over', () => {
    expect(kmVsPlan([118], [100_000])).toEqual({ extraKm: 18, pct: 18 });
  });

  it('counts only days that have both GPS and Google km', () => {
    const v = kmVsPlan([50, 90, null, 40], [null, 100_000, 80_000, 50_000]);
    expect(v?.extraKm).toBeCloseTo(-20);
    expect(v?.pct).toBeCloseTo(-13.33, 1);
  });

  it('is null when no day has a plan', () => {
    expect(kmVsPlan([30, 40], [null, 0])).toBeNull();
    expect(kmVsPlan([], [])).toBeNull();
  });
});

describe('fmtVsPlan', () => {
  it('signs over and under plan', () => {
    expect(fmtVsPlan({ extraKm: 12.34, pct: 18.4 })).toBe('+12.3 km (+18%)');
    expect(fmtVsPlan({ extraKm: -4, pct: -6.2 })).toBe('−4.0 km (−6%)');
  });
});

describe('trailStyle', () => {
  it('draws every route in its colour when no lorry is picked', () => {
    expect(trailStyle('#dc2626', 'a', null).strokeColor).toBe('#dc2626');
  });

  it('draws the picked route bold on top and fades the others', () => {
    const picked = trailStyle('#dc2626', 'a', 'a');
    const other = trailStyle('#2563eb', 'b', 'a');
    expect(picked.strokeColor).toBe('#dc2626');
    expect(other.strokeColor).toBe(FADED);
    expect(picked.zIndex).toBeGreaterThan(other.zIndex);
    expect(picked.strokeWeight).toBeGreaterThan(other.strokeWeight);
  });
});

describe('lorryColour', () => {
  it('gives 25 lorries 25 distinct colours, each readable under white text', () => {
    const colours = Array.from({ length: 25 }, (_, i) => lorryColour(i));
    expect(new Set(colours).size).toBe(25);
    for (const c of colours) {
      expect(c).toMatch(/^#[0-9a-f]{6}$/);
      expect(contrastWithWhite(c)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('does not repeat a colour across a large fleet', () => {
    const colours = Array.from({ length: 200 }, (_, i) => lorryColour(i));
    expect(new Set(colours).size).toBe(200);
  });
});

describe('fleetMapStyles', () => {
  const landOf = (rules: ReturnType<typeof fleetMapStyles>) =>
    (rules.find((r) => !('featureType' in r) && r.elementType === 'geometry')?.stylers[0] as { color?: string } | undefined)?.color;
  const hidesLabels = (rules: ReturnType<typeof fleetMapStyles>) =>
    rules.some((r) => !('featureType' in r) && r.elementType === 'labels' && r.stylers.some((s) => (s as { visibility?: string }).visibility === 'off'));

  it('draws pale land by day and dark land in the dark theme, with POI hidden in both', () => {
    expect(landOf(fleetMapStyles(false, true))).toBe('#f4f1ea');
    expect(landOf(fleetMapStyles(true, true))).toBe('#13211c');
    for (const dark of [false, true]) {
      expect(fleetMapStyles(dark, true).some((r) => 'featureType' in r && r.featureType === 'poi')).toBe(true);
    }
  });

  it('hides road names only when the Labels tick is off', () => {
    expect(hidesLabels(fleetMapStyles(true, true))).toBe(false);
    expect(hidesLabels(fleetMapStyles(true, false))).toBe(true);
    expect(hidesLabels(fleetMapStyles(false, false))).toBe(true);
  });
});
