import { describe, expect, it } from 'vitest';
import { adjustmentLineRef, batchNamesPurchaseDoc, isTransferLot, markAdjustmentLines, markPoBatches, matchAdjustmentLine, presentLotOrigin, resolveLotOrigins, type LotOrigin, type OriginConsumption, type OriginLot } from './stock-lot-origin';

const lot = (p: Partial<OriginLot> & Pick<OriginLot, 'id'>): OriginLot => ({
  item_code: 'BF', variant_key: 'colour=grey', batch_no: null, source_doc_type: null, source_doc_id: null, source_doc_no: null, ...p,
});
const draw = (lotId: string, transferId: string, qty: number, p: Partial<OriginConsumption> = {}): OriginConsumption => ({
  lot_id: lotId, qty_consumed: qty, source_doc_id: transferId, item_code: 'BF', variant_key: 'colour=grey', ...p,
});

describe('isTransferLot / batchNamesPurchaseDoc', () => {
  it('a PC Receive top-up written as a transfer is not a transfer lot', () => {
    expect(isTransferLot({ source_doc_type: 'STOCK_TRANSFER', source_doc_no: 'HC-ST-2612-004' })).toBe(true);
    expect(isTransferLot({ source_doc_type: 'STOCK_TRANSFER', source_doc_no: 'HC-PCR-2612-001' })).toBe(false);
    expect(isTransferLot({ source_doc_type: 'GRN', source_doc_no: 'HC-GRN-1' })).toBe(false);
  });
  it('only purchasing documents count as a batch origin', () => {
    expect(batchNamesPurchaseDoc('HC-PO-2610-118')).toBe(true);
    expect(batchNamesPurchaseDoc('HC-PCO-2611-002')).toBe(true);
    expect(batchNamesPurchaseDoc('HC-PCR-2611-003')).toBe(true);
    expect(batchNamesPurchaseDoc('HC-GRN-2611-010')).toBe(true);
    expect(batchNamesPurchaseDoc('HC-SA-2612-003')).toBe(false);
    expect(batchNamesPurchaseDoc('HC-STK-2612-001')).toBe(false);
    expect(batchNamesPurchaseDoc(null)).toBe(false);
  });
});

describe('resolveLotOrigins', () => {
  const grn = lot({ id: 'g', batch_no: 'HC-PO-2610-118', source_doc_type: 'GRN', source_doc_no: 'HC-GRN-2610-050' });
  const st1 = lot({ id: 't1', batch_no: 'HC-PO-2610-118', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'ST1', source_doc_no: 'HC-ST-2611-001' });
  const st2 = lot({ id: 't2', batch_no: 'HC-PO-2610-118', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'ST2', source_doc_no: 'HC-ST-2612-004' });
  const byId = new Map([grn, st1, st2].map((l) => [l.id, l]));

  it('a transferred lot reads as the GRN it first came in on, transfers listed oldest first', () => {
    const cons = new Map([['ST1', [draw('g', 'ST1', 2)]], ['ST2', [draw('t1', 'ST2', 2)]]]);
    const out = resolveLotOrigins([st2, grn], cons, byId);
    expect(out.get('t2')).toEqual({ docType: 'GRN', docNo: 'HC-GRN-2610-050', batchNo: 'HC-PO-2610-118', via: ['HC-ST-2611-001', 'HC-ST-2612-004'] });
    expect(out.get('g')).toEqual({ docType: 'GRN', docNo: 'HC-GRN-2610-050', batchNo: 'HC-PO-2610-118', via: [] });
  });

  it('never guesses: an unknown source lot, another batch or another variant leaves the transfer as the answer', () => {
    const self = { docType: 'STOCK_TRANSFER', docNo: 'HC-ST-2612-004', batchNo: 'HC-PO-2610-118', via: [] };
    expect(resolveLotOrigins([st2], new Map(), byId).get('t2')).toEqual(self);
    expect(resolveLotOrigins([st2], new Map([['ST2', [draw('missing', 'ST2', 2)]]]), byId).get('t2')).toEqual(self);
    const otherBatch = lot({ id: 'o', batch_no: 'HC-PO-9', source_doc_type: 'GRN', source_doc_no: 'HC-GRN-9' });
    expect(resolveLotOrigins([st2], new Map([['ST2', [draw('o', 'ST2', 2)]]]), new Map([...byId, ['o', otherBatch]])).get('t2')).toEqual(self);
    expect(resolveLotOrigins([st2], new Map([['ST2', [draw('g', 'ST2', 2, { variant_key: 'colour=red' })]]]), byId).get('t2')).toEqual(self);
  });

  it('takes the largest draw when one transfer drew several lots of the batch', () => {
    const sa = lot({ id: 's', batch_no: 'HC-PO-2610-118', source_doc_type: 'ADJUSTMENT', source_doc_no: 'HC-SA-2611-001' });
    const out = resolveLotOrigins([st2], new Map([['ST2', [draw('g', 'ST2', 1), draw('s', 'ST2', 3)]]]), new Map([...byId, ['s', sa]]));
    expect(out.get('t2')?.docNo).toBe('HC-SA-2611-001');
  });

  it('stops on a cycle', () => {
    const cons = new Map([['ST1', [draw('t2', 'ST1', 1)]], ['ST2', [draw('t1', 'ST2', 1)]]]);
    expect(resolveLotOrigins([st2], cons, byId).get('t2')?.docType).toBe('STOCK_TRANSFER');
  });
});

