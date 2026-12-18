import { describe, expect, it } from 'vitest';
import {
  linesFromTakes, planSkuTransfers, planSofaSet, planSofaTransfers, variantMatches,
  type PlannerLot, type SkuShortage, type SofaSetShortage,
} from './mrp-transfer-plan';
import { buildPlannerLots, shortagesFromMrp, transferSuggestionsEnabled, type TransferWarehouse } from './mrp-transfer-load';
import { coverShortLines, qtyLeftToOrder } from '../shared/mrp-transfer-cover';
import { buildTransferPayload } from './stock-transfer-atomic';
import coverHere from '../shared/mrp-transfer-cover.ts?raw';
import coverThere from '../../../../frontend/src/vendor/shared/mrp-transfer-cover.ts?raw';
import type { MrpResult } from '../routes/mrp';
import { approveLocked, planApproval, parseApprove, suggestionsResponse, transferNote } from '../routes/mrp-transfers';
import { withApprovalLock, type ApprovalLock } from './mrp-transfer-lock';

const fakeMrp = (partial: unknown): MrpResult => partial as MrpResult;

const lot = (p: Partial<PlannerLot> & Pick<PlannerLot, 'lotId' | 'warehouseId'>): PlannerLot => ({
  kind: 'warehouse', itemCode: 'PIL', variantKey: '', batchNo: null, sourceDocType: null, sourceDocNo: null, onHand: 0, neededThere: 0,
  free: 0, deadFree: 0, bufferFree: 0, receivedAt: '2026-01-01', ...p,
});
const short = (p: Partial<SkuShortage> & { qty: number }): SkuShortage => ({
  id: `sku|SRW|${p.itemCode ?? 'PIL'}|${p.variantKey ?? ''}`, warehouseId: 'SRW', itemCode: 'PIL', variantKey: '', hardBound: false,
  lines: [{ soItemId: 'l1', soDocNo: 'HC-SO-1', deliveryDate: '2026-12-10', shortageQty: p.qty }], ...p,
});

describe('planSkuTransfers: preference order', () => {
  it('takes warehouse dead stock (oldest first), then buffer, then free, then display', () => {
    const lots = [
      lot({ lotId: 'disp', warehouseId: 'KLD', kind: 'display', free: 5, deadFree: 5, receivedAt: '2025-01-01' }),
      lot({ lotId: 'free', warehouseId: 'KL', free: 2, receivedAt: '2025-01-01' }),
      lot({ lotId: 'buf', warehouseId: 'PG', free: 3, bufferFree: 3, receivedAt: '2025-01-01' }),
      lot({ lotId: 'deadNew', warehouseId: 'PG', free: 2, deadFree: 2, receivedAt: '2026-06-01' }),
      lot({ lotId: 'deadOld', warehouseId: 'KL', free: 2, deadFree: 2, receivedAt: '2026-02-01' }),
    ];
    const [plan] = planSkuTransfers([short({ qty: 10 })], lots);
    expect(plan!.takes.map((t) => [t.lotId, t.status, t.qty])).toEqual([
      ['deadOld', 'dead', 2], ['deadNew', 'dead', 2], ['buf', 'buffer', 3], ['free', 'free', 2], ['disp', 'dead', 1],
    ]);
    expect(plan!.suggestedQty).toBe(10);
  });

  it('never moves what the location needs for its own orders', () => {
    const lots = [lot({ lotId: 'a', warehouseId: 'KL', onHand: 31, neededThere: 18, free: 13, deadFree: 9, bufferFree: 4 })];
    const [plan] = planSkuTransfers([short({ qty: 20 })], lots);
    expect(plan!.suggestedQty).toBe(13);
    expect(plan!.sources[0]).toMatchObject({ warehouseId: 'KL', onHand: 31, neededThere: 18, free: 13, dead: 9, buffer: 4, suggestedQty: 13 });
  });

  it('serves the earliest-delivery row first and never gives two rows the same units', () => {
    const lots = [lot({ lotId: 'a', warehouseId: 'KL', free: 3, deadFree: 3 })];
    const late = short({ qty: 3, id: 'late', warehouseId: 'PG', lines: [{ soItemId: 'x', soDocNo: 'B', deliveryDate: '2027-01-01', shortageQty: 3 }] });
    const early = short({ qty: 2, id: 'early', warehouseId: 'SRW', lines: [{ soItemId: 'y', soDocNo: 'A', deliveryDate: '2026-12-01', shortageQty: 2 }] });
    const plans = planSkuTransfers([late, early], lots);
    expect(plans.map((p) => [p.shortage.id, p.suggestedQty])).toEqual([['early', 2], ['late', 1]]);
  });

  it('skips the destination itself', () => {
    const plans = planSkuTransfers([short({ qty: 2 })], [lot({ lotId: 'a', warehouseId: 'SRW', free: 5 })]);
    expect(plans).toEqual([]);
  });
});

