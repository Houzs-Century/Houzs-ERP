import { describe, expect, it } from 'vitest';
import { LORRY_OFF_COLOR, lorryBeaconSvg, lorryStateOf, lorryTagText, lorryTopIconUrl, lorryTopSvg } from './lorry-icon';

describe('lorry icon', () => {
  it('paints the box in the trip colour and turns to the heading', () => {
    const svg = lorryTopSvg('#7c3aed', 90, 'live');
    expect(svg).toContain('fill="#7c3aed"');
    expect(svg).toContain('rotate(90)');
    expect(svg).toContain('fill-opacity="0.18"');
  });
  it('goes grey with no glow when the engine is off', () => {
    const svg = lorryTopSvg('#7c3aed', 0, 'off');
    expect(svg).toContain(`fill="${LORRY_OFF_COLOR}"`);
    expect(svg).not.toContain('#7c3aed');
    expect(svg).not.toContain('fill-opacity="0.18"');
  });
  it('is off only when the tracker reports ignition off', () => {
    expect(lorryStateOf({ ignition: false })).toBe('off');
    expect(lorryStateOf({ ignition: null })).toBe('live');
    expect(lorryStateOf({})).toBe('live');
  });
  it('makes a data url and a tag', () => {
    expect(lorryTopIconUrl('#2563eb', null, 'plain').startsWith('data:image/svg+xml')).toBe(true);
    const now = Date.parse('2026-12-11T05:00:00Z');
    expect(lorryTagText('VNB9058', '2026-12-11T04:58:00Z', 'live', now)).toBe('VNB9058 · 2 min');
    expect(lorryTagText('VNB9058', '2026-12-11T04:58:00Z', 'off', now)).toBe('VNB9058 · Engine off');
  });
});

describe('engine-off lorry cards', () => {
  it('only a tracker reporting ignition off greys a card', async () => {
    const { engineOffIds } = await import('./lorries-queries');
    const off = engineOffIds([{ lorry_id: 'a', ignition: false }, { lorry_id: 'b', ignition: true }, { lorry_id: 'c', ignition: null }]);
    expect([...off]).toEqual(['a']);
  });
});

describe('lorryBeaconSvg', () => {
  it('draws the lorry colour with glow rings and an arrow turned to the heading', () => {
    const svg = lorryBeaconSvg('#2563eb', 90, 'live');
    expect(svg).toContain('#2563eb');
    expect(svg).toContain('rotate(90)');
    expect(svg).toContain('fill-opacity=".14"');
  });

  it('is grey with no glow when the engine is off, and a dot when the heading is unknown', () => {
    const off = lorryBeaconSvg('#2563eb', null, 'off');
    expect(off).toContain(LORRY_OFF_COLOR);
    expect(off).not.toContain('#2563eb');
    expect(off).not.toContain('fill-opacity');
    expect(off).not.toContain('rotate(');
  });
});