describe('presentLotOrigin', () => {
  const grnToPo = new Map([['HC-GRN-2610-050', 'HC-PO-2610-118']]);
  const sa = { type: 'ADJUSTMENT', no: 'HC-SA-2612-003', via: [] as string[] };
  it('a GRN names its PO', () => {
    expect(presentLotOrigin({ type: 'GRN', no: 'HC-GRN-2610-050', via: ['HC-ST-1'] }, 'HC-PO-2610-118', grnToPo))
      .toEqual({ type: 'GRN', no: 'HC-GRN-2610-050', via: ['HC-ST-1'], poNo: 'HC-PO-2610-118', label: null });
  });
  it('an adjustment whose batch is a PO of its company shows that PO', () => {
    expect(presentLotOrigin({ ...sa, batchIsPo: true }, 'HC-PO-2610-118', grnToPo))
      .toEqual({ type: 'PO', no: 'HC-PO-2610-118', via: ['HC-SA-2612-003'], poNo: null, label: null });
    expect(presentLotOrigin(sa, 'HC-PCR-2611-003', grnToPo).type).toBe('PC_RECEIVE');
    expect(presentLotOrigin(sa, 'HC-GRN-2610-050', grnToPo)).toMatchObject({ type: 'GRN', poNo: 'HC-PO-2610-118' });
  });
  it('any other typed batch is a label next to the adjustment', () => {
    expect(presentLotOrigin(sa, 'PO-SAD-001', grnToPo))
      .toEqual({ type: 'ADJUSTMENT', no: 'HC-SA-2612-003', via: [], poNo: null, label: 'PO-SAD-001 · Stock Adjustment HC-SA-2612-003' });
    expect(presentLotOrigin(sa, 'HC-PO-2699-999', grnToPo).label).toBe('HC-PO-2699-999 · Stock Adjustment HC-SA-2612-003');
    expect(presentLotOrigin({ ...sa, via: ['HC-ST-9'] }, 'LOT 4', grnToPo)).toMatchObject({ via: ['HC-ST-9'], label: 'LOT 4 · Stock Adjustment HC-SA-2612-003' });
  });
  it('an adjustment with no typed batch, or another source, stays itself', () => {
    expect(presentLotOrigin(sa, 'HC-SA-2612-003', grnToPo))
      .toEqual({ type: 'ADJUSTMENT', no: 'HC-SA-2612-003', via: [], poNo: null, label: null });
    expect(presentLotOrigin(sa, null, grnToPo).label).toBeNull();
    expect(presentLotOrigin({ type: 'STOCK_TAKE', no: 'HC-STK-1', via: [] }, 'HC-PO-1', grnToPo).no).toBe('HC-STK-1');
  });
});

describe('markPoBatches', () => {
  it('marks only a typed adjustment batch that is a known PO', () => {
    const o = new Map<string, LotOrigin>([
      ['a', { docType: 'ADJUSTMENT', docNo: 'HC-SA-1', batchNo: 'HC-PO-2610-118', via: [] }],
      ['b', { docType: 'ADJUSTMENT', docNo: 'HC-SA-1', batchNo: 'PO-SAD-001', via: [] }],
      ['c', { docType: 'GRN', docNo: 'HC-GRN-1', batchNo: 'HC-PO-2610-118', via: [] }],
    ]);
    const out = markPoBatches(o, new Set(['HC-PO-2610-118']));
    expect([out.get('a')?.batchIsPo, out.get('b')?.batchIsPo, out.get('c')?.batchIsPo]).toEqual([true, undefined, undefined]);
  });
});