describe('variantMatches: the same goods only', () => {
  it('pooled rows match the exact key', () => {
    expect(variantMatches('size=q', 'size=q', false)).toBe(true);
    expect(variantMatches('size=q', 'size=Q', false)).toBe(false);
    expect(variantMatches('', '', false)).toBe(true);
  });
  it('hard-bound rows match canonically and never on a blank key', () => {
    expect(variantMatches('colour=grey|special=a,b', 'special=b,a|colour=grey', true)).toBe(true);
    expect(variantMatches('', '', true)).toBe(false);
    expect(variantMatches('colour=grey', '', true)).toBe(false);
  });
  it('a different special request is a different variant', () => {
    expect(variantMatches('colour=grey|special=nylon', 'colour=grey|special=wrap', true)).toBe(false);
    expect(variantMatches('colour=grey|special=nylon', 'colour=grey', false)).toBe(false);
  });
});

const set = (p: Partial<SofaSetShortage>): SofaSetShortage => ({
  id: 'sofa|SRW|HC-SO-9|CODY', warehouseId: 'SRW', soDocNo: 'HC-SO-9', deliveryDate: '2026-12-20', anchorBatch: null,
  modules: [
    { soItemId: 'm1', itemCode: 'CODY-1A', variantKey: 'fabriccode=m-01', shortageQty: 1 },
    { soItemId: 'm2', itemCode: 'CODY-2S', variantKey: 'fabriccode=m-01', shortageQty: 1 },
  ],
  ...p,
});
const sofaLot = (lotId: string, warehouseId: string, itemCode: string, batchNo: string | null, extra: Partial<PlannerLot> = {}): PlannerLot =>
  lot({ lotId, warehouseId, itemCode, variantKey: 'fabriccode=m-01', batchNo, free: 1, onHand: 1, ...extra });

describe('planSofaSet: a sofa set follows its batch', () => {
  it('moves the whole set from one batch', () => {
    const r = planSofaSet(set({}), [sofaLot('a', 'KL', 'CODY-1A', 'HC-PO-1'), sofaLot('b', 'KL', 'CODY-2S', 'HC-PO-1')]);
    expect(r.ok && r.batchNo).toBe('HC-PO-1');
    expect(r.ok && r.takes.map((t) => t.batchNo)).toEqual(['HC-PO-1', 'HC-PO-1']);
  });

  it('never suggests a set from mixed batches', () => {
    const r = planSofaSet(set({}), [sofaLot('a', 'KL', 'CODY-1A', 'HC-PO-1'), sofaLot('b', 'PG', 'CODY-2S', 'HC-PO-2')]);
    expect(r.ok).toBe(false);
  });

  it('never a partial set', () => {
    const lots = [sofaLot('a', 'KL', 'CODY-1A', 'HC-PO-1')];
    const r = planSofaSet(set({}), lots);
    expect(r.ok).toBe(false);
    expect(lots[0]!.free).toBe(1);
  });

  it('completes a set standing on batch X only from batch X', () => {
    const lots = [
      sofaLot('y1', 'KL', 'CODY-1A', 'HC-PO-Y'), sofaLot('y2', 'KL', 'CODY-2S', 'HC-PO-Y'),
      sofaLot('x2', 'PG', 'CODY-2S', 'HC-PO-X'),
    ];
    const anchored = set({ anchorBatch: 'HC-PO-X', modules: [{ soItemId: 'm2', itemCode: 'CODY-2S', variantKey: 'fabriccode=m-01', shortageQty: 1 }] });
    const r = planSofaSet(anchored, lots);
    expect(r.ok && r.batchNo).toBe('HC-PO-X');
    expect(r.ok && r.takes.map((t) => t.lotId)).toEqual(['x2']);
    const none = planSofaSet(anchored, lots.filter((l) => l.lotId !== 'x2'));
    expect(none.ok).toBe(false);
  });

  it('un-batched lots and adjustment numbers never cover a set', () => {
    expect(planSofaSet(set({}), [sofaLot('a', 'KL', 'CODY-1A', null), sofaLot('b', 'KL', 'CODY-2S', null)]).ok).toBe(false);
    expect(planSofaSet(set({}), [sofaLot('a', 'KL', 'CODY-1A', 'HC-SA-2611-001'), sofaLot('b', 'KL', 'CODY-2S', 'HC-SA-2611-001')]).ok).toBe(false);
  });

  it('prefers a warehouse batch over a display batch', () => {
    const lots = [
      sofaLot('d1', 'KLD', 'CODY-1A', 'HC-PO-D', { kind: 'display', receivedAt: '2024-01-01' }), sofaLot('d2', 'KLD', 'CODY-2S', 'HC-PO-D', { kind: 'display', receivedAt: '2024-01-01' }),
      sofaLot('w1', 'PG', 'CODY-1A', 'HC-PO-W'), sofaLot('w2', 'PG', 'CODY-2S', 'HC-PO-W'),
    ];
    const [r] = planSofaTransfers([set({})], lots);
    expect(r!.ok && r!.batchNo).toBe('HC-PO-W');
  });

  it('refuses at approve time when the batch asked for no longer completes the set', () => {
    const lots = [sofaLot('a', 'KL', 'CODY-1A', 'HC-PO-1'), sofaLot('b', 'KL', 'CODY-2S', 'HC-PO-1')];
    expect(planSofaSet(set({}), lots, 'HC-PO-2').ok).toBe(false);
  });
});

