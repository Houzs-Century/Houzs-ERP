import { describe, expect, test } from 'vitest';
import { bindHardBoundBatches, batchColumnTarget, heldUnits, holdsSupply, isDeadSoLine, splitHeldOpen, freeBatchKey, migratedReceiptsOf, type BindLine, type BatchLot, type MigratedReceiptRow } from './hard-bound-batch-binding';

const line = (id: string, over: Partial<BindLine> = {}): BindLine => ({
  id, docNo: `SO-${id}`, deliveryDate: '2026-12-01', itemCode: 'BF', variantKey: 'fabriccode=red', warehouseId: 'W1',
  need: 1, ownBatches: [], currentBatch: null, heldQty: 0, poQty: 0, migratedQty: 0, migratedBatch: null, ownPoOnly: false, freeNeedsDs: false, ...over,
});
const lot = (batchNo: string, qty: number, over: Partial<BatchLot> = {}): BatchLot => ({
  warehouseId: 'W1', itemCode: 'BF', variantKey: 'fabriccode=red', batchNo, qty, receivedAt: '2026-10-01', ...over,
});

const bindPo = (i: { lines: BindLine[]; lots: BatchLot[]; freeCap: Map<string, number> }) =>
  bindHardBoundBatches({ ...i, poBatches: new Set(i.lots.map((l) => l.batchNo).filter((b): b is string => !!b)) });

describe('bindHardBoundBatches', () => {
  test('a live owner of a batch is served before anyone binds its freed remainder', () => {
    const out = bindPo({
      lines: [line('owner', { deliveryDate: '2026-12-20', ownBatches: ['PO-1'] }), line('a', { deliveryDate: '2026-11-01' }), line('b', { deliveryDate: '2026-11-02' })],
      lots: [lot('PO-1', 2)],
      freeCap: new Map([[freeBatchKey('PO-1', 'BF'), 1]]),
    });
    expect(out.get('owner')).toEqual({ qtyReady: 1, batchNo: 'PO-1', via: 'own' });
    expect(out.get('a')).toEqual({ qtyReady: 1, batchNo: 'PO-1', via: 'free' });
    expect(out.get('b')?.qtyReady).toBe(0);
  });

  test('the free cap holds even when more units of the batch are on hand', () => {
    const out = bindPo({
      lines: [line('a'), line('b')],
      lots: [lot('PO-1', 5)],
      freeCap: new Map([[freeBatchKey('PO-1', 'BF'), 1]]),
    });
    expect(out.get('a')?.qtyReady).toBe(1);
    expect(out.get('b')?.qtyReady).toBe(0);
  });

  test('a line keeps the freed batch it already holds when several would do', () => {
    const out = bindPo({
      lines: [line('a', { currentBatch: 'PO-9' })],
      lots: [lot('PO-1', 1, { receivedAt: '2026-01-01' }), lot('PO-9', 1)],
      freeCap: new Map([[freeBatchKey('PO-1', 'BF'), 1], [freeBatchKey('PO-9', 'BF'), 1]]),
    });
    expect(out.get('a')?.batchNo).toBe('PO-9');
  });

  test('another warehouse does not serve the line', () => {
    const out = bindPo({
      lines: [line('a', { ownBatches: ['PO-1'] })],
      lots: [lot('PO-1', 1, { warehouseId: 'W2' })],
      freeCap: new Map(),
    });
    expect(out.get('a')?.qtyReady).toBe(0);
  });
});

/* Owner 2026-12-02: a free batch (freed, or a stock PO's) binds only on a
   NON-BLANK variant equal on both sides; docs/bugs/0572. */
