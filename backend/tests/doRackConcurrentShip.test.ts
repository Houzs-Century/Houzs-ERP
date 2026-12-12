// Symptom: two DOs shipping the same item off the same rack at the same time left
//   the rack showing more units than are on it.
// Cause: each wrote `qty = read qty - take` matched on id only, so the second write
//   overwrote the first (lost update).
// Fix: the write only lands if the row still holds the qty that was read; a miss re-reads.
import { describe, expect, test } from 'vitest';
import { makeFakePostgrest, type Row } from './fakePostgrest';
import { stockOutDoLinesFromRacks } from '../src/scm/routes/delivery-orders-mfg';
import { syncDocRackTakeOff, RACK_REASONS } from '../src/scm/lib/doc-rack-sync';

const CO = 2;
const ITEMS = [{ id: 'l1', item_code: 'CODY-(K)', item_group: 'bedframe', qty: 2, rack_id: null, description: 'Cody' }];
const LINE_WH = new Map<string, string | null>([['l1', 'wh-1']]);

function world(): Record<string, Row[]> {
  return {
    delivery_order_items: [],
    warehouse_racks: [{ id: 'r-1', rack: 'Rack A1', warehouse_id: 'wh-1', company_id: CO, reserved: false, status: 'OCCUPIED' }],
    warehouse_rack_items: [{ id: 'p-1', rack_id: 'r-1', item_code: 'CODY-(K)', variant_key: '', qty: 5, stocked_in_date: '2026-11-01', company_id: CO }],
    warehouse_rack_movements: [],
  };
}

const onRack = (db: { tables: Record<string, Row[]> }) =>
  db.tables.warehouse_rack_items.reduce((s, r) => s + Number(r.qty), 0);

describe('two take-offs from one rack row at the same time', () => {
  test('two DOs each shipping 2 of 5 leave 1 on the rack', async () => {
    const db = makeFakePostgrest(world(), []);
    await Promise.all([
      stockOutDoLinesFromRacks(db, 'do-1', '2990-DO-2612-001', 'u-1', LINE_WH, ITEMS, CO),
      stockOutDoLinesFromRacks(db, 'do-2', '2990-DO-2612-002', 'u-1', LINE_WH, ITEMS, CO),
    ]);
    expect(onRack(db)).toBe(1);
  });

  test('two transfers out of one rack row never both claim the same units', async () => {
    const db = makeFakePostgrest(world(), []);
    const take = (docNo: string) => syncDocRackTakeOff(db, {
      companyId: CO, docNo, performedBy: 'u-1', warehouseId: 'wh-1',
      outReason: RACK_REASONS.transferOut.out, backReason: RACK_REASONS.transferOut.back,
      wanted: [{ item_code: 'CODY-(K)', variant_key: '', product_name: null, qty: 2, rack_id: 'r-1' }],
    });
    const results = await Promise.all([take('HC-ST-2612-001'), take('HC-ST-2612-002')]);
    const taken = results.filter((r) => r.error === null).reduce((s, r) => s + r.removed, 0);
    expect(onRack(db)).toBe(5 - taken);
  });
});
