import { describe, expect, it } from 'vitest';
import { heldForByBatch, racksOfLot, stockLabel, stockRowsOf, type TransferRacks } from './mrp-transfer-stock';
import type { PlannerLot, SkuShortage } from './mrp-transfer-plan';
import type { MrpResult } from '../routes/mrp';
import type { TransferWarehouse } from './mrp-transfer-load';
import { suggestionsResponse } from '../routes/mrp-transfers';

const lot = (p: Partial<PlannerLot> & Pick<PlannerLot, 'lotId' | 'warehouseId'>): PlannerLot => ({
  kind: 'warehouse', itemCode: 'BF', variantKey: 'colour=grey', batchNo: null, sourceDocType: null, sourceDocNo: null,
  onHand: 0, neededThere: 0, free: 0, deadFree: 0, bufferFree: 0, receivedAt: '2026-01-01', ...p,
});

describe('stockLabel: which stock a lot is', () => {
  it('names the PO, or the no-PO document that brought the stock in', () => {
    expect(stockLabel({ batchNo: 'HC-PO-2611-004', sourceDocType: 'GRN', sourceDocNo: 'HC-GRN-1' })).toBe('HC-PO-2611-004');
    expect(stockLabel({ batchNo: 'HC-SA-2612-003', sourceDocType: 'ADJUSTMENT', sourceDocNo: 'HC-SA-2612-003' })).toBe('No PO (stock adjustment HC-SA-2612-003)');
    expect(stockLabel({ batchNo: 'HC-STK-2612-001', sourceDocType: 'STOCK_TAKE', sourceDocNo: null })).toBe('No PO (stock take HC-STK-2612-001)');
    expect(stockLabel({ batchNo: null, sourceDocType: 'AC_CUTOVER', sourceDocNo: 'X' })).toBe('No PO (AutoCount opening)');
    expect(stockLabel({ batchNo: null, sourceDocType: 'ADJUSTMENT', sourceDocNo: 'HC-SA-2511-009' })).toBe('No PO (stock adjustment HC-SA-2511-009)');
    expect(stockLabel({ batchNo: null, sourceDocType: null, sourceDocNo: null })).toBe('No PO (unknown source)');
  });

  it('a transferred lot is named by the document it first came in on', () => {
    expect(stockLabel({ batchNo: null, sourceDocType: 'STOCK_TRANSFER', sourceDocNo: 'HC-ST-2612-004',
      origin: { docType: 'ADJUSTMENT', docNo: 'HC-SA-2611-001', batchNo: null, via: ['HC-ST-2612-004'] } })).toBe('No PO (stock adjustment HC-SA-2611-001)');
    expect(stockLabel({ batchNo: 'HC-PO-2610-118', sourceDocType: 'STOCK_TRANSFER', sourceDocNo: 'HC-ST-2612-004',
      origin: { docType: 'GRN', docNo: 'HC-GRN-1', batchNo: 'HC-PO-2610-118', via: ['HC-ST-2612-004'] } })).toBe('HC-PO-2610-118');
  });

  it('a stock adjustment batch reads as its PO when it is one, else as a label with the adjustment', () => {
    const sa = { sourceDocType: 'ADJUSTMENT', sourceDocNo: 'HC-SA-2612-269' };
    expect(stockLabel({ ...sa, batchNo: 'PO-SAD-001', origin: { docType: 'ADJUSTMENT', docNo: 'HC-SA-2612-269', batchNo: 'PO-SAD-001', via: [] } }))
      .toBe('PO-SAD-001 · Stock Adjustment HC-SA-2612-269');
    expect(stockLabel({ ...sa, batchNo: 'HC-PO-2610-118', origin: { docType: 'ADJUSTMENT', docNo: 'HC-SA-2612-269', batchNo: 'HC-PO-2610-118', via: [], batchIsPo: true } }))
      .toBe('HC-PO-2610-118');
    expect(stockLabel({ ...sa, batchNo: 'HC-PO-2699-999' })).toBe('HC-PO-2699-999 · Stock Adjustment HC-SA-2612-269');
    expect(stockLabel({ ...sa, batchNo: 'HC-PCR-2611-003' })).toBe('HC-PCR-2611-003');
    expect(stockLabel({ ...sa, batchNo: 'PO-SAD-001', origin: { docType: 'ADJUSTMENT', docNo: 'HC-SA-2612-269', batchNo: 'PO-SAD-001', via: [], docLineRef: 'HC-SA-2612-269-002' } }))
      .toBe('PO-SAD-001 · Stock Adjustment HC-SA-2612-269-002');
    expect(stockLabel({ ...sa, batchNo: 'HC-SA-2612-269', origin: { docType: 'ADJUSTMENT', docNo: 'HC-SA-2612-269', batchNo: 'HC-SA-2612-269', via: [], docLineRef: 'HC-SA-2612-269-001' } }))
      .toBe('No PO (stock adjustment HC-SA-2612-269-001)');
    expect(stockLabel({ batchNo: 'LOT 4', sourceDocType: 'STOCK_TRANSFER', sourceDocNo: 'HC-ST-1',
      origin: { docType: 'ADJUSTMENT', docNo: 'HC-SA-2612-269', batchNo: 'LOT 4', via: ['HC-ST-1'] } })).toBe('LOT 4 · Stock Adjustment HC-SA-2612-269');
  });
});

const racks: TransferRacks = {
  byPo: new Map([['KL::BF::HC-PO-1', ['A-03']]]),
  holding: new Map([['KL::BF', [{ id: 'h1', rack: 'B-07', variantKey: 'colour=grey', byDocument: true, placedOn: '2026-01-01' }]]]),
};

