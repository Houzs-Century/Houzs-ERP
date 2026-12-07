import { describe, expect, it } from 'vitest';
import { batchNamesPurchaseDoc, isTransferLot, presentLotOrigin, resolveLotOrigins, type OriginConsumption, type OriginLot } from './stock-lot-origin';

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
  it('a GRN names its PO', () => {
    expect(presentLotOrigin({ type: 'GRN', no: 'HC-GRN-2610-050', via: ['HC-ST-1'] }, 'HC-PO-2610-118', grnToPo))
      .toEqual({ type: 'GRN', no: 'HC-GRN-2610-050', via: ['HC-ST-1'], poNo: 'HC-PO-2610-118' });
  });
  it('an adjustment shows the purchasing document its batch names, else stays itself', () => {
    expect(presentLotOrigin({ type: 'ADJUSTMENT', no: 'HC-SA-2612-003', via: [] }, 'HC-PO-2610-118', grnToPo))
      .toEqual({ type: 'PO', no: 'HC-PO-2610-118', via: ['HC-SA-2612-003'], poNo: null });
    expect(presentLotOrigin({ type: 'ADJUSTMENT', no: 'HC-SA-2612-003', via: [] }, 'HC-PCR-2611-003', grnToPo).type).toBe('PC_RECEIVE');
    expect(presentLotOrigin({ type: 'ADJUSTMENT', no: 'HC-SA-2612-003', via: [] }, 'HC-SA-2612-003', grnToPo))
      .toEqual({ type: 'ADJUSTMENT', no: 'HC-SA-2612-003', via: [], poNo: null });
    expect(presentLotOrigin({ type: 'STOCK_TAKE', no: 'HC-STK-1', via: [] }, 'HC-PO-1', grnToPo).no).toBe('HC-STK-1');
  });
});
