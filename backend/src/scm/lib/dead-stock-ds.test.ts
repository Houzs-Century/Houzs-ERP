// DS numbers for dead and found stock (owner 2026-12-15): the pure rules the
// relabel transfer, the allocator and the Dead & Extra Stock page stand on.
import { describe, expect, it } from 'vitest';
import { formatDsNo, isDsBatch, matesLeftBehind, maxDsSuffix, pickRelabelSources, planDsSlots, dsNumbersPutBack, dsTagQtyFor, zeroCostBatches, isBulkDsCategory, bulkBuckets } from './dead-stock-tags';
import { dsBulkStatusOf, dsStatusOf, revaluationSen } from './dead-stock-status';
import { buildTransferPayload } from './stock-transfer-atomic';
import { labelPooledDs } from './ds-pool-label';
import { concreteDsFor, dsSetBatchOf, virtualizeDsLots, virtualizeSofaStock } from './ds-sofa-sets';
import { deadWhy, type WhyEvidence } from './dead-stock-why';
import { newSinceDay } from './dead-stock-pieces';
import { applyHandDsAllocations, batchColumnTarget, type HardBoundBatchInputs } from './hard-bound-batch-binding';

describe('DS numbers', () => {
  it('follow the company document prefix and run on from the highest used', () => {
    expect(formatDsNo('HC-DS', 1)).toBe('HC-DS001');
    expect(formatDsNo('2990-DS', 1014)).toBe('2990-DS1014');
    expect(maxDsSuffix('2990-DS', ['2990-DS009', '2990-DS014', 'HC-DS099', '2990-PO-2610-050'])).toBe(14);
    expect(isDsBatch('2990-DS014')).toBe(true);
    expect(isDsBatch('HC-PO-009024')).toBe(false);
    expect(isDsBatch(null)).toBe(false);
  });
});

describe('pickRelabelSources', () => {
  const lot = (batch_no: string | null, qty: number, received_at: string, extra: Record<string, string> = {}) => ({ batch_no, qty_remaining: qty, received_at, ...extra });

  it('takes the oldest free lot first, one entry per piece', () => {
    const r = pickRelabelSources([lot('PO-2', 1, '2026-10-02'), lot('PO-1', 2, '2026-09-01')], new Map(), 2, null);
    expect(r).toEqual({ ok: true, batches: ['PO-1', 'PO-1'] });
  });

  it('never takes a DS lot, consignment stock, or units an order is bound to', () => {
    const lots = [
      lot('HC-DS001', 1, '2026-01-01'),
      lot('HC-PCR-2610-001', 3, '2026-01-02'),
      lot('PO-9', 2, '2026-01-03', { source_doc_type: 'PC_RECEIVE' }),
      lot('PO-1', 2, '2026-01-04'),
    ];
    expect(pickRelabelSources(lots, new Map([['PO-1', 1]]), 1, null)).toEqual({ ok: true, batches: ['PO-1'] });
    expect(pickRelabelSources(lots, new Map([['PO-1', 1]]), 2, null)).toEqual({ ok: false, available: 1 });
  });

  it('takes only the batch asked for', () => {
    const lots = [lot('PO-1', 1, '2026-01-01'), lot('PO-2', 1, '2026-01-02')];
    expect(pickRelabelSources(lots, new Map(), 1, 'PO-2')).toEqual({ ok: true, batches: ['PO-2'] });
  });
});

describe('dsStatusOf', () => {
  it('reads the status from the stock', () => {
    expect(dsStatusOf({ voided: false, onHand: 1, matched: false, lastOutDocType: null }).status).toBe('FREE');
    expect(dsStatusOf({ voided: false, onHand: 1, matched: true, lastOutDocType: null }).status).toBe('MATCHED');
    expect(dsStatusOf({ voided: false, onHand: 0, matched: false, lastOutDocType: 'DO' }).status).toBe('SHIPPED');
    expect(dsStatusOf({ voided: false, onHand: 0, matched: false, lastOutDocType: 'ADJUSTMENT' }).status).toBe('VOID');
    expect(dsStatusOf({ voided: true, onHand: 1, matched: false, lastOutDocType: null }).status).toBe('VOID');
  });
});

describe('relabel transfer payload', () => {
  it('a DS line moves its exact source batch, strict, and arrives under the DS number', () => {
    const p = buildTransferPayload([
      { item_code: 'FENRIR-(Q)', product_name: null, variant_key: 'gap=10', qty: 1, batch_no: 'HC-PO-009024', strict_batch: true, relabel_batch_no: 'HC-DS001' },
      { item_code: 'CODY-(Q)', product_name: null, variant_key: '', qty: 2, batch_no: null },
    ], new Map());
    expect(p[0]).toMatchObject({ item_code: 'FENRIR-(Q)', batch_no: 'HC-PO-009024', strict_batch: true, relabel_to: 'HC-DS001' });
    expect(p[1]).not.toHaveProperty('relabel_to');
  });
});