describe('racksOfLot', () => {
  it('takes the racks the PO was received onto, else one suggested rack', () => {
    expect(racksOfLot(racks, lot({ lotId: 'a', warehouseId: 'KL', batchNo: 'HC-PO-1' }))).toEqual({ racks: ['A-03'], guess: false });
    expect(racksOfLot(racks, lot({ lotId: 'b', warehouseId: 'KL', batchNo: 'HC-SA-2612-003' }))).toEqual({ racks: ['B-07'], guess: true });
    expect(racksOfLot(null, lot({ lotId: 'c', warehouseId: 'KL', batchNo: 'HC-PO-1' }))).toEqual({ racks: [], guess: false });
  });
});

describe('heldForByBatch + stockRowsOf', () => {
  const mrp = {
    skus: [{ warehouseId: 'KL', itemCode: 'BF', variantKey: 'colour=grey', lines: [{ soItemId: 'k1', soDocNo: 'HC-SO-KL' }] }],
    sofaSets: [],
    stockBinds: [{ soItemId: 'k1', batchNo: 'HC-PO-1', qtyReady: 1 }],
  } as unknown as MrpResult;

  it('groups units per (PO, rack) and names the order a bound batch is held for', () => {
    const held = heldForByBatch(mrp);
    expect(held.get('KL|BF|colour=grey#HC-PO-1')).toEqual(['HC-SO-KL']);
    const rows = stockRowsOf([
      lot({ lotId: 'a', warehouseId: 'KL', batchNo: 'HC-PO-1', onHand: 1, neededThere: 1 }),
      lot({ lotId: 'b', warehouseId: 'KL', batchNo: 'HC-SA-2612-003', onHand: 2, free: 2 }),
      lot({ lotId: 'c', warehouseId: 'KL', batchNo: 'HC-SA-2612-003', onHand: 1, free: 1 }),
    ], racks, held, (l) => l.free);
    expect(rows).toEqual([
      expect.objectContaining({ label: 'No PO (stock adjustment HC-SA-2612-003)', poNumber: null, racks: ['B-07'], rackGuess: true, onHand: 3, free: 3, heldFor: [] }),
      expect.objectContaining({ label: 'HC-PO-1', poNumber: 'HC-PO-1', racks: ['A-03'], rackGuess: false, onHand: 1, free: 0, heldFor: ['HC-SO-KL'] }),
    ]);
  });

  it('lists the transfers a row came through', () => {
    const rows = stockRowsOf([
      lot({ lotId: 'a', warehouseId: 'KL', batchNo: 'HC-PO-1', onHand: 1, origin: { docType: 'GRN', docNo: 'G', batchNo: 'HC-PO-1', via: ['HC-ST-2'] } }),
      lot({ lotId: 'b', warehouseId: 'KL', batchNo: 'HC-PO-1', onHand: 1, origin: { docType: 'GRN', docNo: 'G', batchNo: 'HC-PO-1', via: ['HC-ST-1'] } }),
    ], racks, new Map(), (l) => l.free);
    expect(rows).toEqual([expect.objectContaining({ label: 'HC-PO-1', onHand: 2, via: ['HC-ST-1', 'HC-ST-2'] })]);
  });
});

describe('suggestionsResponse: each source says which stock it holds', () => {
  const wh = (id: string): [string, TransferWarehouse] => [id, { id, code: id, name: `${id} name`, type: 'warehouse', kind: 'warehouse' }];
  const row: SkuShortage = {
    id: 'sku|PG|BF|colour=grey', warehouseId: 'PG', itemCode: 'BF', variantKey: 'colour=grey', hardBound: true,
    lines: [{ soItemId: 'p1', soDocNo: 'HC-SO-PG', deliveryDate: '2027-01-31', shortageQty: 1 }],
  };
  it('lists stock rows only where something is free, and the held-for orders everywhere', () => {
    const res = suggestionsResponse({
      mrp: {
        skus: [{ warehouseId: 'KL', itemCode: 'BF', variantKey: 'colour=grey', lines: [{ soItemId: 'k1', soDocNo: 'HC-SO-KL' }] }],
        sofaSets: [],
        stockBinds: [{ soItemId: 'k1', batchNo: 'HC-PO-1', qtyReady: 1 }],
      } as unknown as MrpResult,
      warehouses: new Map([wh('KL'), wh('SRW'), wh('PG')]),
      skuShortages: [row],
      sofaSets: [],
      rowInfo: new Map(),
      lots: [
        lot({ lotId: 'k', warehouseId: 'KL', batchNo: 'HC-PO-1', onHand: 1, neededThere: 1, free: 0 }),
        lot({ lotId: 's', warehouseId: 'SRW', batchNo: 'HC-PO-1', onHand: 2, free: 2, sourceDocType: 'STOCK_TRANSFER' }),
      ],
    }, racks);
    const byWh = new Map(res.skus[0]!.sources.map((s) => [s.warehouseId, s]));
    expect(byWh.get('KL')).toMatchObject({ free: 0, heldFor: ['HC-SO-KL'], stock: [] });
    expect(byWh.get('SRW')).toMatchObject({ free: 2, suggestedQty: 1, heldFor: [] });
    expect(byWh.get('SRW')!.stock).toEqual([expect.objectContaining({ label: 'HC-PO-1', onHand: 2, free: 2, racks: [], heldFor: [] })]);
  });
});
