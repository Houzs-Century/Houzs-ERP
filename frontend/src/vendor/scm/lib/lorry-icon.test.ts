import { describe, expect, it } from 'vitest';
import { LORRY_OFF_COLOR, lorryBoxSvg, lorryBoxView, lorryBoxViewSticky, lorryMotionOf, lorryStateOf, lorryTagText, lorryTopIconUrl, lorryTopSvg } from './lorry-icon';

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

describe('lorryBoxSvg', () => {
  it('paints the box in the lorry colour and turns the heading badge, not the lorry', () => {
    const svg = lorryBoxSvg('#2563eb', 90, 'moving', lorryBoxView(90), false);
    expect(svg).toContain('fill="#2563eb"');
    expect(svg).toContain('rotate(90)');
    expect(svg.match(/rotate\(/g)).toHaveLength(1);
  });

  it('is grey with no heading badge when the engine is off, and has no badge when the heading is unknown', () => {
    const off = lorryBoxSvg('#2563eb', 90, 'off', lorryBoxView(90), false);
    expect(off).toContain(LORRY_OFF_COLOR);
    expect(off).not.toContain('#2563eb');
    expect(off).not.toContain('rotate(');
    expect(lorryBoxSvg('#2563eb', null, 'moving', lorryBoxView(null), false)).not.toContain('rotate(');
  });

  it('picks one of four angles from the heading: front quarter going south, rear quarter going north, mirrored for west', () => {
    expect([0, 45, 90, 135, 180, 225, 270, 315, 360, -45].map(lorryBoxView)).toEqual(['ne', 'ne', 'se', 'se', 'sw', 'sw', 'nw', 'nw', 'ne', 'nw']);
    expect(lorryBoxView(null)).toBe('se');
    const tailLamp = '#ff5a4d';
    const headLamp = '#fff6d6';
    const mirrored = 'scale(-1 1)';
    const se = lorryBoxSvg('#2563eb', 135, 'moving', lorryBoxView(135), false);
    const ne = lorryBoxSvg('#2563eb', 45, 'moving', lorryBoxView(45), false);
    const sw = lorryBoxSvg('#2563eb', 225, 'moving', lorryBoxView(225), false);
    const nw = lorryBoxSvg('#2563eb', 315, 'moving', lorryBoxView(315), false);
    expect([se, sw].every((x) => x.includes(headLamp) && !x.includes(tailLamp))).toBe(true);
    expect([ne, nw].every((x) => x.includes(tailLamp) && !x.includes(headLamp))).toBe(true);
    expect([se, ne, sw, nw].map((x) => x.includes(mirrored))).toEqual([false, false, true, true]);
  });

  it('keeps the angle already shown until the heading is well past the edge of its quarter', () => {
    expect(lorryBoxViewSticky(100, 'ne', 20)).toBe('ne');
    expect(lorryBoxViewSticky(115, 'ne', 20)).toBe('se');
    expect(lorryBoxViewSticky(350, 'ne', 20)).toBe('ne');
    expect(lorryBoxViewSticky(330, 'ne', 20)).toBe('nw');
    expect(lorryBoxViewSticky(100, null, 20)).toBe('se');
    expect(lorryBoxViewSticky(null, 'nw', 20)).toBe('se');
  });

  it('tells driving, standing and engine off apart, and marks a late run', () => {
    expect(lorryMotionOf({ ignition: false, speedKmh: 40 })).toBe('off');
    expect(lorryMotionOf({ ignition: true, speedKmh: 0 })).toBe('idle');
    expect(lorryMotionOf({ ignition: true, speedKmh: 40 })).toBe('moving');
    expect(lorryMotionOf({ ignition: null, speedKmh: null })).toBe('moving');
    const pause = '#f59e0b';
    const underglow = 'url(#ug)"/>';
    const alert = '#dc2626';
    const moving = lorryBoxSvg('#2563eb', 90, 'moving', 'se', false);
    const idle = lorryBoxSvg('#2563eb', 90, 'idle', 'se', false);
    expect([moving.includes(pause), moving.includes(underglow), moving.includes(alert)]).toEqual([false, true, false]);
    expect([idle.includes(pause), idle.includes(underglow), idle.includes('rotate(')]).toEqual([true, false, false]);
    expect(lorryBoxSvg('#2563eb', 90, 'off', 'se', true)).toContain(alert);
  });
});