describe('labelPooledDs (pooled order lines take DS pieces first)', () => {
  const lots = [{ dsNo: '2990-DS002', bucket: 'W::A::', qty: 1 }, { dsNo: '2990-DS001', bucket: 'W::A::', qty: 1 }];

  it('gives the lowest free DS number of the bucket, one unit per line', () => {
    const out = labelPooledDs([
      { id: 'l1', bucket: 'W::A::', curBatch: null, pooled: 1, hand: null },
      { id: 'l2', bucket: 'W::A::', curBatch: null, pooled: 1, hand: null },
      { id: 'l3', bucket: 'W::A::', curBatch: null, pooled: 1, hand: null },
    ], lots);
    expect(out.get('l1')).toBe('2990-DS001');
    expect(out.get('l2')).toBe('2990-DS002');
    expect(out.has('l3')).toBe(false);
  });

  it('keeps the DS a line already shows, clears one it lost, leaves PO batches alone', () => {
    const out = labelPooledDs([
      { id: 'a', bucket: 'W::A::', curBatch: null, pooled: 1, hand: null },
      { id: 'b', bucket: 'W::A::', curBatch: '2990-DS002', pooled: 1, hand: null },
      { id: 'c', bucket: 'W::B::', curBatch: '2990-DS009', pooled: 1, hand: null },
      { id: 'd', bucket: 'W::B::', curBatch: '2990-PO-2610-050', pooled: 1, hand: null },
    ], lots);
    expect(out.get('b')).toBe('2990-DS002');
    expect(out.get('a')).toBe('2990-DS001');
    expect(out.get('c')).toBeNull();
    expect(out.has('d')).toBe(false);
  });

  it('a piece held by hand is that line\'s', () => {
    const out = labelPooledDs([{ id: 'x', bucket: 'W::A::', curBatch: null, pooled: 0, hand: '2990-DS777' }], lots);
    expect(out.get('x')).toBe('2990-DS777');
  });
});

describe('sofa sets of DS pieces still match as one set', () => {
  const setKey = new Map<string, string | null>([['HC-DS001', 'HC-PO-1'], ['HC-DS002', 'HC-PO-1'], ['HC-DS003', null]]);

  it('pieces renumbered from one batch form one virtual batch; a hand-held piece is left out', () => {
    const lots = [
      { batchNo: 'HC-DS001', warehouseId: 'W', itemCode: 'ANNSA-1A', variantKey: 'f=1', qty: 1 },
      { batchNo: 'HC-DS002', warehouseId: 'W', itemCode: 'ANNSA-2S', variantKey: 'f=1', qty: 1 },
      { batchNo: 'HC-DS003', warehouseId: 'W', itemCode: 'ANNSA-2S', variantKey: 'f=1', qty: 1 },
      { batchNo: 'HC-PO-7', warehouseId: 'W', itemCode: 'ANNSA-2S', variantKey: 'f=1', qty: 1 },
    ];
    const v = virtualizeDsLots(lots, setKey, new Set(['HC-DS003']));
    expect(v.lots.map((l) => l.batchNo)).toEqual([dsSetBatchOf('HC-DS001', setKey), dsSetBatchOf('HC-DS001', setKey), 'HC-DS003', 'HC-PO-7']);
    const used = new Map<string, number>();
    const virtual = dsSetBatchOf('HC-DS001', setKey);
    expect(concreteDsFor(virtual, 'W', 'ANNSA-2S', 1, v.members, used, () => true)).toBe('HC-DS002');
    expect(concreteDsFor(virtual, 'W', 'ANNSA-2S', 1, v.members, used, () => true)).toBeNull();
  });

  it('the 2990 set stock map groups the same way and sorts DS first', () => {
    const stock = {
      remaining: new Map([['W|HC-DS001|A|v', 1], ['W|HC-DS002|B|v', 1], ['W|PO-1|A|v', 1]]),
      receivedAt: new Map([['PO-1', '2026-01-01'], ['HC-DS001', '2026-12-01'], ['HC-DS002', '2026-12-01']]),
      batches: new Set(['PO-1', 'HC-DS001', 'HC-DS002']),
    };
    const v = virtualizeSofaStock(stock, setKey, new Set());
    const vb = dsSetBatchOf('HC-DS001', setKey);
    expect(v.stock.remaining.get(`W|${vb}|A|v`)).toBe(1);
    expect(v.stock.remaining.get(`W|${vb}|B|v`)).toBe(1);
    expect(v.stock.receivedAt.get(vb)).toBe('');
    expect(v.stock.batches.has('HC-DS001')).toBe(false);
  });
});

