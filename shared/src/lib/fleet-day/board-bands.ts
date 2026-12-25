import type { PlanningOrder } from './types';
import { rowRefOf } from './row-target';

/** A Delivery Planning board band: 1 = within 15 days, 2 = 16-30, 3 = 31-60, 4 = 61-90, 5 = further or no date. */
export type BandNo = 1 | 2 | 3 | 4 | 5;
const BAND_FAR: Array<[BandNo, number]> = [[1, 15], [2, 30], [3, 60], [4, 90]];

/** The band of a YYYY-MM-DD day (same rule as the server's bandOf). */
export function bandOfDay(day: string | null, today: string): BandNo {
  if (!day) return 5;
  const days = Math.abs(Math.round((Date.parse(`${day.slice(0, 10)}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000));
  for (const [band, far] of BAND_FAR) if (days <= far) return band;
  return 5;
}

/** Load order: the page's own band first, then the rest nearest first. */
export function bandOrder(first: BandNo): BandNo[] {
  return [first, ...([1, 2, 3, 4, 5] as BandNo[]).filter((b) => b !== first)];
}

const rowKey = (o: PlanningOrder) => `${o.row_type}:${rowRefOf(o)}`;

/** Band rows in load order, each row once. */
export function mergeBands(parts: ReadonlyArray<readonly PlanningOrder[]>): PlanningOrder[] {
  const seen = new Set<string>();
  const out: PlanningOrder[] = [];
  for (const rows of parts) for (const o of rows) if (!seen.has(rowKey(o))) { seen.add(rowKey(o)); out.push(o); }
  return out;
}

