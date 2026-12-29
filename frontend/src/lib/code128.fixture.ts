import { STOP_WIDTHS, SYMBOL_WIDTHS, type Picture } from './code128';

/** Widths of the bars and spaces for these symbol values, the start first; the check and the stop are added. */
export function barsOf(values: readonly number[]): number[] {
  const check = values.reduce((sum, v, i) => sum + v * Math.max(i, 1), 0) % 103;
  return [...[...values, check].flatMap((v) => SYMBOL_WIDTHS[v]!), ...STOP_WIDTHS];
}

/** The symbol values of printable text in set B. */
export const setB = (text: string): number[] => [104, ...Array.from(text, (c) => c.charCodeAt(0) - 32)];

/** A picture of a barcode as a camera may see it. `shade` gives the light at a place, `slant` leans the bars. */
export function photo(bars: readonly number[], { module, slant, blur, shade, turned }: {
  module: number; slant: number; blur: number; shade: (x: number, y: number) => number; turned: 0 | 90 | 180;
}): Picture {
  const quiet = 14;
  const modules = bars.reduce((a, b) => a + b, 0) + quiet * 2;
  const across = Math.ceil(modules * module);
  const down = 160;
  const edges = bars.reduce<number[]>((all, w) => [...all, all.at(-1)! + w], [quiet]).map((m) => m * module);
  const inkAt = (x: number): number => {
    const i = edges.findIndex((e) => e > x);
    return i > 0 && i % 2 === 1 ? 0 : 1;
  };
  const light = (x: number, y: number): number => {
    const at = x + (y - down / 2) * slant;
    const steps = [-1, -0.5, 0, 0.5, 1].map((s) => inkAt(at + s * blur));
    return (30 + 200 * (steps.reduce((a, b) => a + b, 0) / steps.length)) * shade(x / across, y / down);
  };
  const [width, height] = turned === 90 ? [down, across] : [across, down];
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const v = turned === 90 ? light(y, x) : turned === 180 ? light(across - 1 - x, y) : light(x, y);
      data.set([v, v, v, 255], (y * width + x) * 4);
    }
  }
  return { data, width, height };
}