describe('hand-allocated DS pieces bind like an own PO batch', () => {
  it('the piece becomes the line\'s own batch and nobody else\'s free stock', () => {
    const inputs = { lots: [], freeCap: new Map(), poBatches: new Set<string>(), ownBatchesBySoItem: new Map<string, string[]>() } as unknown as HardBoundBatchInputs;
    applyHandDsAllocations(inputs, [{ dsNo: 'HC-DS005', itemCode: 'CODY-(Q)', soItemId: 'line-1' }], new Map([['line-1', '']]));
    expect(inputs.ownBatchesBySoItem.get('line-1')).toEqual(['HC-DS005']);
    expect(inputs.poBatches.has('HC-DS005')).toBe(true);
    expect([...inputs.freeCap.values()]).toEqual([0]);
  });

  it('a line bound to its own DS piece shows the DS number', () => {
    expect(batchColumnTarget({ via: 'own', batchNo: 'HC-DS005', qtyReady: 1 }, { ownBatches: ['HC-DS005'], currentBatch: null })).toBe('HC-DS005');
  });
});

describe('deadWhy', () => {
  const base: WhyEvidence = { lacksVariant: false, sourceDocType: null, sourceDocNo: null, sourceDocId: null, transferFromDisplay: false, po: null };

  it('says Unknown when nothing proves a cause', () => {
    expect(deadWhy(base)).toEqual([{ cause: 'Unknown', docs: [] }]);
  });

  it('names the cancelled order and the PO', () => {
    const r = deadWhy({ ...base, po: { poNo: 'HC-PO-1', poId: 'p1', qty: 1, receivedQty: 1, hasSoLink: true, soLine: { docNo: 'HC-SO-9', cancelled: true, docClosed: false, sameVariant: true, qty: 1 } } });
    expect(r[0]).toEqual({ cause: 'SO cancelled', docs: [{ type: 'SO', no: 'HC-SO-9', id: null }, { type: 'PO', no: 'HC-PO-1', id: 'p1' }] });
  });

  it('reads spec change, qty cut, over-receipt and stock POs', () => {
    const so = { docNo: 'S', cancelled: false, docClosed: false, sameVariant: false, qty: 1 };
    expect(deadWhy({ ...base, po: { poNo: 'P', poId: null, qty: 1, receivedQty: 1, hasSoLink: true, soLine: so } })[0]!.cause).toBe('SO spec changed');
    expect(deadWhy({ ...base, po: { poNo: 'P', poId: null, qty: 3, receivedQty: 3, hasSoLink: true, soLine: { ...so, sameVariant: true } } })[0]!.cause).toBe('SO qty reduced');
    expect(deadWhy({ ...base, po: { poNo: 'P', poId: null, qty: 2, receivedQty: 3, hasSoLink: false, soLine: null } }).map((w) => w.cause)).toEqual(['GRN over-received', 'Stock PO with no order']);
  });

  it('reads the source document of found, returned and display stock', () => {
    expect(deadWhy({ ...base, sourceDocType: 'STOCK_TAKE', sourceDocNo: 'STK-1' })[0]!.cause).toBe('Stock take found');
    expect(deadWhy({ ...base, sourceDocType: 'ADJUSTMENT', sourceDocNo: 'SA-1' })[0]!.cause).toBe('Adjustment found');
    expect(deadWhy({ ...base, sourceDocType: 'DR', sourceDocNo: 'DR-1' })[0]!.cause).toBe('Customer return');
    expect(deadWhy({ ...base, sourceDocType: 'STOCK_TRANSFER', sourceDocNo: 'ST-1', transferFromDisplay: true })[0]!.cause).toBe('Display piece back');
    expect(deadWhy({ ...base, sourceDocType: 'STOCK_TRANSFER', sourceDocNo: 'ST-1' })[0]!.cause).toBe('Unknown');
    expect(deadWhy({ ...base, lacksVariant: true })[0]!.cause).toBe('Unknown');
  });
});

