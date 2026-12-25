type PendingSource = { soItemId: string; docNo: string; itemCode: string; remaining: number; lineSeq: number };

/**
 * The DO header note naming what its Sales Orders still owe after this DO (owner 2026-12-22):
 * every line of those orders with quantity left once this DO's picks are taken off. Null when
 * nothing is left, so a DO that finishes its orders carries no note.
 */
export function pendingItemsNote(lines: Iterable<PendingSource>, pickQtyById: ReadonlyMap<string, number>): string | null {
  const byDoc = new Map<string, Array<{ seq: number; text: string }>>();
  for (const l of lines) {
    const left = l.remaining - (pickQtyById.get(l.soItemId) ?? 0);
    if (!(left > 0)) continue;
    const arr = byDoc.get(l.docNo) ?? [];
    arr.push({ seq: l.lineSeq, text: `${l.itemCode} x${left}` });
    byDoc.set(l.docNo, arr);
  }
  if (byDoc.size === 0) return null;
  const parts = [...byDoc.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([doc, items]) => `${doc}: ${items.sort((a, b) => a.seq - b.seq).map((i) => i.text).join(', ')}`);
  return `Pending items, not on this DO - ${parts.join('; ')}`;
}