describe('free batches bind only on a recorded, equal variant', () => {
  const stockCap = new Map([[freeBatchKey('PO-STK', 'BF'), 5]]);
  test('a blank line variant never binds a free batch', () => {
    const out = bindPo({ lines: [line('a', { variantKey: '' })], lots: [lot('PO-STK', 1, { variantKey: '' })], freeCap: stockCap });
    expect(out.get('a')?.qtyReady).toBe(0);
  });
  test('placeholder-only variant values count as blank', () => {
    const out = bindPo({ lines: [line('a', { variantKey: 'fabriccode=n/a' })], lots: [lot('PO-STK', 1, { variantKey: 'fabriccode=n/a' })], freeCap: stockCap });
    expect(out.get('a')?.qtyReady).toBe(0);
  });
  test('a line on its own batch takes free goods only for the remainder', () => {
    const out = bindPo({
      lines: [line('a', { need: 3, ownBatches: ['PO-OWN'] })],
      lots: [lot('PO-OWN', 1), lot('PO-STK', 5)],
      freeCap: stockCap,
    });
    expect(out.get('a')).toEqual({ qtyReady: 3, batchNo: 'PO-OWN', via: 'own' });
  });
  test('a free bind never takes the own goods of a later line', () => {
    const out = bindPo({
      lines: [line('early', { deliveryDate: '2026-11-01' }), line('owner', { deliveryDate: '2026-12-30', ownBatches: ['PO-OWN'] })],
      lots: [lot('PO-OWN', 1)],
      freeCap: new Map(),
    });
    expect(out.get('early')?.qtyReady).toBe(0);
    expect(out.get('owner')?.qtyReady).toBe(1);
  });
});

/* Owner 2026-12-02: "Hard binding is the top rule. Below it, the 2990 rule
   applies." Lots with no PO behind them are pooled whole. */
describe('soft binding: stock-ins with no PO are pooled', () => {
  test('an un-batched adjustment lot with the line variant binds it, column null', () => {
    const out = bindHardBoundBatches({ lines: [line('a')], lots: [lot('', 1, { batchNo: null })], freeCap: new Map(), poBatches: new Set() });
    expect(out.get('a')).toEqual({ qtyReady: 1, batchNo: null, via: 'free' });
  });
  test('Houzs dining (ownPoOnly) takes no pooled lot, only its own batch (owner 2026-12-16)', () => {
    const out = bindHardBoundBatches({
      lines: [line('d', { need: 2, ownBatches: ['PO-OWN'], ownPoOnly: true })],
      lots: [lot('', 5, { batchNo: null }), lot('PO-OWN', 1)], freeCap: new Map(), poBatches: new Set(['PO-OWN']),
    });
    expect(out.get('d')).toEqual({ qtyReady: 1, batchNo: 'PO-OWN', via: 'own' });
  });
  test('the same lot with a blank variant does not', () => {
    const out = bindHardBoundBatches({ lines: [line('a', { variantKey: '' })], lots: [lot('', 1, { batchNo: null, variantKey: '' })], freeCap: new Map(), poBatches: new Set() });
    expect(out.get('a')?.qtyReady).toBe(0);
  });
  test('a non-PO batch is pooled whole; a PO batch only to its free cap', () => {
    const out = bindHardBoundBatches({
      lines: [line('a', { need: 4 })],
      lots: [lot('PO-LIVE', 3), lot('TAKE-1', 2)],
      freeCap: new Map(),
      poBatches: new Set(['PO-LIVE']),
    });
    expect(out.get('a')).toEqual({ qtyReady: 2, batchNo: 'TAKE-1', via: 'free' });
  });
  test('pooled match is on the canonical key', () => {
    const out = bindHardBoundBatches({ lines: [line('a', { variantKey: 'fabriccode=red-01' })], lots: [lot('', 1, { batchNo: null, variantKey: 'fabriccode=RED 01' })], freeCap: new Map(), poBatches: new Set() });
    expect(out.get('a')?.qtyReady).toBe(1);
  });
});

