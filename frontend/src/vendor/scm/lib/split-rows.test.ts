import { describe, expect, it } from 'vitest';
import { isTargetRow, isUndatedBalance, rowPartOf, rowRefOf, soRowTarget, sumPerOrder } from '../../../../../shared/src/lib/fleet-day/row-target';
import { docsOnTwoDates, doIdsOfRows } from '../components/SendDeliveryMessageModal';
import { rowIdOf, selectedBillTotals, soDocNosFromSelection, tickedTargets } from '../components/DeliveryPlanningBoard';
import { mergeRowsIntoBoard } from './board-row-refresh';
import { planBulkMessageStatus } from './bulk-message-status';
import { crewRowRef } from './crew-history-queries';
import type { PlanningOrder, PlanningResponse } from './delivery-planning-queries';

const row = (over: Partial<PlanningOrder>): PlanningOrder => ({
  row_type: 'so', so_doc_no: 'SO-1', local_total_sen: 100_00, balance_sen: 0, balance_sen_live: 40_00, delivery_state: 'PENDING_SCHEDULE',
  amended_delivery_date: '2026-12-24', customer_delivery_date: '2026-12-10', delivery_orders: [], ...over,
} as unknown as PlanningOrder);
const first = row({ split_part: 'do', row_key: 'SO-1', row_do_id: 'a' });
const second = row({ split_part: 'do', row_key: 'SO-1#b', row_do_id: 'b', amended_delivery_date: '2026-12-28' });
const balance = row({ split_part: 'balance', row_key: 'SO-1#BALANCE', row_do_id: null, amended_delivery_date: '2026-12-28' });
const plain = row({ so_doc_no: 'SO-2' });
const all = [first, second, balance, plain];
const ticked = (...rows: PlanningOrder[]) => new Set(rows.map(rowIdOf));

describe('an order on several rows', () => {
  it('ticks each row on its own, and names its order once', () => {
    expect(new Set(all.map(rowIdOf)).size).toBe(4);
    expect(soDocNosFromSelection(ticked(...all))).toEqual(['SO-1', 'SO-2']);
  });
  it('saves a row on its own delivery order, Balance on the order alone, a plain row on the order', () => {
    expect(all.map(soRowTarget)).toEqual([
      { type: 'do', id: 'a' }, { type: 'do', id: 'b' }, { type: 'so', id: 'SO-1', balanceOnly: true }, { type: 'so', id: 'SO-2' },
    ]);
    expect(tickedTargets(all, ticked(second), 'SO-1', () => true)).toEqual([{ type: 'do', id: 'b' }]);
    expect(tickedTargets(all, ticked(plain), 'SO-2', () => true)).toEqual([{ type: 'so', id: 'SO-2' }]);
    expect(all.filter((o) => isTargetRow(o, { type: 'do', id: 'b' })).map(rowRefOf)).toEqual(['SO-1#b']);
    expect(all.filter((o) => isTargetRow(o, soRowTarget(balance))).map(rowRefOf)).toEqual(['SO-1#BALANCE']);
    expect(all.filter((o) => isTargetRow(o, { type: 'so', id: 'SO-1' }))).toHaveLength(3);
    expect(all.map(rowPartOf)).toEqual(['a', 'b', 'BALANCE', null]);
  });
  it('counts the bill and the balance owed once', () => {
    expect(sumPerOrder(all)).toBe(200_00);
    expect(selectedBillTotals(all, ticked(...all))).toEqual(selectedBillTotals([first, plain], ticked(first, plain)));
  });
  it('asks the crew history of its own delivery order', () => {
    expect(crewRowRef(second)).toEqual({ type: 'so', id: 'SO-1', doId: 'b' });
    expect(crewRowRef(plain)).toEqual({ type: 'so', id: 'SO-2' });
  });
  it('a message quotes one date: two dates of one order are held back', () => {
    expect(docsOnTwoDates([first, second])).toEqual(new Set(['SO-1']));
    expect(docsOnTwoDates([second, balance]).size).toBe(0);
    expect(doIdsOfRows(all)).toEqual(['a', 'b']);
  });
  it('a Balance with no date yet is told to nobody, and does not hold its delivery order back', () => {
    const undated = row({ split_part: 'balance', row_key: 'SO-1#BALANCE', row_do_id: null, amended_delivery_date: null, customer_delivery_date: null, effective_delivery_date: null });
    expect([first, balance, undated].map(isUndatedBalance)).toEqual([false, false, true]);
    expect(docsOnTwoDates([first, undated]).size).toBe(0);
    expect(planBulkMessageStatus([undated], 'Confirmed')).toMatchObject({ targets: [], undatedBalance: 1 });
  });
  it('writes the message status of an order once', () => {
    expect(planBulkMessageStatus([first, second], 'Confirmed').targets).toHaveLength(1);
  });
  it('a refresh replaces, adds and removes its rows one by one', () => {
    const board = { orders: [first, second, plain] } as unknown as PlanningResponse;
    const moved = { ...second, amended_delivery_date: '2026-12-30' };
    const out = mergeRowsIntoBoard(board, ['delivery-planning', 'ALL', 'OPEN'], ['SO-1'], [moved, balance]);
    expect(out.orders.map((o) => [rowRefOf(o), o.amended_delivery_date])).toEqual([['SO-1#b', '2026-12-30'], ['SO-2', '2026-12-24'], ['SO-1#BALANCE', '2026-12-28']]);
  });
});
