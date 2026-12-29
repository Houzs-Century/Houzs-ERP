/* The rows dragged on a Finance report and not saved yet (owner 2026-12-29: 「拖了后，离开前会问要不要保存下来」). Pinned: each
   report holds its own, in the order they were dragged; as long as one is held, leaving asks, and saving on leaving saves
   them; saved all at once, refused they stay, and where the layout was changed meanwhile only those that can still be made
   do; a row dragged while they are being saved is held for the next save. */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { confirmLeaving, leaveGuardActive, setLeaveGuardAsker } from '../../../lib/leaveGuard';
import { LayoutChangedMeanwhile, type LayoutMove } from '../../../vendor/scm/lib/report-layout';
import { nothingHeld } from './dragRows.testutil';
import { closeSavedWords, dropHeldMoves, heldMovesOf, holdMove, saveHeldMoves, undoHeldMove, useHeldMoves } from './heldMoves';

const move = (code: string): LayoutMove => ({ block: 'expenses', item: { kind: 'account', code }, to: { kind: 'end' } });
const [RENT, PAY, TOLL] = [move('900-R001'), move('900-S001'), move('900-T001')];
type Moves = readonly LayoutMove[];
const saving = () => vi.fn<(moves: Moves) => Promise<unknown>>(async () => null);
const hold = (m: LayoutMove, save: (moves: Moves) => Promise<unknown> = saving()) => act(() => holdMove('pnl', { move: m, label: 'a line' }, save));
beforeEach(nothingHeld);

test('each report holds its own, in order; the last one back, or all of them; leaving asks as long as one is held', () => {
  const { result } = renderHook(() => ({ pnl: useHeldMoves('pnl'), rp: useHeldMoves('rp') }));
  expect(leaveGuardActive()).toBe(false);
  hold(RENT);
  hold(PAY);
  act(() => holdMove('rp', { move: TOLL, label: 'TOLL' }, saving()));
  expect([result.current.pnl.moves.map((h) => h.move), result.current.rp.moves.map((h) => h.label), leaveGuardActive()]).toEqual([[RENT, PAY], ['TOLL'], true]);
  act(() => undoHeldMove('pnl'));
  expect(heldMovesOf('pnl')).toEqual([RENT]);
  act(() => dropHeldMoves('pnl'));
  expect([heldMovesOf('pnl'), heldMovesOf('rp'), leaveGuardActive()]).toEqual([[], [TOLL], true]);
  act(() => dropHeldMoves('rp'));
  expect(leaveGuardActive()).toBe(false);
});

describe('saved', () => {
  test('all at once, and it says so until its words are closed or another row is dragged', async () => {
    const { result } = renderHook(() => useHeldMoves('pnl'));
    const save = saving();
    hold(RENT);
    hold(PAY);
    await act(async () => { expect(await saveHeldMoves('pnl', save)).toBe(true); });
    expect(save.mock.calls).toEqual([[[RENT, PAY]]]);
    expect([result.current, leaveGuardActive()]).toEqual([{ moves: [], saving: false, saved: true }, false]);
    act(() => closeSavedWords('pnl'));
    expect(result.current.saved).toBe(false);
    hold(RENT);
    await act(async () => { await saveHeldMoves('pnl', save); });
    hold(PAY);
    expect([result.current.saved, result.current.moves.length]).toEqual([false, 1]);
  });

  test('refused, they are all still held; changed meanwhile, those that can still be made', async () => {
    hold(RENT);
    hold(PAY);
    const answer = async (e: Error) => { await act(async () => { expect(await saveHeldMoves('pnl', () => Promise.reject(e))).toBe(false); }); return heldMovesOf('pnl'); };
    expect(await answer(new Error('Not allowed.'))).toEqual([RENT, PAY]);
    expect(await answer(new LayoutChangedMeanwhile([PAY]))).toEqual([PAY]);
    expect(leaveGuardActive()).toBe(true);
    expect(await answer(new LayoutChangedMeanwhile([]))).toEqual([]);
    expect(leaveGuardActive()).toBe(false);
  });

  test('a row dragged meanwhile is held on, whether the save goes through or not', async () => {
    const during = (then: () => void) => async () => { await Promise.resolve(); holdMove('pnl', { move: TOLL, label: 'TOLL' }, saving()); then(); };
    hold(RENT);
    await act(async () => { await saveHeldMoves('pnl', during(() => {})); });
    expect([heldMovesOf('pnl'), leaveGuardActive()]).toEqual([[TOLL], true]);
    act(() => dropHeldMoves('pnl'));
    hold(RENT);
    await act(async () => { await saveHeldMoves('pnl', during(() => { throw new Error('Not allowed.'); })); });
    expect(heldMovesOf('pnl')).toEqual([RENT, TOLL]);
  });
});

test('leaving: to save them saves them with what the last one was held with; refused, it stays', async () => {
  const [first, last] = [saving(), saving()];
  hold(RENT, first);
  hold(PAY, last);
  setLeaveGuardAsker(async () => 'save');
  last.mockRejectedValueOnce(new Error('Not allowed.'));
  await act(async () => { expect(await confirmLeaving()).toBe(false); });
  expect(heldMovesOf('pnl')).toEqual([RENT, PAY]);
  await act(async () => { expect(await confirmLeaving()).toBe(true); });
  expect([first.mock.calls.length, last.mock.calls.length, heldMovesOf('pnl')]).toEqual([0, 2, []]);
});
