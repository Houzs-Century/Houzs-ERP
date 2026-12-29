/** Bar, space, bar, space, bar, space of every Code 128 symbol up to Start C, in modules. */
export const SYMBOL_WIDTHS = `
212222 222122 222221 121223 121322 131222 122213 122312 132212 221213
221312 231212 112232 122132 122231 113222 123122 123221 223211 221132
221231 213212 223112 312131 311222 321122 321221 312212 322112 322211
212123 212321 232121 111323 131123 131321 112313 132113 132311 211313
231113 231311 112133 112331 132131 113123 113321 133121 313121 211331
231131 213113 213311 213131 311123 311321 331121 312113 312311 332111
314111 221411 431111 111224 111422 121124 121421 141122 141221 112214
112412 122114 122411 142112 142211 241211 221114 413111 241112 134111
111242 121142 121241 114212 124112 124211 411212 421112 421211 212141
214121 412121 111143 111341 131141 114113 114311 411113 411311 113141
114131 311141 411131 211412 211214 211232
`.trim().split(/\s+/).map((widths) => Array.from(widths, Number));

const START_A = 103;
const START_C = 105;
const STOP = 106;
export const STOP_WIDTHS = [2, 3, 3, 1, 1, 1, 2];
const CHECK_MODULUS = 103;
const MAX_ERROR = 0.7;
const QUIET_MODULES = 5;
const MIN_CONTRAST = 40;
const LINES = 24;
const LINES_THAT_AGREE = 2;

/** An 8-bit RGBA picture, as `CanvasRenderingContext2D.getImageData` gives it. */
export interface Picture {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

function furthest(runs: readonly number[], at: number, widths: readonly number[]): number {
  const total = widths.reduce((sum, _, i) => sum + (runs[at + i] ?? 0), 0);
  const modules = widths.reduce((sum, w) => sum + w, 0);
  if (total === 0) return Infinity;
  return Math.max(...widths.map((w, i) => Math.abs(((runs[at + i] ?? 0) * modules) / total - w)));
}

function symbolAt(runs: readonly number[], at: number): number | null {
  if (at + 6 > runs.length) return null;
  const stop = at + 7 <= runs.length ? furthest(runs, at, STOP_WIDTHS) : Infinity;
  let best = stop < MAX_ERROR ? STOP : -1;
  let error = Math.min(stop, MAX_ERROR);
  SYMBOL_WIDTHS.forEach((widths, value) => {
    const e = furthest(runs, at, widths);
    if (e < error) { error = e; best = value; }
  });
  return best === -1 ? null : best;
}

type CodeSet = 'A' | 'B' | 'C';
const SET_OF_START: Record<number, CodeSet> = { 103: 'A', 104: 'B', 105: 'C' };
const SWITCH: Record<CodeSet, Record<number, CodeSet | undefined>> = {
  A: { 99: 'C', 100: 'B' },
  B: { 99: 'C', 101: 'A' },
  C: { 100: 'B', 101: 'A' },
};
const SHIFT = 98;
const FIRST_FUNCTION = 96;

function textOf(values: readonly number[]): string | null {
  let set = SET_OF_START[values[0]!]!;
  let shifted = false;
  let text = '';
  for (const value of values.slice(1)) {
    const to = SWITCH[set][value];
    if (to) { set = to; continue; }
    if (set === 'C') {
      if (value < 100) text += String(value).padStart(2, '0');
      continue;
    }
    if (value === SHIFT) { shifted = true; continue; }
    if (value >= FIRST_FUNCTION) continue;
    const shown: CodeSet = shifted ? (set === 'A' ? 'B' : 'A') : set;
    shifted = false;
    text += String.fromCharCode(shown === 'A' && value >= 64 ? value - 64 : value + 32);
  }
  return text === '' ? null : text;
}

function readFrom(runs: readonly number[], at: number): string | null {
  const module = runs.slice(at, at + 6).reduce((sum, r) => sum + r, 0) / 11;
  if ((runs[at - 1] ?? 0) < module * QUIET_MODULES) return null;
  const start = symbolAt(runs, at);
  if (start === null || start < START_A || start > START_C) return null;
  const values = [start];
  for (let i = at + 6; ; i += 6) {
    const value = symbolAt(runs, i);
    if (value === null || (value >= START_A && value !== STOP)) return null;
    if (value === STOP) break;
    values.push(value);
  }
  const check = values.pop();
  if (values.length < 2) return null;
  const sum = values.reduce((total, value, i) => total + value * Math.max(i, 1), 0);
  return sum % CHECK_MODULUS === check ? textOf(values) : null;
}

function runsOf(line: Float32Array): number[] {
  const reach = Math.max(8, Math.round(line.length / 16));
  const blocks = Math.ceil(line.length / reach);
  const low = new Float32Array(blocks).fill(255);
  const high = new Float32Array(blocks);
  line.forEach((v, i) => {
    const b = Math.floor(i / reach);
    low[b] = Math.min(low[b]!, v);
    high[b] = Math.max(high[b]!, v);
  });
  const runs: number[] = [];
  let dark = false;
  let edge = 0;
  let before = 255;
  line.forEach((v, i) => {
    const b = Math.floor(i / reach);
    const lo = Math.min(low[b]!, low[Math.max(0, b - 1)]!, low[Math.min(blocks - 1, b + 1)]!);
    const hi = Math.max(high[b]!, high[Math.max(0, b - 1)]!, high[Math.min(blocks - 1, b + 1)]!);
    const middle = (lo + hi) / 2;
    const isDark = hi - lo >= MIN_CONTRAST && v < middle;
    if (isDark !== dark) {
      const step = v - before;
      const crossing = step === 0 ? i : i - 1 + Math.min(1, Math.max(0, (middle - before) / step));
      runs.push(crossing - edge);
      edge = crossing;
      dark = isDark;
    }
    before = v;
  });
  runs.push(line.length - edge);
  return runs;
}

function readRuns(runs: readonly number[]): string | null {
  for (let at = 1; at + 19 <= runs.length; at += 2) {
    const text = readFrom(runs, at);
    if (text !== null) return text;
  }
  return null;
}

function readLine(line: Float32Array): string | null {
  const runs = runsOf(line);
  const forward = readRuns(runs);
  if (forward !== null) return forward;
  const back = [...runs].reverse();
  return readRuns(runs.length % 2 === 1 ? back : [0, ...back]);
}

/**
 * Reads a Code 128 barcode from a camera picture, for phones whose browser has no barcode reader (iPhone).
 * The bars may stand or lie, and may be upside down. Two lines must read the same text, so a blurred line gives nothing.
 */
export function readCode128({ data, width, height }: Picture): string | null {
  const grey = (x: number, y: number): number => {
    const i = (y * width + x) * 4;
    return data[i]! * 0.299 + data[i + 1]! * 0.587 + data[i + 2]! * 0.114;
  };
  const seen = new Map<string, number>();
  for (let n = 0; n < LINES; n += 1) {
    const share = (n + 0.5) / LINES;
    const y = Math.floor(share * height);
    const x = Math.floor(share * width);
    const lines = [Float32Array.from({ length: width }, (_, i) => grey(i, y)), Float32Array.from({ length: height }, (_, i) => grey(x, i))];
    for (const line of lines) {
      const text = readLine(line);
      if (text === null) continue;
      const times = (seen.get(text) ?? 0) + 1;
      if (times >= LINES_THAT_AGREE) return text;
      seen.set(text, times);
    }
  }
  return null;
}
