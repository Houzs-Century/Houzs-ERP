/** Which rows of a long table are drawn, and how tall the space above and below them stands. */
export type RowWindow = { start: number; end: number };

/**
 * The rows on screen plus `spare` on each side. `above` is how far the first row's top is above the screen; a table
 * that starts lower down still gets a whole screen of rows, ready for the scroll.
 */
export function rowWindow(count: number, heightAt: (i: number) => number, above: number, view: number, spare: number): RowWindow {
  let first = 0;
  let y = 0;
  while (first < count && y + heightAt(first) <= above) y += heightAt(first++);
  let last = first;
  while (last < count && y < Math.max(0, above) + view) y += heightAt(last++);
  return { start: Math.max(0, first - spare), end: Math.min(count, last + spare) };
}

export function heightBetween(from: number, to: number, heightAt: (i: number) => number): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += heightAt(i);
  return Math.round(sum);
}

/**
 * Keeps each drawn row's own height and returns the height a row never drawn counts at. That height is set once: an
 * average that follows the rows on screen moves the space above them, which moves the rows under the reader. When most
 * drawn rows have a new height the table was laid out again (text wrapped, a new width), so everything is forgotten.
 */
export function rememberHeights(known: Map<string, number>, drawn: ReadonlyArray<readonly [string, number]>, undrawn: number): number {
  const seen = drawn.filter(([, h]) => h > 0);
  const met = seen.filter(([k]) => known.has(k));
  if (met.filter(([k, h]) => known.get(k) !== h).length * 2 > met.length) known.clear();
  const fresh = known.size === 0 && seen.length > 0;
  for (const [k, h] of seen) known.set(k, h);
  return fresh ? seen.reduce((sum, [, h]) => sum + h, 0) / seen.length : undrawn;
}
