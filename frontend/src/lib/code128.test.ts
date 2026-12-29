import { describe, expect, it } from 'vitest';
import { readCode128 } from './code128';
import { barsOf, photo, setB } from './code128.fixture';

const TRACKING = 'SPXMY048112345678';
const plain = { module: 3, slant: 0, blur: 0, shade: () => 1, turned: 0 as const };

describe('reading an AWB barcode without the help of the browser', () => {
  it.each([
    ['held straight', plain],
    ['upside down', { ...plain, turned: 180 as const }],
    ['on its side', { ...plain, turned: 90 as const }],
    ['far away', { ...plain, module: 1.7 }],
    ['held at a slant', { ...plain, slant: 0.3 }],
    ['a little out of focus', { ...plain, blur: 1.4 }],
    ['half in the shade', { ...plain, shade: (x: number) => 1 - x * 0.6 }],
  ])('%s', (_, how) => {
    expect(readCode128(photo(barsOf(setB(TRACKING)), how))).toBe(TRACKING);
  });

  it('reads digits packed two by two, as couriers print long numbers', () => {
    const packed = [104, 51, 48, 56, 45, 57, 99, 4, 81, 12, 34, 56, 78];
    expect(readCode128(photo(barsOf(packed), plain))).toBe('SPXMY048112345678');
  });

  it('gives nothing when a bar is wrong, instead of another number', () => {
    const bars = barsOf(setB(TRACKING));
    const [a, b] = [bars.slice(0, 24), bars.slice(30)];
    expect(readCode128(photo([...a, ...bars.slice(36, 42), ...b], plain))).toBeNull();
  });

  it('gives nothing for a barcode cut off by the edge of the picture', () => {
    const whole = photo(barsOf(setB(TRACKING)), plain);
    const width = Math.floor(whole.width * 0.8);
    const data = new Uint8ClampedArray(width * whole.height * 4);
    for (let y = 0; y < whole.height; y += 1) data.set(whole.data.subarray(y * whole.width * 4, (y * whole.width + width) * 4), y * width * 4);
    expect(readCode128({ data, width, height: whole.height })).toBeNull();
  });

  it('gives nothing for an empty table top', () => {
    const data = new Uint8ClampedArray(400 * 200 * 4).map((_, i) => 120 + ((i * 7919) % 23));
    expect(readCode128({ data, width: 400, height: 200 })).toBeNull();
  });
});
