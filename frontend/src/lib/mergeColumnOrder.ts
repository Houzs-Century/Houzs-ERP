/** A saved column order, plus every board column it does not name yet, each placed right after the nearest earlier board column already placed (a new column lands beside its neighbour, not at the end). */
export function mergeColumnOrder(saved: readonly string[], board: readonly string[]): string[] {
  const known = new Set(board);
  const out = saved.filter((k, i) => known.has(k) && saved.indexOf(k) === i);
  const placed = new Set(out);
  board.forEach((key, i) => {
    if (placed.has(key)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j -= 1) {
      const idx = out.indexOf(board[j]!);
      if (idx >= 0) { at = idx + 1; break; }
    }
    out.splice(at, 0, key);
    placed.add(key);
  });
  return out;
}