describe('Proceed PO deduction (owner 3A)', () => {
  const lines = [
    { soItemId: 'late', soDocNo: 'B', deliveryDate: '2027-01-10', shortageQty: 4 },
    { soItemId: 'undated', soDocNo: 'A', deliveryDate: null, shortageQty: 2 },
    { soItemId: 'early', soDocNo: 'C', deliveryDate: '2026-12-10', shortageQty: 3 },
  ];
  it('covers the earliest-delivery lines first and orders only the rest', () => {
    const covered = coverShortLines(lines, 5);
    expect([...covered]).toEqual([['early', 3], ['late', 2]]);
    expect(lines.map((l) => qtyLeftToOrder(l.shortageQty, covered.get(l.soItemId) ?? 0))).toEqual([2, 2, 0]);
  });
  it('a full cover leaves nothing to order; no cover changes nothing', () => {
    const all = coverShortLines(lines, 99);
    expect(lines.every((l) => qtyLeftToOrder(l.shortageQty, all.get(l.soItemId) ?? 0) === 0)).toBe(true);
    expect(coverShortLines(lines, 0).size).toBe(0);
  });
  it('the browser copy is byte-identical', () => {
    expect(coverThere).toBe(coverHere);
  });
});

describe('transfer suggestions, both companies (owner 2026-12-17)', () => {
  it('Houzs and 2990 have transfer suggestions; an unresolved company has none', () => {
    expect(transferSuggestionsEnabled(1)).toBe(true);
    expect(transferSuggestionsEnabled(2)).toBe(true);
    expect(transferSuggestionsEnabled(null)).toBe(false);
    expect(transferSuggestionsEnabled(undefined)).toBe(false);
  });
});

const wh = (id: string, type: string, active = true): [string, TransferWarehouse] =>
  [id, { id, code: id, name: id, type, kind: !active ? null : type === 'warehouse' ? 'warehouse' : type === 'display' || type === 'showroom' ? 'display' : null }];

