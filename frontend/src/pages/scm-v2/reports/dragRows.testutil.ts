import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, vi } from 'vitest';
import { resetLeaveGuardForTests } from '../../../lib/leaveGuard';
import type { Layout, LayoutItem, ReportKey } from '../../../vendor/scm/lib/report-layout';
import { row } from '../forecastTable.testutil';
import { dropHeldMoves } from './heldMoves';

/** As every test begins: no row moved on any report, nobody to ask on leaving. */
export const nothingHeld = () => {
  for (const report of ['pnl', 'balance_sheet', 'rp', 'performance'] satisfies ReportKey[]) dropHeldMoves(report);
  resetLeaveGuardForTests();
};

export const TOP = 300;
export const HEIGHT = 40;
/** Every element at the same place in the window, as tall as a row; what it gives puts it back. */
export const inTheWindow = () => {
  const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, TOP, 900, HEIGHT));
  return () => box.mockRestore();
};

export const carried = { setData: vi.fn(), effectAllowed: 'none' };
/** The cell a row is held by. */
export const nameOf = (id: string): HTMLElement => row(id).firstElementChild as HTMLElement;
/** The mouse with something held, this far down the row; whether the row would take it. */
export const mouse = (kind: 'dragEnter' | 'dragOver' | 'drop', target: Element, partDown = 0.5): boolean => {
  const e = createEvent[kind](target, { dataTransfer: carried });
  Object.defineProperty(e, 'clientY', { value: TOP + partDown * HEIGHT });
  return !fireEvent(target, e);
};
export const lift = (id: string) => fireEvent.dragStart(nameOf(id), { dataTransfer: carried });
export const drop = async (over: string, part: number) => { await act(async () => { mouse('drop', nameOf(over), part); }); };
/** A row held by its name, moved to this far down another and let go: held there, not saved. */
export const drag = async (id: string, over: string, part: number) => {
  lift(id);
  expect(mouse('dragOver', nameOf(over), part)).toBe(true);
  await drop(over, part);
};
const theBar = (): HTMLElement | undefined => screen.queryAllByRole('status').find((el) => / not saved yet|^Saving where the rows stand|^Saved for every company/.test(el.textContent));
/** What the bar under the table says, its buttons apart; null while there is none. */
export const bar = (): string | null => theBar()?.querySelector('span')?.textContent ?? null;
export const settled = () => waitFor(() => expect(screen.queryByText('Saving where the rows stand…')).toBeNull());
const pressOnBar = (name: string) => act(async () => { fireEvent.click(within(theBar()!).getByRole('button', { name })); });
export const pressSave = () => pressOnBar('Save');
/** The moves saved, or refused. */
export const saveMoves = async () => { await pressSave(); await settled(); };
export const undoLast = () => pressOnBar('Undo the last');
export const doNotSave = () => pressOnBar('Don’t save');
export const closeBar = () => pressOnBar('Close');
export const mark = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-mark]:not([hidden])');
/** The rows that can be held, in order. */
export const draggable = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('tr[data-row] > :first-child')].filter((cell) => cell.draggable).map((cell) => cell.closest<HTMLElement>('tr')!.dataset.row!);

/** A block of a layout in short: a group with what it holds, an account by its code, a subtotal by its id. */
export const shape = (items: readonly LayoutItem[]): unknown[] => items.map((it) => (it.kind === 'category' ? { [it.id]: shape(it.children) } : it.kind === 'account' ? it.code : it.id));
export const shapeOf = (layout: Layout, block: string): unknown[] => shape(layout.blocks[block] ?? []);