describe('AutoCount opening stock and the first-seen baseline (owner review 2026-12-16)', () => {
  const base: WhyEvidence = { lacksVariant: false, sourceDocType: 'AC_CUTOVER', sourceDocNo: null, sourceDocId: null, transferFromDisplay: false, po: null };
  it('names AutoCount opening stock instead of Unknown; a missing variant is never a reason', () => {
    expect(deadWhy(base).map((w) => w.cause)).toEqual(['Opening stock from AutoCount (before the ERP)']);
    expect(deadWhy({ ...base, lacksVariant: true }).map((w) => w.cause)).toEqual(['Opening stock from AutoCount (before the ERP)']);
  });
  it('AutoCount opening is the primary reason only when nothing else explains the piece (HC-PO-009436 9028-1NA)', () => {
    const so = { docNo: 'HC-SO-1', cancelled: true, docClosed: false, sameVariant: true, qty: 1 };
    const r = deadWhy({ ...base, po: { poNo: 'HC-PO-009436', poId: 'p', qty: 1, receivedQty: 1, hasSoLink: true, soLine: so } });
    expect(r.map((w) => w.cause)).toEqual(['SO cancelled', 'Opening stock from AutoCount (before the ERP)']);
  });
  it('orders every cause by the owner priority', () => {
    const r = deadWhy({ ...base, sourceDocType: 'STOCK_TAKE', sourceDocNo: 'STK-1', po: { poNo: 'P', poId: null, qty: 1, receivedQty: 2, hasSoLink: false, soLine: null } });
    expect(r.map((w) => w.cause)).toEqual(['GRN over-received', 'Stock take found', 'Stock PO with no order']);
  });
  it('a piece stamped on the first stamping day is never new; a later one is', () => {
    expect(newSinceDay('2026-12-15', '2026-12-15')).toBeNull();
    expect(newSinceDay('2026-12-17', '2026-12-15')).toBe('2026-12-17');
    expect(newSinceDay(null, '2026-12-15')).toBeNull();
    expect(newSinceDay('2026-12-15', null)).toBeNull();
  });
});

describe('sofa sets share one DS number (owner 2026-12-16, option A)', () => {
  it('gives the k-th unit of every line in a set group one number, singles their own', () => {
    const p = planDsSlots([{ group: 'g', key: 'a', qty: 1 }, { group: 'g', key: 'b', qty: 1 }, { group: null, key: 'c', qty: 2 }]);
    expect(p.count).toBe(3);
    expect(p.units).toEqual([[{ slot: 0, seq: 1, size: 2 }], [{ slot: 0, seq: 2, size: 2 }], [{ slot: 1, seq: 1, size: 1 }, { slot: 2, seq: 1, size: 1 }]]);
  });
  it('two sets of a two-piece group get two numbers', () => {
    const p = planDsSlots([{ group: 'g', key: 'a', qty: 2 }, { group: 'g', key: 'b', qty: 1 }]);
    expect(p.count).toBe(2);
    expect(p.units[0]).toEqual([{ slot: 0, seq: 1, size: 2 }, { slot: 1, seq: 1, size: 1 }]);
    expect(p.units[1]).toEqual([{ slot: 0, seq: 2, size: 2 }]);
  });
  it('a pile of pieces sent one line each still splits into whole sets (HC-ST-2612-007 regression)', () => {
    const lines = ['1NA', '1NA', 'L', 'L', '1A', '1A'].map((key) => ({ group: 'HC-PO-009436|9028', key, qty: 1 }));
    const p = planDsSlots(lines);
    expect(p.count).toBe(2);
    expect(p.units.map((u) => u[0])).toEqual([
      { slot: 0, seq: 1, size: 3 }, { slot: 1, seq: 1, size: 3 },
      { slot: 0, seq: 2, size: 3 }, { slot: 1, seq: 2, size: 3 },
      { slot: 0, seq: 3, size: 3 }, { slot: 1, seq: 3, size: 3 },
    ]);
  });
  it('an odd compartment left over becomes a set of its own size', () => {
    const p = planDsSlots([{ group: 'g', key: 'L', qty: 2 }, { group: 'g', key: 'CNR', qty: 1 }]);
    expect(p.count).toBe(2);
    expect(p.units[0]).toEqual([{ slot: 0, seq: 1, size: 2 }, { slot: 1, seq: 1, size: 1 }]);
  });
  it('a cancelled return-to-supplier or split puts the piece back on its DS number', () => {
    expect(dsNumbersPutBack([
      { item_code: 'CASUAL-(Q)', batch_no: 'HC-DS417', relabel_batch_no: 'HC-PO-2611-072' },
      { item_code: 'CASUAL-(Q)', batch_no: 'HC-DS417', relabel_batch_no: 'HC-PO-2611-072' },
      { item_code: 'X', batch_no: 'HC-PO-1', relabel_batch_no: 'HC-DS500' },
      { item_code: 'Y', batch_no: 'HC-DS9', relabel_batch_no: null },
    ])).toEqual([{ dsNo: 'HC-DS417', itemCode: 'CASUAL-(Q)' }]);
  });
  it('a lone DS tag carries the pieces it holds: 10 split 2 off is 8, the cancel brings it back to 10, shipped keeps the last count', () => {
    expect(dsTagQtyFor(10, 8)).toBe(8);
    expect(dsTagQtyFor(8, 10)).toBe(10);
    expect(dsTagQtyFor(8, 0)).toBe(8);
    expect(dsNumbersPutBack([{ item_code: 'P', batch_no: 'HC-DS442', relabel_batch_no: 'HC-DS443' }])).toEqual([{ dsNo: 'HC-DS442', itemCode: 'P' }]);
  });
  it('a split leaves behind only the compartments the order does not want', () => {
    expect(matesLeftBehind([{ item_code: '8069-L(RHF)' }, { item_code: '8069-CNR' }], new Set(['8069-CNR']))).toEqual([{ item_code: '8069-L(RHF)' }]);
  });
  it('a split may renumber the DS lot itself', () => {
    const lots = [{ batch_no: 'HC-DS010', qty_remaining: 1, received_at: '2026-12-01' }];
    expect(pickRelabelSources(lots, new Map(), 1, 'HC-DS010')).toEqual({ ok: false, available: 0 });
    expect(pickRelabelSources(lots, new Map(), 1, 'HC-DS010', true)).toEqual({ ok: true, batches: ['HC-DS010'] });
  });
});