describe('buildPlannerLots', () => {
  const mrp = fakeMrp({
    skus: [{ warehouseId: 'KL', itemCode: 'PIL', variantKey: '', lines: [{ stockQty: 4, soDocNo: 'HC-SO-5', deliveryDate: '2026-12-01' }] }],
    sofaSets: [],
  });
  const rows = [
    { id: 'old', warehouse_id: 'KL', item_code: 'PIL', variant_key: '', batch_no: null, qty_remaining: 3, received_at: '2025-01-01' },
    { id: 'new', warehouse_id: 'KL', item_code: 'PIL', variant_key: '', batch_no: null, qty_remaining: 5, received_at: '2026-01-01' },
    { id: 'svc', warehouse_id: 'SVC', item_code: 'PIL', variant_key: '', batch_no: null, qty_remaining: 9, received_at: '2025-01-01' },
  ];
  it('subtracts MRP\'s local claim oldest lot first and drops non-source locations', () => {
    const out = buildPlannerLots({
      mrp, lots: rows, warehouses: new Map([wh('KL', 'warehouse'), wh('SVC', 'service')]), hardCodes: new Set(),
      demand: new Map(), freeCap: new Map(), poBatches: new Set(), stockBinds: new Map(), nowMs: Date.parse('2026-12-03'),
    });
    expect(out.map((l) => [l.lotId, l.neededThere, l.free])).toEqual([['old', 3, 0], ['new', 1, 4]]);
  });
  it('splits the spare units into dead and buffer by the dead-stock rule', () => {
    const out = buildPlannerLots({
      mrp: fakeMrp({ skus: [], sofaSets: [] }), lots: rows.slice(0, 2), warehouses: new Map([wh('KL', 'warehouse')]), hardCodes: new Set(),
      demand: new Map([['PIL|', { scheduled: 2, unscheduled: 3 }]]), freeCap: new Map(), poBatches: new Set(), stockBinds: new Map(), nowMs: Date.parse('2026-12-03'),
    });
    expect(out.map((l) => [l.lotId, l.free, l.deadFree, l.bufferFree])).toEqual([['old', 3, 3, 0], ['new', 5, 0, 3]]);
  });
  it('spares a hard-bound PO batch only up to its free cap', () => {
    const out = buildPlannerLots({
      mrp: fakeMrp({ skus: [], sofaSets: [] }),
      lots: [{ id: 'b', warehouse_id: 'KL', item_code: 'BF', variant_key: 'colour=grey', batch_no: 'HC-PO-7', qty_remaining: 4, received_at: '2026-01-01' }],
      warehouses: new Map([wh('KL', 'warehouse')]), hardCodes: new Set(['BF']),
      demand: new Map(), freeCap: new Map([['HC-PO-7|BF', 1]]), poBatches: new Set(['HC-PO-7']), stockBinds: new Map(), nowMs: Date.parse('2026-12-03'),
    });
    expect(out[0]!.free).toBe(1);
  });
});

describe('shortagesFromMrp', () => {
  it('hides undated lines like the page, and groups sofa modules into one set with its anchor batch', () => {
    const mrp = fakeMrp({
      skus: [{ warehouseId: 'SRW', itemCode: 'PIL', variantKey: '', category: 'ACCESSORY', shortage: 3, description: 'Pillow', variantLabel: null,
        lines: [{ soItemId: 'a', soDocNo: 'S1', deliveryDate: null, shortageQty: 1 }, { soItemId: 'b', soDocNo: 'S2', deliveryDate: '2026-12-09', shortageQty: 2 }] }],
      sofaSets: [
        { warehouseId: 'SRW', soDocNo: 'S9', itemCode: 'CODY-1A', variantKey: 'v', soItemId: 'm1', shortageQty: 0, stockQty: 1, batchNo: 'HC-PO-X', poNumber: null, deliveryDate: '2026-12-20', description: 'Cody', variantLabel: null },
        { warehouseId: 'SRW', soDocNo: 'S9', itemCode: 'CODY-2S', variantKey: 'v', soItemId: 'm2', shortageQty: 1, stockQty: 0, batchNo: null, poNumber: null, deliveryDate: '2026-12-20', description: 'Cody', variantLabel: null },
      ],
    });
    const { skus, sofa } = shortagesFromMrp(mrp, false);
    expect(skus[0]!.lines.map((l) => l.soItemId)).toEqual(['b']);
    expect(sofa).toHaveLength(1);
    expect(sofa[0]).toMatchObject({ anchorBatch: 'HC-PO-X', modules: [{ soItemId: 'm2' }] });
  });

  it('offers no transfer for a dining row: Houzs dining covers only from its own PO (owner 2026-12-16)', () => {
    const mrp = fakeMrp({
      skus: [{ warehouseId: 'SRW', itemCode: 'AN-DINING LEG', variantKey: '', category: 'DINING', shortage: 1, description: 'Leg', variantLabel: null,
        lines: [{ soItemId: 'd', soDocNo: 'S3', deliveryDate: '2026-12-20', shortageQty: 1 }] }],
      sofaSets: [],
    });
    expect(shortagesFromMrp(mrp, false).skus).toEqual([]);
  });
});

