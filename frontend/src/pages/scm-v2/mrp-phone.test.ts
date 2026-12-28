import { describe, expect, test } from 'vitest';
import type { MrpLine } from '../../vendor/scm/lib/mrp-queries';
import type { ModelGroup } from './mrp-model-pipeline';
import { mrpCardDates, mrpCardState } from './mrp-phone';

const line = (over: Partial<MrpLine>): MrpLine => ({
  soItemId: 'i', soDocNo: 'SO-1', debtorName: null, customerState: null, soDate: null,
  deliveryDate: '2027-01-11', processingDate: null, orderByDate: null, qty: 1,
  source: 'stock', poNumber: null, poEta: null, shortageQty: 0, poSupplierId: null, poSupplierName: null,
  ...over,
});
const group = (lines: MrpLine[], shortage = 0): ModelGroup => ({
  groupKey: 'g', warehouseId: null, warehouseCode: null, warehouseName: null, itemCode: 'X', description: null,
  category: null, qtyNeeded: 0, stock: 0, poOutstanding: 0, shortage,
  variants: [{ lines } as ModelGroup['variants'][number]],
});

describe('mrpCardState', () => {
  test('short comes before anything else that is covered', () => {
    expect(mrpCardState(group([line({ source: 'po', poEta: '2027-01-01' })], 3), null))
      .toEqual({ text: 'Short 3', tone: 'short' });
  });
  test('a suggested move is said instead of the shortage', () => {
    expect(mrpCardState(group([], 3), 'Penang')).toEqual({ text: 'Can be moved from Penang', tone: 'move' });
  });
  test('on order after the delivery date is marked late', () => {
    expect(mrpCardState(group([line({ source: 'po', poEta: '2027-02-01' })]), null).tone).toBe('late');
    expect(mrpCardState(group([line({ source: 'po', poEta: '2027-01-05' })]), null).tone).toBe('ok');
    expect(mrpCardState(group([line({ source: 'po' })]), null).tone).toBe('late');
  });
  test('all from stock', () => {
    expect(mrpCardState(group([line({})]), null)).toEqual({ text: 'In stock', tone: 'ok' });
  });
});

describe('mrpCardDates', () => {
  test('earliest delivery, each order once, order-by only from short lines', () => {
    const d = mrpCardDates(group([
      line({ soDocNo: 'SO-2', deliveryDate: '2027-02-01', source: 'shortage', orderByDate: '2026-12-20' }),
      line({ soDocNo: 'SO-1', orderByDate: '2026-12-01' }),
      line({ soDocNo: 'SO-1', deliveryDate: null }),
    ]), '2026-12-25');
    expect(d).toEqual({ delivery: '2027-01-11', orders: ['SO-2', 'SO-1'], orderBy: '2026-12-20', orderByPast: true });
  });
});
