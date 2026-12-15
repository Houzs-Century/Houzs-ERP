import { describe, expect, it } from 'vitest';
import { planPcReceiveRelocation, requestedWarehouseId, type PcReceiveStockMove } from './pc-receive-relocate';

const mv = (over: Partial<PcReceiveStockMove>): PcReceiveStockMove => ({
  id: 'm1', movement_type: 'IN', warehouse_id: 'wh-a', item_code: 'SOFA-A', variant_key: '', batch_no: 'PCO-2610-004',
  qty: 2, created_at: '2026-11-10T08:00:00Z', reverses_movement_id: null, unit_cost_sen: 122400, product_name: 'Sofa A', ...over,
});
const args = { receiveId: 'rcv-1', receiveNo: 'PCR-2611-001', newWarehouseId: 'wh-b', performedBy: 'u1' };
const shape = (rows: ReturnType<typeof planPcReceiveRelocation>) =>
  rows.map((r) => [r.movement_type, r.warehouse_id, r.item_code, r.qty, r.unit_cost_sen ?? null, r.reverses_movement_id ?? null]);

describe('planPcReceiveRelocation', () => {
  it('takes each line out of the old warehouse naming its own IN, and into the new one at that cost and batch', () => {
    const rows = planPcReceiveRelocation([mv({}), mv({ id: 'm2', item_code: 'SOFA-B', qty: 1, unit_cost_sen: 94500 })], args);
    expect(shape(rows)).toEqual([
      ['OUT', 'wh-a', 'SOFA-A', 2, null, 'm1'],
      ['IN', 'wh-b', 'SOFA-A', 2, 122400, null],
      ['OUT', 'wh-a', 'SOFA-B', 1, null, 'm2'],
      ['IN', 'wh-b', 'SOFA-B', 1, 94500, null],
    ]);
    expect(rows.every((r) => r.source_doc_type === 'STOCK_TRANSFER' && r.source_doc_id === 'rcv-1' && r.source_doc_no === 'PCR-2611-001' && r.batch_no === 'PCO-2610-004')).toBe(true);
  });

  it('moves only what the receive still holds after a line quantity was cut', () => {
    const rows = planPcReceiveRelocation([mv({ qty: 3 }), mv({ id: 'm2', movement_type: 'OUT', qty: 1, reverses_movement_id: 'm1', created_at: '2026-11-11T08:00:00Z' })], args);
    expect(shape(rows)).toEqual([['OUT', 'wh-a', 'SOFA-A', 2, null, 'm1'], ['IN', 'wh-b', 'SOFA-A', 2, 122400, null]]);
  });

  it('a second move starts from where the first one left the stock', () => {
    const moved = [
      mv({}),
      mv({ id: 'm2', movement_type: 'OUT', reverses_movement_id: 'm1', created_at: '2026-11-12T08:00:00Z' }),
      mv({ id: 'm3', warehouse_id: 'wh-b', created_at: '2026-11-12T08:00:00Z' }),
    ];
    expect(shape(planPcReceiveRelocation(moved, { ...args, newWarehouseId: 'wh-c' }))).toEqual([
      ['OUT', 'wh-b', 'SOFA-A', 2, null, 'm3'],
      ['IN', 'wh-c', 'SOFA-A', 2, 122400, null],
    ]);
    expect(planPcReceiveRelocation(moved, args)).toEqual([]);
  });

  it('writes nothing for a receive with no stock', () => {
    expect(planPcReceiveRelocation([], args)).toEqual([]);
  });
});

describe('requestedWarehouseId', () => {
  it('tells a field that was not sent from one that was cleared', () => {
    expect(requestedWarehouseId(undefined)).toBeUndefined();
    expect(requestedWarehouseId('')).toBeNull();
    expect(requestedWarehouseId(null)).toBeNull();
    expect(requestedWarehouseId(' wh-b ')).toBe('wh-b');
  });
});