describe('stock adjustment line ref', () => {
  const lines = [
    { adjustment_no: 'HC-SA-2612-269', line_no: 1, item_code: 'BF-1', variant_key: 'size=6FT', batch_no: 'HC-SA-2612-269', qty: 1 },
    { adjustment_no: 'HC-SA-2612-269', line_no: 2, item_code: 'BF-1', variant_key: 'size=5FT', batch_no: 'HC-SA-2612-269', qty: 2 },
    { adjustment_no: 'HC-SA-2612-269', line_no: 3, item_code: 'BF-1', variant_key: 'size=6FT', batch_no: 'PO-SAD-001', qty: 1 },
    { adjustment_no: 'HC-SA-2612-269', line_no: 4, item_code: 'CH-9', variant_key: '', batch_no: null, qty: -1 },
  ];
  it('pads the line number to three digits', () => {
    expect(adjustmentLineRef('HC-SA-2612-269', 7)).toBe('HC-SA-2612-269-007');
  });
  it('matches item, variant and batch; never a decrease line', () => {
    expect(matchAdjustmentLine(lines, { item_code: 'BF-1', variant_key: 'size=5FT', batch_no: 'HC-SA-2612-269' })?.line_no).toBe(2);
    expect(matchAdjustmentLine(lines, { item_code: 'BF-1', variant_key: 'size=6FT', batch_no: 'PO-SAD-001' })?.line_no).toBe(3);
    expect(matchAdjustmentLine(lines, { item_code: 'BF-1', variant_key: 'size=7FT', batch_no: 'HC-SA-2612-269' })?.line_no).toBe(1);
    expect(matchAdjustmentLine(lines, { item_code: 'CH-9', variant_key: '', batch_no: null })).toBeNull();
  });
  it('a line saved with no batch matches a lot stamped with the adjustment number', () => {
    const blank = [
      { adjustment_no: 'HC-SA-2612-269', line_no: 1, item_code: 'JAGER-(K)', variant_key: '', batch_no: null, qty: -1 },
      { adjustment_no: 'HC-SA-2612-269', line_no: 2, item_code: 'JAGER-(K)', variant_key: 'a', batch_no: null, qty: 1 },
      { adjustment_no: 'HC-SA-2612-269', line_no: 3, item_code: 'JAGER-(K)', variant_key: 'b', batch_no: null, qty: 1 },
    ];
    expect(matchAdjustmentLine(blank, { item_code: 'JAGER-(K)', variant_key: 'b', batch_no: 'HC-SA-2612-269' })?.line_no).toBe(3);
    expect(matchAdjustmentLine(blank, { item_code: 'JAGER-(K)', variant_key: 'a', batch_no: null })?.line_no).toBe(2);
  });
  it('stamps the ref on adjustment origins only', () => {
    const o = new Map<string, LotOrigin>([
      ['a', { docType: 'ADJUSTMENT', docNo: 'HC-SA-2612-269', batchNo: 'HC-SA-2612-269', via: ['HC-ST-1'] }],
      ['b', { docType: 'GRN', docNo: 'HC-GRN-1', batchNo: 'HC-PO-1', via: [] }],
    ]);
    const out = markAdjustmentLines(o, [{ id: 'a', item_code: 'BF-1', variant_key: 'size=5FT' }, { id: 'b', item_code: 'BF-1', variant_key: 'size=5FT' }],
      new Map([['HC-SA-2612-269', lines]]));
    expect(out.get('a')?.docLineRef).toBe('HC-SA-2612-269-002');
    expect(out.get('b')?.docLineRef).toBeUndefined();
  });
  it('a lot list prints the line ref in place of the adjustment number', () => {
    const sa = { type: 'ADJUSTMENT', no: 'HC-SA-2612-269', via: [] as string[], docLineRef: 'HC-SA-2612-269-003' };
    expect(presentLotOrigin(sa, 'HC-SA-2612-269', new Map()).no).toBe('HC-SA-2612-269-003');
    expect(presentLotOrigin(sa, 'PO-SAD-001', new Map()).label).toBe('PO-SAD-001 · Stock Adjustment HC-SA-2612-269-003');
    expect(presentLotOrigin({ ...sa, batchIsPo: true }, 'HC-PO-2610-118', new Map()).via).toEqual(['HC-SA-2612-269-003']);
  });
});
