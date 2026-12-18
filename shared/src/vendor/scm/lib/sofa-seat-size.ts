import { REQUIRED_VARIANT_AXES_BY_CATEGORY } from '@2990s/shared/so-variant-rule';

/** Seat size printed on the PO sofa layout (owner 2026-12-17): inches as the
 *  order stores them and centimetres at the trade's 1" = 2.5 cm. */
export const CM_PER_INCH = 2.5;

/** One module of a drawn sofa and the seat size its order line carries. */
export type SeatOfModule = { moduleId: string; inches: number | null };

/** One printed row of the seat size table. */
export type SeatSizeRow = { modules: string; soNo: string; inches: number; cm: number };

const numberIn = (raw: unknown): number | null => {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : null;
  if (typeof raw !== 'string') return null;
  const m = /(\d+(?:\.\d+)?)/.exec(raw);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const SEAT_SIZE_KEYS: readonly string[] =
  REQUIRED_VARIANT_AXES_BY_CATEGORY.sofa?.find((a) => a.key === 'seatHeight')?.aliases ?? ['seatHeight'];

/** The seat size (inches) a sofa line's variants carry: the sofa Seat Size
 *  axis and its aliases (so-variant-rule.ts), else the POS summary's
 *  `· 24"`. Null when the line carries none: never a default. */
export function seatInchesOf(variants: Record<string, unknown> | null | undefined): number | null {
  if (!variants || typeof variants !== 'object') return null;
  for (const key of SEAT_SIZE_KEYS) {
    const n = numberIn(variants[key]);
    if (n !== null) return n;
  }
  const summary = typeof variants.summary === 'string' ? variants.summary : '';
  const m = /·\s*(\d+(?:\.\d+)?)\s*(?:"|″)/.exec(summary);
  return m ? numberIn(m[1]) : null;
}

/** Centimetres at 1" = 2.5 cm, rounded to the nearest whole cm. */
export const seatCm = (inches: number): number => Math.round(inches * CM_PER_INCH);

const fmtInches = (inches: number): string => `${Number.isInteger(inches) ? inches : inches.toFixed(1)}"`;

/** `24" (60 cm)`: the ASCII inch mark, because the PDF's Helvetica has no ″. */
export const seatSizeText = (inches: number): string => `${fmtInches(inches)} (${seatCm(inches)} cm)`;

const distinctInches = (seats: readonly SeatOfModule[]): number[] =>
  [...new Set(seats.map((s) => s.inches).filter((n): n is number => n !== null))].sort((a, b) => a - b);

/** The label above one sofa's drawing, or null when no module carries a seat
 *  size. Two sizes in one sofa name both; the table gives their centimetres. */
export function seatLabelOf(seats: readonly SeatOfModule[]): string | null {
  const sizes = distinctInches(seats);
  if (sizes.length === 0) return null;
  if (sizes.length === 1) return `Seat size ${seatSizeText(sizes[0]!)}`;
  return `Seat size ${sizes.map(fmtInches).join(' / ')}`;
}

/** The table rows: one per seat size of each sofa, naming its modules. */
export function seatSizeRows(sofas: ReadonlyArray<{ seats: readonly SeatOfModule[]; soNo: string }>): SeatSizeRow[] {
  const rows: SeatSizeRow[] = [];
  for (const s of sofas) {
    for (const inches of distinctInches(s.seats)) {
      const modules = s.seats.filter((m) => m.inches === inches).map((m) => m.moduleId).join(' + ');
      rows.push({ modules, soNo: s.soNo, inches, cm: seatCm(inches) });
    }
  }
  return rows;
}
