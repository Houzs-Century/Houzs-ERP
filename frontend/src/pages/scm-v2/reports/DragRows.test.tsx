/* One account printed as several rows, a kind of customer payment or a team each, is one place for what is dragged (owner
   2026-12-28: 「我希望houzs的报表特别是cash flow， pnl都要能拖」): the mark is above the first of them or below the last,
   whichever of them the mouse is over, and not at all where that edge is out of sight; held, all of them are. */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Layout } from '../../../vendor/scm/lib/report-layout';
import { DragRows } from './DragRows';
import { carried, drop, lift, mark, nameOf, shapeOf } from './dragRows.testutil';
import { laidRows, type TableRow } from './layoutDrop';
import type { TableDrag } from './useLayoutMoves';
import { withMove } from '../../../vendor/scm/lib/report-layout';

const LAYOUT: Layout = {
  version: 1,
  blocks: { accounts: [{ kind: 'category', id: 'in', label: 'In', flow: 'in', children: [{ kind: 'account', code: '590-0000', flow: 'in' }, { kind: 'account', code: '300-0000', flow: 'in' }, { kind: 'account', code: '591-0000', flow: 'in' }] }] },
};
const line = (id: string, code: string, part = false): TableRow => ({ id, depth: 1, label: id, node: id, line: { code, flow: 'in', part } });
const ROWS: TableRow[] = [
  { id: 'in', depth: 0, label: 'In', node: 'in', line: null }, line('other', '590-0000'), line('card', '300-0000', true), line('cash', '300-0000', true), line('online', '300-0000', true), line('last', '591-0000'),
];
const HIGH = 40;
let scrolled = 0;
const move = vi.fn(async (_move: unknown, _label: string) => {});
const draw = () => {
  const drag: TableDrag = { report: 'rp', moves: { layout: LAYOUT, saving: false, last: null, move, undo: vi.fn(), settle: vi.fn() }, chart: { names: new Map([['300-0000', 'CUSTOMERS']]), parties: false }, hint: '', shownBy: null };
  render(
    <main style={{ overflowY: 'auto' }}>
      <DragRows drag={drag} laid={laidRows('rp', ROWS, LAYOUT, drag.chart)} open={() => true} nameAt={(depth) => depth * 10}>
        <table><tbody>{ROWS.map((r) => <tr key={r.id} data-row={r.id}><th draggable>{r.label}</th></tr>)}</tbody></table>
      </DragRows>
    </main>,
  );
};
const over = (id: string, partDown: number): string | null => {
  const at = ROWS.findIndex((r) => r.id === id) * HIGH - scrolled;
  const e = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: at + partDown * HIGH });
  Object.defineProperty(e, 'dataTransfer', { value: carried });
  const taken = !fireEvent(nameOf(id), e);
  const m = mark();
  expect(taken).toBe(m !== null);
  return m && `${m.dataset.mark} ${m.style.top}`;
};

beforeEach(() => {
  scrolled = 0;
  move.mockClear();
  const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function boxOf(this: HTMLElement) {
    const at = ROWS.findIndex((r) => r.id === this.closest<HTMLElement>('tr')?.dataset.row);
    return at < 0 ? new DOMRect(0, 0, 900, ROWS.length * HIGH) : new DOMRect(0, at * HIGH - scrolled, 900, HIGH);
  });
  return () => box.mockRestore();
});

describe('an account printed as several rows', () => {
  test('whichever of them the mouse is over, the mark is above the first or below the last, and there it goes', async () => {
    draw();
    lift('last');
    expect(over('card', 0.1)).toBe('above 80px');
    expect(over('card', 0.9)).toBe('above 80px');
    expect(over('cash', 0.4)).toBe('above 80px');
    expect(over('online', 0.1)).toBeNull();
    fireEvent.dragEnd(nameOf('last'));
    lift('other');
    expect(over('cash', 0.6)).toBe('below 200px');
    expect(over('online', 0.1)).toBe('below 200px');
    await drop('online', 0.1);
    expect(move).toHaveBeenCalledTimes(1);
    expect(move.mock.calls[0]![1]).toBe('other');
    expect(shapeOf(withMove(LAYOUT, move.mock.calls[0]![0] as Parameters<typeof withMove>[1])!, 'accounts')).toEqual([{ in: ['300-0000', '590-0000', '591-0000'] }]);
  });

  test('held by any of them, all of them are held, under the account’s own name', async () => {
    draw();
    lift('cash');
    expect(ROWS.filter((r) => document.querySelector<HTMLElement>(`tr[data-row="${r.id}"]`)!.dataset.held === '').map((r) => r.id)).toEqual(['card', 'cash', 'online']);
    expect(over('other', 0.2)).toBe('above 40px');
    await drop('other', 0.2);
    expect(move.mock.calls[0]![1]).toBe('CUSTOMERS');
    expect(document.querySelectorAll('[data-held]')).toHaveLength(0);
  });

  test('near the foot the page goes on first: the mark is at the row where that then is, and there the held one goes', async () => {
    draw();
    Object.defineProperties(screen.getByRole('main'), {
      scrollHeight: { value: 900 }, clientHeight: { value: ROWS.length * HIGH }, scrollTop: { get: () => scrolled, set: (to: number) => { scrolled = to; } },
    });
    lift('other');
    expect(over('last', 0.3)).toBe('below 222px');
    await drop('last', 0.3);
    expect(shapeOf(withMove(LAYOUT, move.mock.calls[0]![0] as Parameters<typeof withMove>[1])!, 'accounts')).toEqual([{ in: ['300-0000', '591-0000', '590-0000'] }]);
  });

  test('no mark where the edge it would be at is out of sight: the row would land where nobody sees', () => {
    draw();
    scrolled = 100;
    lift('last');
    expect(over('cash', 0.3)).toBeNull();
    scrolled = 0;
    expect(over('cash', 0.3)).toBe('above 80px');
  });
});
