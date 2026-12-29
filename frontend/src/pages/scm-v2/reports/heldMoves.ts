// ----------------------------------------------------------------------------
// heldMoves — the rows dragged on the Finance reports and not saved yet, by report (owner
// 2026-12-29: 「拖了后，离开前会问要不要保存下来」). They outlive the table they were dragged
// on: All departments and one department's page, a month and the year are one report, and
// going from one to another neither loses them nor asks. As long as a row is held, leaving
// the report asks (lib/leaveGuard.ts): saved, let go, or stay.
// ----------------------------------------------------------------------------

import { useSyncExternalStore } from 'react';
import { holdLeaveGuard } from '../../../lib/leaveGuard';
import { holdUnsavedWork } from '../../../lib/unsavedWork';
import { LayoutChangedMeanwhile, type LayoutMove, type ReportKey } from '../../../vendor/scm/lib/report-layout';

export type HeldMove = { move: LayoutMove; label: string };
/** `saved`: what was held is saved, and nobody has closed the words that say so. */
type State = { moves: readonly HeldMove[]; saving: boolean; saved: boolean };
type Save = (moves: readonly LayoutMove[]) => Promise<unknown>;

/** The reports of the Accounting page share its address, each under its `tab`. */
export const REPORT_PLACE: readonly string[] = ['tab'];
const NOTHING: State = { moves: [], saving: false, saved: false };
const states = new Map<ReportKey, State>();
const guards = new Map<ReportKey, () => void>();
const listeners = new Set<() => void>();

const stateOf = (report: ReportKey): State => states.get(report) ?? NOTHING;
const letGo = (report: ReportKey): void => { guards.get(report)?.(); guards.delete(report); };
function set(report: ReportKey, state: State): void {
  states.set(report, state);
  if (state.moves.length === 0) letGo(report);
  listeners.forEach((hear) => hear());
}
const subscribe = (hear: () => void): (() => void) => { listeners.add(hear); return () => { listeners.delete(hear); }; };

export const useHeldMoves = (report: ReportKey): State => useSyncExternalStore(subscribe, () => stateOf(report));
export const heldMovesOf = (report: ReportKey): readonly LayoutMove[] => stateOf(report).moves.map((h) => h.move);

/** Takes one more move, to be saved by `save` with those before it. */
export function holdMove(report: ReportKey, held: HeldMove, save: Save): void {
  const { moves, saving } = stateOf(report);
  set(report, { moves: [...moves, held], saving, saved: false });
  letGo(report);
  const guard = holdLeaveGuard(REPORT_PLACE, { save: () => saveHeldMoves(report, save), discard: () => dropHeldMoves(report) });
  const work = holdUnsavedWork();
  guards.set(report, () => { guard(); work(); });
}
/** The last one back. */
export const undoHeldMove = (report: ReportKey): void => set(report, { ...NOTHING, moves: stateOf(report).moves.slice(0, -1) });
/** All of them back: the rows stand as the layout is saved. */
export const dropHeldMoves = (report: ReportKey): void => set(report, NOTHING);
export const closeSavedWords = (report: ReportKey): void => { if (stateOf(report).saved) set(report, { ...stateOf(report), saved: false }); };

/** Saves them all at once; false where it was refused, which the save itself has said. Those that can no longer be made are
    let go, the others stay held, and so does a row dragged while it was saving. */
export async function saveHeldMoves(report: ReportKey, save: Save): Promise<boolean> {
  const { moves } = stateOf(report);
  set(report, { moves, saving: true, saved: false });
  const since = (): readonly HeldMove[] => stateOf(report).moves.filter((h) => !moves.includes(h));
  try {
    await save(moves.map((h) => h.move));
    set(report, { moves: since(), saving: false, saved: true });
    return true;
  } catch (e) {
    const still = e instanceof LayoutChangedMeanwhile ? moves.filter((h) => e.still.includes(h.move)) : moves;
    set(report, { moves: [...still, ...since()], saving: false, saved: false });
    return false;
  }
}
