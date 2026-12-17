import { describe, expect, it } from 'vitest';
import { planAssign } from './AutoAssignDsDialog';
import type { DeadPiece } from '../../../vendor/scm/lib/dead-stock-queries';

const piece = (o: Partial<DeadPiece>): DeadPiece => ({
  key: o.key ?? Math.random().toString(36), warehouseId: 'w1', warehouseCode: 'KL WAREHOUSE', itemCode: 'X', variantKey: '', productName: null,
  category: 'SOFA', batchNo: null, qty: 1, unitCostSen: 10000, receivedAt: null, idleDays: null, racks: [], consignment: false,
  acOpening: false, noVariant: false, dsFirst: true, why: [], firstSeen: null, wanted: [], ...o,
});

describe('planAssign', () => {
  it('gives one DS number to a sofa set, one per loose piece, one per bulk line', () => {
    const plan = planAssign([
      piece({ itemCode: '5119-1A(LHF)', batchNo: 'HC-PO-1' }),
      piece({ itemCode: '5119-L(RHF)', batchNo: 'HC-PO-1' }),
      piece({ itemCode: '5119-1NA', batchNo: 'HC-PO-1' }),
      piece({ itemCode: 'CODY-(Q)', category: 'BEDFRAME', qty: 3 }),
      piece({ itemCode: 'PILLOW', category: 'ACCESSORIES', qty: 475, warehouseId: 'w2', warehouseCode: 'PG WAREHOUSE' }),
    ]);
    expect(plan.sets).toBe(1);
    expect(plan.numbers).toBe(1 + 3 + 1);
    expect(plan.pcs).toBe(3 + 3 + 475);
    expect(plan.warehouses.map((w) => w.warehouseCode)).toEqual(['KL WAREHOUSE', 'PG WAREHOUSE']);
  });

  it('treats a lone compartment of a batch as a loose piece', () => {
    const plan = planAssign([piece({ itemCode: '5119-1NA', batchNo: 'HC-PO-1' })]);
    expect(plan.sets).toBe(0);
    expect(plan.numbers).toBe(1);
  });
  it('two copies of a 3-piece set on one PO are 2 DS numbers, a leftover compartment its own set', () => {
    const six = ['9028-1A(LHF)', '9028-1NA', '9028-L(RHF)'].flatMap((itemCode) => [piece({ itemCode, batchNo: 'HC-PO-009436' }), piece({ itemCode, batchNo: 'HC-PO-009436' })]);
    expect(planAssign(six)).toMatchObject({ sets: 2, numbers: 2, pcs: 6 });
    expect(planAssign([...six, piece({ itemCode: '9028-1NA', batchNo: 'HC-PO-009436' })])).toMatchObject({ sets: 3, numbers: 3, pcs: 7 });
  });
});