describe('batchColumnTarget', () => {
  test('writes a freed batch, clears a stale foreign one, leaves an own-PO line alone', () => {
    expect(batchColumnTarget({ qtyReady: 1, batchNo: 'PO-1', via: 'free' }, { ownBatches: [], currentBatch: null })).toBe('PO-1');
    expect(batchColumnTarget({ qtyReady: 0, batchNo: null, via: null }, { ownBatches: [], currentBatch: 'PO-1' })).toBeNull();
    expect(batchColumnTarget({ qtyReady: 1, batchNo: 'PO-2', via: 'own' }, { ownBatches: ['PO-2'], currentBatch: null })).toBeUndefined();
  });
});

describe('capFreeBatches / stillOwedOf', () => {
  test('a freed unit that shipped leaves no free cap while a live owner still needs the unit on hand', async () => {
    const { capFreeBatches } = await import('./hard-bound-batch-binding');
    const k = freeBatchKey('PO-1', 'BF');
    expect(capFreeBatches(new Map([[k, 1]]), new Map([[k, 1]]), [lot('PO-1', 1)], new Map()).get(k)).toBe(0);
    expect(capFreeBatches(new Map([[k, 1]]), new Map([[k, 1]]), [lot('PO-1', 2)], new Map()).get(k)).toBe(1);
    expect(capFreeBatches(new Map([[k, 1]]), new Map(), [lot('PO-1', 5)], new Map()).get(k)).toBe(1);
  });

  test('owed is qty less delivered DOs only; unknown qty reserves everything', async () => {
    const { stillOwedOf } = await import('./hard-bound-batch-binding');
    expect(stillOwedOf({ qty: 2, dos: [{ qty: 1, do: { status: 'DELIVERED' } }, { qty: 1, do: { status: 'CANCELLED' } }] })).toBe(1);
    expect(stillOwedOf({ qty: 1, dos: null })).toBe(1);
    expect(stillOwedOf({ qty: null, dos: [] })).toBe(Infinity);
  });
});

/* Owner 2026-12-02: company 1 batches no-PO stock-in by its SA / STK number.
   Such a batch is no purchase order: the caller's poBatches (PO numbers only)
   never hold it, so it is pooled whole with no free cap, and no line ever owns
   it — a line's own batches are the POs raised for it. */
describe('an SA / STK document batch is pooled uncapped, never a line\'s own', () => {
  const SA = 'HC-SA-2612-001';
  test('two lines draw the whole SA lot with no cap, and neither binds it as own', () => {
    const out = bindHardBoundBatches({
      lines: [line('a', { need: 2, currentBatch: SA }), line('b', { need: 2, deliveryDate: '2026-12-02' })],
      lots: [lot(SA, 4), lot('HC-PO-2611-004', 1)],
      freeCap: new Map([[freeBatchKey('HC-PO-2611-004', 'BF'), 0]]),
      poBatches: new Set(['HC-PO-2611-004']),
    });
    expect(out.get('a')).toMatchObject({ qtyReady: 2, batchNo: SA });
    expect(out.get('b')).toMatchObject({ qtyReady: 2, batchNo: SA });
    expect([out.get('a')?.via, out.get('b')?.via]).not.toContain('own');
  });
});

/* Owner 2026-12-03 (甲): "PO 收了 GR 就代表收货了". A migrated (AutoCount mirror)
   GRN posts no movement, so no lot of the line's batch ever exists; its received
   units still cover the line (HC-SO-011850 / HC-PO-008887). */
