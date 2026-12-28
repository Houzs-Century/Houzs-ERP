import { planPoRelinks } from '../../src/scm/lib/relink-cancelled-po.ts';

/** Plans cancelled orders oldest cancel first (no cancel time goes last). A live
 *  line takes at most one PO line across the run. */
export function planBackfillRelinks(sources, candidates, cancelAt) {
  const docs = [...new Set(sources.map((s) => s.fromDocNo))].sort((a, b) => {
    const x = cancelAt.get(a) ?? null;
    const y = cancelAt.get(b) ?? null;
    if (x !== y) {
      if (x == null) return 1;
      if (y == null) return -1;
      return x < y ? -1 : 1;
    }
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const pool = candidates.map((c) => ({ ...c }));
  const byId = new Map(pool.map((c) => [c.id, c]));
  const moves = [];
  for (const doc of docs) {
    for (const move of planPoRelinks(sources.filter((s) => s.fromDocNo === doc), pool)) {
      moves.push(move);
      byId.get(move.toSoItemId).hasPo = true;
    }
  }
  return moves;
}
