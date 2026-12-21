const EMPTY = { total: 0, attached: 0, hadFiles: [], missed: [], todo: [] };

/** The state after listing more documents: what an earlier list did is kept, and
 *  a document it could not read is not listed again. `first` caps the new list,
 *  taken in document-id order so both kinds and both companies are in it. */
export function nextOldScanList(previous, documents, first) {
  const done = previous ?? EMPTY;
  if (done.todo.length > 0) throw new Error('A list is still running');
  const known = new Set(done.missed);
  const open = documents.filter((d) => !known.has(d.docNo)).sort((a, b) => (a.docId < b.docId ? -1 : 1));
  const todo = first == null ? open : open.slice(0, first);
  return { ...done, total: done.total + todo.length, todo };
}

/** FIRST from the environment: null when absent, otherwise a whole number above 0. */
export function readFirst(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  if (!/^[1-9]\d*$/.test(text)) throw new Error('FIRST must be a whole number above 0');
  return Number(text);
}