describe('approve: re-checked server-side', () => {
  const ctx = (lots: PlannerLot[]) => ({
    mrp: fakeMrp({}),
    warehouses: new Map([wh('KL', 'warehouse'), wh('PG', 'warehouse'), wh('SRW', 'warehouse'), wh('SVC', 'service')]),
    skuShortages: [short({ qty: 5, id: 'row', lines: [
      { soItemId: 'l1', soDocNo: 'HC-SO-2', deliveryDate: '2026-12-10', shortageQty: 3 },
      { soItemId: 'l2', soDocNo: 'HC-SO-3', deliveryDate: '2026-12-20', shortageQty: 2 },
    ] })],
    sofaSets: [set({})],
    rowInfo: new Map(),
    lots,
  });
  const base = { sofaSets: [], notes: null, transferDate: null };

  it('groups the moves by route and carries each lot\'s batch', () => {
    const r = planApproval(ctx([
      lot({ lotId: 'a', warehouseId: 'KL', batchNo: 'B1', free: 2, deadFree: 2 }),
      lot({ lotId: 'b', warehouseId: 'KL', batchNo: 'B2', free: 5 }),
      lot({ lotId: 'c', warehouseId: 'PG', free: 1 }),
    ]), { ...base, moves: [{ suggestionId: 'row', fromWarehouseId: 'KL', qty: 4 }, { suggestionId: 'row', fromWarehouseId: 'PG', qty: 1 }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.routes.map((x) => [x.fromWarehouseId, x.lines.map((l) => [l.batchNo, l.qty]), [...x.soDocNos]])).toEqual([
      ['KL', [['B1', 2], ['B2', 2]], ['HC-SO-2', 'HC-SO-3']],
      ['PG', [[null, 1]], ['HC-SO-2']],
    ]);
  });

  it('refuses when the source no longer has the units free, or the row is less short', () => {
    const r = planApproval(ctx([lot({ lotId: 'a', warehouseId: 'KL', free: 1 })]), { ...base, moves: [{ suggestionId: 'row', fromWarehouseId: 'KL', qty: 2 }] });
    expect(r.ok).toBe(false);
    const r2 = planApproval(ctx([lot({ lotId: 'a', warehouseId: 'KL', free: 9 })]), { ...base, moves: [{ suggestionId: 'row', fromWarehouseId: 'KL', qty: 6 }] });
    expect(!r2.ok && r2.problems[0]).toMatch(/short 5 now/);
    const r3 = planApproval(ctx([]), { ...base, moves: [{ suggestionId: 'gone', fromWarehouseId: 'KL', qty: 1 }] });
    expect(r3.ok).toBe(false);
  });

  it('an operator-lowered qty moves exactly that many; a raised one is checked against the fresh free stock', () => {
    const lots = () => [lot({ lotId: 'a', warehouseId: 'KL', free: 3 })];
    const low = planApproval(ctx(lots()), { ...base, moves: [{ suggestionId: 'row', fromWarehouseId: 'KL', qty: 1 }] });
    expect(low.ok && low.routes.map((x) => x.lines.map((l) => l.qty))).toEqual([[1]]);
    const twice = planApproval(ctx(lots()), { ...base, moves: [{ suggestionId: 'row', fromWarehouseId: 'KL', qty: 2 }, { suggestionId: 'row', fromWarehouseId: 'KL', qty: 2 }] });
    expect(!twice.ok && twice.problems[0]).toMatch(/KL has 1 free to move now, not 2/);
    expect(typeof parseApprove({ moves: [{ suggestionId: 'row', fromWarehouseId: 'KL', qty: -3 }] })).toBe('string');
  });

  it('refuses a source that is not a selling location', () => {
    const r = planApproval(ctx([lot({ lotId: 'a', warehouseId: 'SVC', free: 9 })]), { ...base, moves: [{ suggestionId: 'row', fromWarehouseId: 'SVC', qty: 1 }] });
    expect(r.ok).toBe(false);
  });

  it('creates a sofa set from its single batch, and refuses another batch', () => {
    const lots = [sofaLot('a', 'KL', 'CODY-1A', 'HC-PO-1'), sofaLot('b', 'KL', 'CODY-2S', 'HC-PO-1')];
    const ok = planApproval(ctx(lots), { ...base, moves: [], sofaSets: [{ suggestionId: set({}).id, batchNo: 'HC-PO-1' }] });
    expect(ok.ok && ok.routes[0]!.lines.map((l) => [l.itemCode, l.batchNo])).toEqual([['CODY-1A', 'HC-PO-1'], ['CODY-2S', 'HC-PO-1']]);
    const bad = planApproval(ctx(lots), { ...base, moves: [], sofaSets: [{ suggestionId: set({}).id, batchNo: 'HC-PO-2' }] });
    expect(bad.ok).toBe(false);
  });

  it('parses and validates the request body', () => {
    expect(parseApprove({ moves: [] })).toBe('Pick at least one move.');
    expect(typeof parseApprove({ moves: [{ suggestionId: 'x', fromWarehouseId: 'KL', qty: 0 }] })).toBe('string');
    expect(parseApprove({ moves: [{ suggestionId: 'x', fromWarehouseId: 'KL', qty: 2 }], notes: ' Rush ', transferDate: '2026-12-03' }))
      .toEqual({ moves: [{ suggestionId: 'x', fromWarehouseId: 'KL', qty: 2 }], sofaSets: [], notes: 'Rush', transferDate: '2026-12-03' });
  });

  it('notes default to "MRP shortage <warehouse>" with the SO numbers', () => {
    expect(transferNote(null, 'SRW', ['HC-SO-3', 'HC-SO-2', 'HC-SO-3'])).toBe('MRP shortage SRW - HC-SO-2, HC-SO-3');
    expect(transferNote('Rush', 'SRW', ['HC-SO-2'])).toBe('Rush - HC-SO-2');
  });
});

describe('transfer lines: one per route, item, variant and batch', () => {
  it('merges takes and keeps batches apart', () => {
    const lines = linesFromTakes('SRW', [
      { lotId: 'a', warehouseId: 'KL', itemCode: 'P', variantKey: '', batchNo: 'B1', status: 'dead', qty: 1 },
      { lotId: 'b', warehouseId: 'KL', itemCode: 'P', variantKey: '', batchNo: 'B1', status: 'free', qty: 2 },
      { lotId: 'c', warehouseId: 'KL', itemCode: 'P', variantKey: '', batchNo: 'B2', status: 'free', qty: 1 },
    ]);
    expect(lines.map((l) => [l.batchNo, l.qty])).toEqual([['B1', 3], ['B2', 1]]);
  });
  it('a line that stored its batch is sent strict; a manual line is not', () => {
    const out = buildTransferPayload([
      { item_code: 'A', product_name: null, variant_key: '', qty: 1, batch_no: 'HC-PO-1' },
      { item_code: 'B', product_name: null, variant_key: '', qty: 1 },
    ], new Map([['A::', 'OTHER'], ['B::', 'ONLY']]));
    expect(out).toEqual([
      { item_code: 'A', product_name: null, variant_key: '', qty: 1, batch_no: 'HC-PO-1', strict_batch: true },
      { item_code: 'B', product_name: null, variant_key: '', qty: 1, batch_no: 'ONLY' },
    ]);
  });
});

describe('suggestionsResponse', () => {
  it('names each source and leaves out sofa sets no other location holds any of', () => {
    const res = suggestionsResponse({
      mrp: fakeMrp({ skus: [], sofaSets: [] }),
      warehouses: new Map([wh('KL', 'warehouse'), wh('SRW', 'warehouse')]),
      skuShortages: [short({ qty: 2 })],
      sofaSets: [set({}), set({ id: 'sofa|SRW|HC-SO-8|ZED', soDocNo: 'HC-SO-8', modules: [{ soItemId: 'z', itemCode: 'ZED-1A', variantKey: 'fabriccode=m-01', shortageQty: 1 }] })],
      rowInfo: new Map(),
      lots: [lot({ lotId: 'a', warehouseId: 'KL', free: 5, onHand: 5 }), sofaLot('s', 'KL', 'CODY-1A', 'HC-PO-1')],
    }, null);
    expect(res.skus[0]).toMatchObject({ suggestedQty: 2, sources: [{ warehouseId: 'KL', warehouseCode: 'KL', suggestedQty: 2 }] });
    expect(res.sofaSets.map((x) => [x.soDocNo, x.ok])).toEqual([['HC-SO-9', false]]);
  });
});

describe('review fixes: a source keeps the batch its own orders stand on', () => {
  const rows = [
    { id: 'A', warehouse_id: 'KL', item_code: 'BF', variant_key: 'colour=grey', batch_no: 'HC-PO-A', qty_remaining: 3, received_at: '2025-01-01' },
    { id: 'B', warehouse_id: 'KL', item_code: 'BF', variant_key: 'colour=grey', batch_no: 'HC-PO-B', qty_remaining: 2, received_at: '2026-06-01' },
  ];
  const mrp = fakeMrp({
    skus: [{ warehouseId: 'KL', itemCode: 'BF', variantKey: 'colour=grey', lines: [{ soItemId: 'k1', stockQty: 2, soDocNo: 'HC-SO-KL', deliveryDate: '2026-12-20' }] }],
    sofaSets: [],
  });
  const build = (stockBinds: Map<string, { soItemId: string; batchNo: string | null; qtyReady: number }>) => buildPlannerLots({
    mrp, lots: rows, warehouses: new Map([wh('KL', 'warehouse')]), hardCodes: new Set(['BF']),
    demand: new Map(), freeCap: new Map(), poBatches: new Set(), stockBinds, nowMs: Date.parse('2026-12-03'),
  });
  it('KL\'s order bound to the newer batch B keeps B; the older batch A is what is free', () => {
    const out = build(new Map([['k1', { soItemId: 'k1', batchNo: 'HC-PO-B', qtyReady: 2 }]]));
    expect(out.map((l) => [l.lotId, l.neededThere, l.free])).toEqual([['A', 0, 3], ['B', 2, 0]]);
    const [plan] = planSkuTransfers([short({ qty: 5, itemCode: 'BF', variantKey: 'colour=grey', hardBound: true })], out);
    expect(plan!.takes.map((t) => [t.batchNo, t.qty])).toEqual([['HC-PO-A', 3]]);
  });
  it('a claim with no bound batch still falls on the oldest lot', () => {
    const out = build(new Map());
    expect(out.map((l) => [l.lotId, l.neededThere, l.free])).toEqual([['A', 2, 1], ['B', 0, 2]]);
  });
  it('an unbatched hard-bound lot behind an older batched lot is not movable (an unbatched OUT drains FIFO)', () => {
    const out = buildPlannerLots({
      mrp: fakeMrp({ skus: [], sofaSets: [] }),
      lots: [rows[0]!, { id: 'N', warehouse_id: 'KL', item_code: 'BF', variant_key: 'colour=grey', batch_no: null, qty_remaining: 4, received_at: '2026-01-01' },
        { id: 'P', warehouse_id: 'KL', item_code: 'PIL', variant_key: '', batch_no: 'X', qty_remaining: 1, received_at: '2025-01-01' },
        { id: 'Q', warehouse_id: 'KL', item_code: 'PIL', variant_key: '', batch_no: null, qty_remaining: 2, received_at: '2026-01-01' }],
      warehouses: new Map([wh('KL', 'warehouse')]), hardCodes: new Set(['BF']),
      demand: new Map(), freeCap: new Map(), poBatches: new Set(), stockBinds: new Map(), nowMs: Date.parse('2026-12-03'),
    });
    expect(out.map((l) => [l.lotId, l.free])).toEqual([['A', 3], ['P', 1], ['N', 0], ['Q', 2]]);
  });
});

describe('review fixes: one approval at a time per company', () => {
  const memoryLock = (rows: Map<number, string>, company: number, token: string): ApprovalLock => ({
    acquire: async () => { if (rows.has(company)) return false; rows.set(company, token); return true; },
    release: async () => { if (rows.get(company) === token) rows.delete(company); },
  });
  it('a second approval while the first holds the lock is refused and runs nothing', async () => {
    const rows = new Map<number, string>();
    let finishFirst!: () => void;
    const firstWork = new Promise<void>((r) => { finishFirst = r; });
    const ran: string[] = [];
    const first = withApprovalLock(memoryLock(rows, 1, 't1'), async () => { ran.push('first'); await firstWork; return 'done'; });
    const second = await withApprovalLock(memoryLock(rows, 1, 't2'), async () => { ran.push('second'); return 'done'; });
    expect(second).toEqual({ locked: false });
    finishFirst();
    expect(await first).toEqual({ locked: true, value: 'done' });
    expect(ran).toEqual(['first']);
    expect(rows.size).toBe(0);
  });
  it('the lock is freed when the approval throws', async () => {
    const rows = new Map<number, string>();
    await expect(withApprovalLock(memoryLock(rows, 1, 't'), async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(rows.size).toBe(0);
  });
  it('the re-check reads the plan inside the lock: a changed plan creates nothing', async () => {
    const create = async () => ({ status: 201 as const, body: { id: 'x', transferNo: 'T' } });
    const calls: string[] = [];
    const out = await approveLocked({
      load: async () => { calls.push('load'); return { mrp: fakeMrp({}), warehouses: new Map([wh('KL', 'warehouse'), wh('SRW', 'warehouse')]), skuShortages: [], sofaSets: [], rowInfo: new Map(), lots: [] }; },
      create: async () => { calls.push('create'); return create(); },
    }, { moves: [{ suggestionId: 'gone', fromWarehouseId: 'KL', qty: 1 }], sofaSets: [], notes: null, transferDate: null });
    expect(out.status).toBe(409);
    expect(calls).toEqual(['load']);
  });
});

describe('review fixes: unbatched lines may not drain a batch; a failed route is named', () => {
  it('a strict unbatched line is sent strict with no batch, after the strict batched lines and before plain ones', () => {
    const out = buildTransferPayload([
      { item_code: 'P', product_name: null, variant_key: '', qty: 1, batch_no: null },
      { item_code: 'N', product_name: null, variant_key: '', qty: 2, batch_no: null, strict_batch: true },
      { item_code: 'B', product_name: null, variant_key: '', qty: 3, batch_no: 'HC-PO-1' },
    ], new Map([['N::', 'WOULD-STEER'], ['P::', 'ONLY']]));
    expect(out.map((p) => [p.item_code, p.batch_no, p.strict_batch ?? false])).toEqual([
      ['B', 'HC-PO-1', true], ['N', null, true], ['P', 'ONLY', false],
    ]);
  });
  const ctxOf = (hardBound: boolean) => ({
    mrp: fakeMrp({}), warehouses: new Map([wh('KL', 'warehouse'), wh('PG', 'warehouse'), wh('SRW', 'warehouse')]),
    skuShortages: [short({ qty: 3, id: 'row', hardBound, variantKey: 'colour=grey' })], sofaSets: [], rowInfo: new Map(),
    lots: [lot({ lotId: 'n', warehouseId: 'KL', free: 2, variantKey: 'colour=grey' }), lot({ lotId: 'm', warehouseId: 'PG', free: 1, variantKey: 'colour=grey' })],
  });
  const req = { moves: [{ suggestionId: 'row', fromWarehouseId: 'KL', qty: 2 }, { suggestionId: 'row', fromWarehouseId: 'PG', qty: 1 }], sofaSets: [], notes: null, transferDate: null };
  it('a hard-bound line from an unbatched lot is marked strict; a pooled one is not', () => {
    const hard = planApproval(ctxOf(true), req);
    const pooled = planApproval(ctxOf(false), req);
    expect(hard.ok && hard.routes.flatMap((r) => r.lines.map((l) => l.strictBatch))).toEqual([true, true]);
    expect(pooled.ok && pooled.routes.flatMap((r) => r.lines.map((l) => l.strictBatch))).toEqual([false, false]);
  });
  it('when one route fails the answer names it next to the routes that were created', async () => {
    const sent: unknown[] = [];
    const out = await approveLocked({
      load: async () => ctxOf(true),
      create: async (b) => {
        sent.push(b);
        return b.fromWarehouseId === 'KL'
          ? { status: 201 as const, body: { id: 't1', transferNo: 'HC-ST-1' } }
          : { status: 422 as const, body: { error: 'transfer_movements_failed', movementErrors: ['strict_batch: PIL needs 1 from unbatched lots at the source, found 0'] } };
      },
    }, req);
    expect(out.status).toBe(207);
    expect(out.body).toMatchObject({
      partial: true,
      created: [{ transferNo: 'HC-ST-1', fromWarehouseId: 'KL', toWarehouseId: 'SRW', units: 2 }],
      failed: [{ fromWarehouseId: 'PG', toWarehouseId: 'SRW', error: expect.stringContaining('unbatched lots') }],
    });
    expect(sent[0]).toMatchObject({ items: [{ itemCode: 'PIL', batchNo: null, strictBatch: true }] });
  });
});