describe('migrated goods receipts cover the own line', () => {
  test('a line whose own PO came in on a migrated GRN is ready with no lot', () => {
    const out = bindPo({ lines: [line('a', { need: 2, migratedQty: 2, migratedBatch: 'HC-PO-008887' })], lots: [], freeCap: new Map() });
    expect(out.get('a')).toEqual({ qtyReady: 2, batchNo: 'HC-PO-008887', via: 'own' });
  });

  test('it covers only what own lots leave, never past the need', () => {
    const out = bindPo({
      lines: [line('a', { need: 2, ownBatches: ['PO-1'], migratedQty: 5, migratedBatch: 'PO-1' })],
      lots: [lot('PO-1', 1)],
      freeCap: new Map(),
    });
    expect(out.get('a')).toEqual({ qtyReady: 2, batchNo: 'PO-1', via: 'own' });
  });

  test('a covered line takes nothing from the pool', () => {
    const out = bindPo({
      lines: [line('a', { deliveryDate: '2026-11-01', migratedQty: 1, migratedBatch: 'PO-M' }), line('b', { deliveryDate: '2026-11-02' })],
      lots: [lot('', 1, { batchNo: null })],
      freeCap: new Map(),
    });
    expect(out.get('a')?.qtyReady).toBe(1);
    expect(out.get('b')?.qtyReady).toBe(1);
  });

  test('batchColumnTarget leaves the stored batch alone for a migrated cover', () => {
    expect(batchColumnTarget({ qtyReady: 1, batchNo: 'PO-M', via: 'own' }, { ownBatches: [], currentBatch: null })).toBeUndefined();
  });
});

describe('migratedReceiptsOf', () => {
  const vk = new Map([['L1', 'fabriccode=red'], ['L2', 'fabriccode=red']]);
  const row = (over: Partial<MigratedReceiptRow> = {}): MigratedReceiptRow => ({
    soItemId: 'L1', poNumber: 'HC-PO-1', poStatus: 'RECEIVED', grnStatus: 'POSTED', qtyAccepted: 1, poVariantKey: 'fabriccode=red', ...over,
  });
  test('sums posted receipts per line', () => {
    expect(migratedReceiptsOf([row(), row({ qtyAccepted: 2 })], vk).get('L1')).toEqual({ qty: 3, poNumber: 'HC-PO-1' });
  });
  test('skips a cancelled GRN, a cancelled PO, another variant and a line not asked for', () => {
    const out = migratedReceiptsOf([
      row({ grnStatus: 'CANCELLED' }),
      row({ poStatus: 'CANCELLED' }),
      row({ soItemId: 'L2', poVariantKey: 'fabriccode=blue' }),
      row({ soItemId: 'L9' }),
    ], vk);
    expect(out.size).toBe(0);
  });
});

describe('holdsSupply: the one "free supply" rule (owner 2026-12-16)', () => {
  test('only a cancelled line or a CANCELLED / CLOSED order is dead; a finished order holds what it still needs; DRAFT is live', () => {
    expect(isDeadSoLine(true, 'IN_PRODUCTION')).toBe(true);
    for (const st of ['CANCELLED', 'CLOSED', 'closed']) expect(isDeadSoLine(false, st)).toBe(true);
    for (const st of ['DELIVERED', 'SHIPPED', 'INVOICED', 'DRAFT', 'IN_PRODUCTION']) expect(isDeadSoLine(false, st)).toBe(false);
    expect(heldUnits(true, 3, 1)).toBe(1);
    expect(heldUnits(true, 3, 0)).toBe(0);
  });
  test('splitHeldOpen: open PO entries, earliest first, keep up to the need; the rest is free', () => {
    const open = [{ qtyLeft: 2 }, { qtyLeft: 1 }];
    expect(splitHeldOpen(open, 2).map((x) => [x.held, x.free])).toEqual([[2, 0], [0, 1]]);
    expect(splitHeldOpen(open, 0).map((x) => [x.held, x.free])).toEqual([[0, 2], [0, 1]]);
  });
  test('a live line holds its variant, not another; an unknown holder holds', () => {
    expect(holdsSupply({ dead: false, variantKey: 'fabriccode=red' }, 'fabriccode=RED')).toBe(true);
    expect(holdsSupply({ dead: false, variantKey: 'fabriccode=red' }, 'fabriccode=blue')).toBe(false);
    expect(holdsSupply({ dead: true, variantKey: 'fabriccode=red' }, 'fabriccode=red')).toBe(false);
    expect(holdsSupply(undefined, 'fabriccode=red')).toBe(true);
  });
});
