import { fmtDate } from '../../../../../shared/src/vendor/shared/format';

export type Sides = readonly [number, number, number];
/** What staff key in for one parcel. */
export type Measures = { kg: string; size: readonly [string, string, string] };
/** One piece of a product with its packing (SKU Master). */
export type Pack = { weightG: number | null; sizeMm: Sides | null };
/** The newest parcel that held only this product, `qty` pieces of it. */
export type LastParcel = { doNumber: string; at: string; qty: number; weightG: number; sizeMm: Sides | null };
/** Absent when the ERP that answered is older than this screen. */
export type ItemMeasures = { pack?: Pack | null; last?: LastParcel | null };
type Goods = ItemMeasures & { itemCode: string; description: string | null; qty: number };

export const EMPTY: Measures = { kg: '', size: ['', '', ''] };

/** A typed number times `by`, whole; null when it is not a number. */
export const scaled = (text: string, by: number): number | null => {
  const t = text.trim().replace(',', '.');
  return /^\d+(\.\d+)?$/.test(t) ? Math.round(Number(t) * by) : null;
};
export const kgText = (g: number): string => (g / 1000).toFixed(g % 10 === 0 ? 2 : 3);
const cmTexts = (size: Sides | null): Measures['size'] => (size ? [String(size[0] / 10), String(size[1] / 10), String(size[2] / 10)] : EMPTY.size);
export const sizeText = (size: Sides | null): string => (size ? cmTexts(size).join(' x ') : '');

/** A typed product weight in grams; null when blank, undefined when it is not one. */
export function parsePackKg(text: string): number | null | undefined {
  if (text.trim() === '') return null;
  const g = scaled(text, 1000);
  return g !== null && g > 0 && g <= 1_000_000 ? g : undefined;
}

/** Typed sides in millimetres; null when all are blank, undefined when they are not a size. */
export function parsePackSize(size: Measures['size']): Sides | null | undefined {
  if (size.every((s) => s.trim() === '')) return null;
  const mm = size.map((s) => scaled(s, 10));
  return mm.every((n): n is number => n !== null && n > 0 && n <= 10_000) ? [mm[0]!, mm[1]!, mm[2]!] : undefined;
}

type Known = { from: 'product' | 'last'; g: number; each: number };
function weightOf({ pack, last, qty }: Goods): Known | null {
  if (pack?.weightG) return { from: 'product', g: pack.weightG * qty, each: pack.weightG };
  return last ? { from: 'last', g: Math.round((last.weightG * qty) / last.qty), each: Math.round(last.weightG / last.qty) } : null;
}

type Fill = Measures & { weightFrom: string | null; sizeFrom: string | null; words: string; unknown: string[] };
const SOURCES = { product: 'product data', last: 'last time' } as const;

/** PURE. The numbers a parcel with these goods starts with: the product's own, then the last parcel's. A size is known only for one piece, or for the same goods as last time. */
export function fillFor(lines: readonly Goods[]): Fill {
  const first = lines.at(0);
  if (!first) return { ...EMPTY, weightFrom: null, sizeFrom: null, words: '', unknown: [] };
  const known = lines.map(weightOf);
  const unknown = [...new Set(lines.filter((_, i) => known[i] === null).map((l) => l.description?.trim() || l.itemCode))];
  const weights = known.filter((k): k is Known => k !== null);
  const weightFrom = unknown.length > 0 ? null : [...new Set(weights.map((k) => SOURCES[k.from]))].sort().reverse().join(' and ');

  const qty = lines.reduce((n, l) => n + l.qty, 0);
  const oneItem = lines.every((l) => l.itemCode === first.itemCode);
  const again = oneItem && first.last?.qty === qty ? first.last : null;
  const ownSize = qty === 1 ? first.pack?.sizeMm ?? null : null;
  const size = ownSize ?? again?.sizeMm ?? null;
  const sizeFrom = size === null ? null : ownSize ? SOURCES.product : SOURCES.last;
  const total = again && weightFrom === SOURCES.last ? again.weightG : weights.reduce((n, k) => n + k.g, 0);

  const sum = oneItem && qty > 1 && weights[0] ? `: ${qty} x ${kgText(weights[0].each)} kg` : '';
  const words = again && weightFrom === SOURCES.last && sizeFrom !== SOURCES.product ? `Same as last time: ${again.doNumber}, ${fmtDate(again.at)}`
    : sizeFrom !== null && sizeFrom === weightFrom ? `Weight and size from ${weightFrom}`
      : `Weight from ${weightFrom}${sum}`;
  return { kg: weightFrom === null ? '' : kgText(total), size: cmTexts(size), weightFrom, sizeFrom, words, unknown };
}

const sameSize = (a: Measures['size'], b: Measures['size']): boolean => a.every((s, i) => s === b[i]);

/** PURE. The numbers of a parcel whose goods change: what staff typed stays, what was filled in is filled in anew. */
export function refilled(now: Measures, before: readonly Goods[], after: readonly Goods[]): Measures {
  const was = fillFor(before);
  const next = fillFor(after);
  return { kg: now.kg === was.kg ? next.kg : now.kg, size: sameSize(now.size, was.size) ? next.size : now.size };
}

export type MeasureNote = { tone: 'filled' | 'typed' | 'missing'; text: string };

/** PURE. Where the numbers of a parcel come from, or which goods have no weight yet. */
export function measureNote(now: Measures, lines: readonly Goods[]): MeasureNote | null {
  if (lines.length === 0) return null;
  const fill = fillFor(lines);
  if (now.kg.trim() === '') return fill.unknown.length > 0 ? { tone: 'missing', text: `No weight yet for ${fill.unknown.join(', ')}. Weigh the parcel.` } : null;
  if (now.kg !== fill.kg) return { tone: 'typed', text: 'Typed by you' };
  return sameSize(now.size, fill.size) ? { tone: 'filled', text: fill.words } : { tone: 'filled', text: `Weight from ${fill.weightFrom}, size typed by you` };
}
