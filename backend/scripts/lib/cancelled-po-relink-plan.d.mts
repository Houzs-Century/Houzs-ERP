import type { RelinkCandidate, RelinkMove, RelinkSource } from '../../src/scm/lib/relink-cancelled-po';

export function planBackfillRelinks(
  sources: readonly RelinkSource[],
  candidates: readonly RelinkCandidate[],
  cancelAt: ReadonlyMap<string, string>,
): RelinkMove[];
