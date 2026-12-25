import { inFabricPool } from '../../../vendor/shared/fabric-pool';

export type SeriesTick = { state: 'all' | 'some' | 'none'; picked: number };

/** How much of one fabric series a Model's fabric pool offers. The pool holds
 *  series ids and colour ids side by side (docs/bugs/0814), so a series counts
 *  as ticked when the pool names it or names every one of its colours
 *  (2990-0082). */
export function seriesTick(
  pool: readonly string[],
  seriesId: string,
  colourIds: readonly string[],
): SeriesTick {
  if (inFabricPool(pool, seriesId)) return { state: 'all', picked: colourIds.length };
  const picked = colourIds.filter((c) => inFabricPool(pool, c)).length;
  if (picked === 0) return { state: 'none', picked };
  return { state: picked === colourIds.length ? 'all' : 'some', picked };
}

/** The pool after one click on a series chip: a fully ticked series leaves the
 *  pool, any other becomes the series id alone. Entries of other series stay. */
export function toggleSeries(
  pool: readonly string[],
  seriesId: string,
  colourIds: readonly string[],
): string[] {
  const own = [seriesId, ...colourIds];
  const rest = pool.filter((p) => !inFabricPool(own, p));
  return seriesTick(pool, seriesId, colourIds).state === 'all' ? rest : [...rest, seriesId];
}
