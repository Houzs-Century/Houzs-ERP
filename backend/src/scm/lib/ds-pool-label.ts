import { isDsBatch } from './dead-stock-tags';

export type PooledLine = { id: string; bucket: string; curBatch: string | null; pooled: number; hand: string | null };
export type DsPoolLot = { dsNo: string; bucket: string; qty: number };

/** PURE. The DS number a pooled (not hard-bound) order line shows in
 *  allocated_batch_no (owner 2026-12-15: "take DS014 at rack X"). Lines come in
 *  allocation order. A line holding a piece by hand shows that piece. A line
 *  filled from the pool takes DS pieces of its bucket first, keeping the one it
 *  already shows when that is still free. A line that shows a DS number it no
 *  longer gets is cleared (null). Any other line is left alone (undefined), so
 *  pieces without a DS number keep today's behaviour. */
export function labelPooledDs(lines: readonly PooledLine[], lots: readonly DsPoolLot[]): Map<string, string | null | undefined> {
  const left = new Map<string, number>();
  const byBucket = new Map<string, string[]>();
  for (const l of lots) {
    if (l.qty <= 0) continue;
    left.set(l.dsNo, (left.get(l.dsNo) ?? 0) + l.qty);
    const arr = byBucket.get(l.bucket) ?? [];
    if (!arr.includes(l.dsNo)) arr.push(l.dsNo);
    byBucket.set(l.bucket, arr);
  }
  for (const arr of byBucket.values()) arr.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const out = new Map<string, string | null | undefined>();
  const takeFrom = (ds: string, want: number): number => {
    const have = left.get(ds) ?? 0;
    const t = Math.min(have, want);
    left.set(ds, have - t);
    return t;
  };
  for (const line of lines.filter((x) => x.curBatch && isDsBatch(x.curBatch) && x.pooled > 0 && !x.hand)) {
    const cur = line.curBatch as string;
    if ((byBucket.get(line.bucket) ?? []).includes(cur) && takeFrom(cur, line.pooled) > 0) out.set(line.id, cur);
  }
  for (const line of lines) {
    if (line.hand) { out.set(line.id, line.hand); continue; }
    if (out.has(line.id)) continue;
    let first: string | null = null;
    let want = line.pooled;
    for (const ds of byBucket.get(line.bucket) ?? []) {
      if (want <= 0) break;
      const t = takeFrom(ds, want);
      if (t > 0) { first ??= ds; want -= t; }
    }
    if (first) out.set(line.id, first);
    else if (line.curBatch && isDsBatch(line.curBatch)) out.set(line.id, null);
  }
  return out;
}