describe('no DS number on a piece with no cost (owner 2026-12-16)', () => {
  it('names the picked batch whose lots carry no cost, and passes a costed one', () => {
    const lots = [
      { batch_no: null, qty_remaining: 1, received_at: null, unit_cost_sen: 0 },
      { batch_no: 'HC-PO-1', qty_remaining: 1, received_at: null, unit_cost_sen: 68000 },
      { batch_no: 'HC-PO-2', qty_remaining: 1, received_at: null, unit_cost_sen: null },
    ];
    expect(zeroCostBatches(lots, [null, 'HC-PO-1', 'HC-PO-2'])).toEqual([null, 'HC-PO-2']);
    expect(zeroCostBatches(lots, ['HC-PO-1'])).toEqual([]);
  });
});

describe('bulk DS numbers carry a qty (owner 2026-12-16, option A)', () => {
  it('per-piece categories stay per piece; everything else is bulk; unknown is per piece', () => {
    expect(isBulkDsCategory('SOFA')).toBe(false);
    expect(isBulkDsCategory('dining')).toBe(false);
    expect(isBulkDsCategory('BEDLINES')).toBe(true);
    expect(isBulkDsCategory('ACCESSORY')).toBe(true);
    expect(isBulkDsCategory(null)).toBe(false);
  });
  it('one number per source batch of a bulk line', () => {
    expect(bulkBuckets(['PO-1', 'PO-1', null, 'PO-1'])).toEqual([{ batch: 'PO-1', qty: 3 }, { batch: null, qty: 1 }]);
  });
  it('a partial allocation leaves the rest free; allocating all matches it; a release frees it again', () => {
    expect(dsBulkStatusOf({ voided: false, onHand: 475, matchedQty: 120, lastOutDocType: null })).toEqual({ status: 'PARTLY_MATCHED', freeQty: 355 });
    expect(dsBulkStatusOf({ voided: false, onHand: 475, matchedQty: 475, lastOutDocType: null })).toEqual({ status: 'MATCHED', freeQty: 0 });
    expect(dsBulkStatusOf({ voided: false, onHand: 475, matchedQty: 0, lastOutDocType: null })).toEqual({ status: 'FREE', freeQty: 475 });
    expect(dsBulkStatusOf({ voided: false, onHand: 0, matchedQty: 0, lastOutDocType: 'DO' })).toEqual({ status: 'SHIPPED', freeQty: 0 });
  });
});

describe('Edit value posts the signed value change (owner 2026-12-16)', () => {
  it('re-costing the remaining pieces gives new minus old, times what is left', () => {
    expect(revaluationSen([{ unit_cost_sen: 50000, qty_remaining: 1 }], 20000)).toBe(-30000);
    expect(revaluationSen([{ unit_cost_sen: 0, qty_remaining: 475 }], 100)).toBe(47500);
    expect(revaluationSen([{ unit_cost_sen: 300, qty_remaining: 2 }, { unit_cost_sen: 100, qty_remaining: 3 }], 200)).toBe(100);
  });
});
