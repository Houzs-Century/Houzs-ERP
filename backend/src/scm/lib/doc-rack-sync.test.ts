// Owner 2026-12-02: every stock-in can record a rack, and the DO finds it.
// One regression per document type (adjustment, transfer, delivery return),
// plus the DO lookup for goods with no PO trace.
import { describe, expect, it } from 'vitest';
import { syncDocRacks, syncDocRackTakeOff, pickRackPlacements, planDocRackDelta, RACK_REASONS } from './doc-rack-sync';
import { parseAdjustmentLines } from './stock-adjustment-doc';
import { doLineRackAnswer, resolveDoLineRacks, racksForDoLine } from './do-line-racks';

type Row = Record<string, unknown>;

function fakeDb(seed: Record<string, Row[]>, fail: (table: string, op: string) => string | null = () => null) {
  const tables: Record<string, Row[]> = Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, v.map((r) => ({ ...r }))]));
  let nextId = 1;
  const from = (table: string) => {
    tables[table] ??= [];
    const rows = tables[table];
    const filters: Array<(r: Row) => boolean> = [];
    let op: 'select' | 'update' | 'delete' = 'select';
    let patch: Row = {};
    let head = false;
    let range: [number, number] | null = null;
    const run = () => {
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      const bad = op === 'select' ? null : fail(table, op);
      if (bad) return { data: null, error: { message: bad } };
      if (op === 'delete') { for (const r of hit) rows.splice(rows.indexOf(r), 1); return { data: null, error: null }; }
      if (op === 'update') { for (const r of hit) Object.assign(r, patch); return { data: null, error: null }; }
      if (head) return { data: null, error: null, count: hit.length };
      return { data: range ? hit.slice(range[0], range[1] + 1) : hit, error: null };
    };
    const b: Record<string, unknown> = {
      select: (_cols?: string, opts?: { head?: boolean }) => { head = !!opts?.head; return b; },
      eq: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; },
      in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return b; },
      order: () => b,
      limit: () => b,
      range: (a: number, z: number) => { range = [a, z]; return b; },
      update: (p: Row) => { op = 'update'; patch = p; return b; },
      delete: () => { op = 'delete'; return b; },
      insert: (r: Row | Row[]) => {
        const bad = fail(table, 'insert');
        if (bad) return { then: (res: (v: unknown) => void) => res({ data: null, error: { message: bad } }), select: () => ({ single: async () => ({ data: null, error: { message: bad } }) }) };
        for (const x of Array.isArray(r) ? r : [r]) rows.push({ id: `id-${nextId++}`, ...x });
        return { then: (res: (v: unknown) => void) => res({ data: null, error: null }), select: () => ({ single: async () => ({ data: rows[rows.length - 1], error: null }) }) };
      },
      maybeSingle: async () => ({ data: run().data?.[0] ?? null, error: null }),
      single: async () => ({ data: run().data?.[0] ?? null, error: null }),
      then: (res: (v: unknown) => void) => res(run()),
    };
    return b;
  };
  return { sb: { from }, tables };
}

const CO = 1;
const WH_A = 'wh-a';
const WH_B = 'wh-b';
const racks = (): Row[] => [
  { id: 'r1', rack: 'L1.1', warehouse_id: WH_A, company_id: CO, reserved: false },
  { id: 'r2', rack: 'L1.2', warehouse_id: WH_A, company_id: CO, reserved: false },
  { id: 'r9', rack: 'B9.1', warehouse_id: WH_B, company_id: CO, reserved: false },
  { id: 'rx', rack: 'X1.1', warehouse_id: WH_A, company_id: 2, reserved: false },
];
const SOFA_KEY = 'fabriccode=PC-151|seatheight=28';

describe('stock adjustment: found stock goes on the rack its line names', () => {
  it('places the units with the variant key and the ADJ number, idempotently, and an edit/cancel takes them back off', async () => {
    const { sb, tables } = fakeDb({ warehouse_racks: racks(), warehouse_rack_items: [], warehouse_rack_movements: [] });
    const parsed = parseAdjustmentLines([
      { itemCode: 'SOFA-1', qty: 5, reasonCode: 'FOUND', variantKey: SOFA_KEY, rackId: 'r1' },
      { itemCode: 'SOFA-2', qty: -1, reasonCode: 'DAMAGE', rackId: 'r1' },
    ]);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.lines.map((l) => l.rack_id)).toEqual(['r1', 'r1']);
    const wanted = parsed.lines.filter((l) => l.qty > 0 && l.rack_id).map((l) => ({
      rack_id: l.rack_id as string, item_code: l.item_code, variant_key: l.variant_key, product_name: null, qty: l.qty, warehouse_id: WH_A,
    }));
    const args = { companyId: CO, docNo: 'HC-SA-2612-001', performedBy: 'u', placedReason: RACK_REASONS.adjustment.placed, removedReason: RACK_REASONS.adjustment.removed };

    expect((await syncDocRacks(sb, { ...args, wanted })).placed).toBe(5);
    expect(tables.warehouse_rack_items).toMatchObject([
      { rack_id: 'r1', item_code: 'SOFA-1', variant_key: SOFA_KEY, source_doc_no: 'HC-SA-2612-001', qty: 5, company_id: CO },
    ]);
    expect(tables.warehouse_rack_movements).toMatchObject([
      { movement_type: 'STOCK_IN', rack_id: 'r1', variant_key: SOFA_KEY, source_doc_no: 'HC-SA-2612-001', quantity: 5 },
    ]);
    expect(tables.warehouse_racks.find((r) => r.id === 'r1')?.status).toBe('OCCUPIED');

    expect((await syncDocRacks(sb, { ...args, wanted })).placed).toBe(0);
    expect(tables.warehouse_rack_items).toHaveLength(1);

    await syncDocRacks(sb, { ...args, wanted: [{ ...wanted[0]!, qty: 3 }] });
    expect(tables.warehouse_rack_items[0]?.qty).toBe(3);

    await syncDocRacks(sb, { ...args, wanted: [] });
    expect(tables.warehouse_rack_items).toHaveLength(0);
    expect(tables.warehouse_racks.find((r) => r.id === 'r1')?.status).toBe('EMPTY');
  });

  it('ignores a rack of another warehouse or another company', async () => {
    const { sb, tables } = fakeDb({ warehouse_racks: racks(), warehouse_rack_items: [], warehouse_rack_movements: [] });
    const res = await syncDocRacks(sb, {
      companyId: CO, docNo: 'HC-SA-2612-002', performedBy: 'u', placedReason: 'p', removedReason: 'r',
      wanted: [
        { rack_id: 'r9', item_code: 'A', variant_key: '', product_name: null, qty: 1, warehouse_id: WH_A },
        { rack_id: 'rx', item_code: 'A', variant_key: '', product_name: null, qty: 1, warehouse_id: WH_A },
      ],
    });
    expect(res).toMatchObject({ placed: 0, skipped: 2, error: null });
    expect(tables.warehouse_rack_items).toHaveLength(0);
  });
});

describe('stock transfer: off the source racks, onto the destination rack', () => {
  it('moves rack units with the ST number and puts everything back on cancel', async () => {
    const { sb, tables } = fakeDb({
      warehouse_racks: racks(),
      warehouse_rack_items: [
        { id: 'p-other', rack_id: 'r2', item_code: 'SOFA-1', variant_key: 'fabriccode=OTHER', qty: 4, stocked_in_date: '2026-10-01', company_id: CO },
        { id: 'p-same', rack_id: 'r1', item_code: 'SOFA-1', variant_key: SOFA_KEY, qty: 2, stocked_in_date: '2026-11-01', company_id: CO },
      ],
      warehouse_rack_movements: [],
    });
    const docNo = 'HC-ST-2612-001';
    const lines = [{ item_code: 'SOFA-1', variant_key: SOFA_KEY, product_name: null, qty: 2, rack_id: null as string | null }];
    await syncDocRackTakeOff(sb, { companyId: CO, docNo, performedBy: 'u', warehouseId: WH_A, outReason: RACK_REASONS.transferOut.out, backReason: RACK_REASONS.transferOut.back, wanted: lines });
    await syncDocRacks(sb, {
      companyId: CO, docNo, performedBy: 'u', placedReason: RACK_REASONS.transferIn.placed, removedReason: RACK_REASONS.transferIn.removed,
      wanted: [{ ...lines[0]!, rack_id: 'r9', warehouse_id: WH_B }],
    });
    expect(tables.warehouse_rack_items.map((r) => [r.rack_id, r.variant_key, r.qty, r.source_doc_no ?? null])).toEqual([
      ['r2', 'fabriccode=OTHER', 4, null],
      ['r9', SOFA_KEY, 2, docNo],
    ]);

    await syncDocRackTakeOff(sb, { companyId: CO, docNo, performedBy: 'u', warehouseId: WH_A, outReason: RACK_REASONS.transferOut.out, backReason: RACK_REASONS.transferOut.back, wanted: [] });
    await syncDocRacks(sb, { companyId: CO, docNo, performedBy: 'u', placedReason: RACK_REASONS.transferIn.placed, removedReason: RACK_REASONS.transferIn.removed, wanted: [] });
    expect(tables.warehouse_rack_items.map((r) => [r.rack_id, r.variant_key, r.qty])).toEqual([
      ['r2', 'fabriccode=OTHER', 4],
      ['r1', SOFA_KEY, 2],
    ]);
  });
});

describe('delivery return: returned goods go back on a rack', () => {
  it('places with the DR number and variant, and a cancel removes them', async () => {
    const { syncReturnRacks } = await import('./delivery-return-racks');
    const { sb, tables } = fakeDb({
      warehouse_racks: racks(),
      warehouse_rack_items: [],
      warehouse_rack_movements: [],
      delivery_returns: [{ id: 'dr1', return_number: 'HC-DR-2612-001', status: 'RECEIVED', warehouse_id: WH_A, company_id: CO }],
      delivery_return_items: [{ id: 'dri1', delivery_return_id: 'dr1', do_item_id: null, item_code: 'BF-1', item_group: 'bedframe', variants: null, description: 'Bed', qty_returned: 1, rack_id: 'r2', company_id: CO }],
    });
    await syncReturnRacks(sb, CO, 'dr1', 'u');
    expect(tables.warehouse_rack_items).toMatchObject([{ rack_id: 'r2', item_code: 'BF-1', source_doc_no: 'HC-DR-2612-001', qty: 1 }]);
    expect(typeof tables.warehouse_rack_items[0]?.variant_key).toBe('string');

    tables.delivery_returns[0]!.status = 'CANCELLED';
    await syncReturnRacks(sb, CO, 'dr1', 'u');
    expect(tables.warehouse_rack_items).toHaveLength(0);
  });
});

describe('the DO finds a rack for goods that entered without a PO', () => {
  it('a line with no source PO gets the rack an adjustment put the same variant on', async () => {
    const { sb } = fakeDb({
      warehouse_racks: racks(),
      warehouse_rack_items: [
        { id: 'a', rack_id: 'r2', item_code: 'SOFA-1', variant_key: 'fabriccode=OTHER', source_grn_id: null, qty: 1 },
        { id: 'b', rack_id: 'r1', item_code: 'SOFA-1', variant_key: SOFA_KEY, source_grn_id: null, source_doc_no: 'HC-SA-2612-001', qty: 5 },
      ],
    });
    const lineWh = new Map([['l1', WH_A]]);
    const r = await resolveDoLineRacks(sb, [{ id: 'l1', item_code: 'SOFA-1' }], lineWh);
    const line = { warehouseId: WH_A, itemCode: 'SOFA-1', rackId: null, sourcePos: [] as string[], placements: null };
    expect(racksForDoLine(r, { ...line, variantKey: 'fabriccode=pc 151|seatheight=28"' }, null)).toEqual(['L1.1']);
    expect(racksForDoLine(r, { ...line, variantKey: 'fabriccode=NOT-ON-ANY-RACK' }, null)).toEqual([]);
  });

  it('an unshipped line drawing plain stock shows the rack its would-take lot was placed on, else nothing (never a guess)', async () => {
    const { sb } = fakeDb({
      warehouse_racks: racks(),
      warehouse_rack_items: [
        { id: 'a', rack_id: 'r2', item_code: 'MATT-K', variant_key: '', source_grn_id: null, source_doc_no: '2990-ST-2612-009', notes: RACK_REASONS.transferIn.placed, qty: 1 },
        { id: 'b', rack_id: 'r1', item_code: 'MATT-K', variant_key: '', source_grn_id: 'grn-7', source_doc_no: null, notes: null, qty: 1 },
      ],
    });
    const r = await resolveDoLineRacks(sb, [{ id: 'l1', item_code: 'MATT-K' }], new Map([['l1', WH_A]]));
    const line = { warehouseId: WH_A, itemCode: 'MATT-K', rackId: null, sourcePos: [] as string[], variantKey: null };
    expect(doLineRackAnswer(r, { ...line, placements: [{ docNo: '2990-ST-2612-009', docId: 'st-9' }] }, null)).toEqual({ racks: ['L1.2'], suggested: false });
    expect(doLineRackAnswer(r, { ...line, placements: [{ docNo: '2990-GRN-2612-007', docId: 'grn-7' }] }, null)).toEqual({ racks: ['L1.1'], suggested: false });
    expect(doLineRackAnswer(r, { ...line, placements: [{ docNo: '2990-ST-2612-099', docId: 'st-99' }] }, null)).toEqual({ racks: [], suggested: false });
  });

  it('goods with no variant: only a rack a stock-in document placed them on, never every rack holding the code', async () => {
    const { sb } = fakeDb({
      warehouse_racks: racks(),
      warehouse_rack_items: [
        { id: 'a', rack_id: 'r2', item_code: 'BF-9', variant_key: '', source_grn_id: null, notes: null, qty: 1 },
        { id: 'b', rack_id: 'r1', item_code: 'BF-9', variant_key: '', source_grn_id: null, source_doc_no: 'HC-SA-2612-002', notes: RACK_REASONS.adjustment.placed, qty: 2 },
      ],
    });
    const r = await resolveDoLineRacks(sb, [{ id: 'l1', item_code: 'BF-9' }], new Map([['l1', WH_A]]));
    expect(racksForDoLine(r, { warehouseId: WH_A, itemCode: 'BF-9', rackId: null, sourcePos: [], variantKey: null, placements: null }, null)).toEqual(['L1.1']);
  });
});

describe('pickRackPlacements: same variant first', () => {
  const rows = [
    { id: 'old-other', rack_id: 'r2', qty: 5, variant_key: 'fabriccode=OTHER', stocked_in_date: '2026-01-01' },
    { id: 'unknown', rack_id: 'r2', qty: 5, variant_key: '', stocked_in_date: '2026-02-01' },
    { id: 'same', rack_id: 'r1', qty: 2, variant_key: SOFA_KEY, stocked_in_date: '2026-03-01' },
  ];
  it('takes the same variant, then rows with no recorded variant, never another variant', () => {
    expect(pickRackPlacements(rows, SOFA_KEY, 4).map((p) => [p.row.id, p.take])).toEqual([['same', 2], ['unknown', 2]]);
  });
  it('never takes another variant: a variant no row holds takes only rows with no recorded variant', () => {
    expect(pickRackPlacements(rows, 'fabriccode=ZZ-9', 6).map((p) => [p.row.id, p.take])).toEqual([['unknown', 5]]);
  });
  it('a blank variant takes only blank rows', () => {
    expect(pickRackPlacements(rows, '', 9).map((p) => [p.row.id, p.take])).toEqual([['unknown', 5]]);
    expect(pickRackPlacements(rows.filter((r) => r.id !== 'unknown'), null, 9)).toEqual([]);
  });
  it('plans nothing when history already matches', () => {
    const w = [{ rack_id: 'r1', item_code: 'A', variant_key: '', product_name: null, qty: 2, warehouse_id: null }];
    expect(planDocRackDelta(w, [{ movement_type: 'STOCK_IN', rack_id: 'r1', item_code: 'A', variant_key: '', quantity: 2, reason: 'p' }], { placed: 'p', removed: 'r' })).toEqual([]);
  });
});

describe('transfer take-off never removes another variant (review of #6222)', () => {
  it('a rack holding only another variant keeps its units', async () => {
    const { sb, tables } = fakeDb({
      warehouse_racks: racks(),
      warehouse_rack_items: [{ id: 'p-other', rack_id: 'r2', item_code: 'SOFA-1', variant_key: 'fabriccode=OTHER', qty: 4, stocked_in_date: '2026-10-01', company_id: CO }],
      warehouse_rack_movements: [],
    });
    const res = await syncDocRackTakeOff(sb, {
      companyId: CO, docNo: 'HC-ST-2612-009', performedBy: 'u', warehouseId: WH_A, outReason: RACK_REASONS.transferOut.out, backReason: RACK_REASONS.transferOut.back,
      wanted: [{ item_code: 'SOFA-1', variant_key: SOFA_KEY, product_name: null, qty: 2, rack_id: null }],
    });
    expect(res).toMatchObject({ removed: 0, error: null });
    expect(tables.warehouse_rack_items).toMatchObject([{ id: 'p-other', qty: 4 }]);
    expect(tables.warehouse_rack_movements).toHaveLength(0);
  });
});

describe('a write-off adjustment takes the units off the racks (review of #6222)', () => {
  const seed = (): Record<string, Row[]> => ({
    warehouse_racks: racks(),
    warehouse_rack_items: [
      { id: 'old', rack_id: 'r2', item_code: 'SOFA-1', variant_key: SOFA_KEY, qty: 2, stocked_in_date: '2026-09-01', company_id: CO },
      { id: 'new', rack_id: 'r1', item_code: 'SOFA-1', variant_key: SOFA_KEY, qty: 3, stocked_in_date: '2026-11-01', company_id: CO },
      { id: 'other', rack_id: 'r2', item_code: 'SOFA-1', variant_key: 'fabriccode=OTHER', qty: 9, stocked_in_date: '2026-01-01', company_id: CO },
    ],
    warehouse_rack_movements: [],
  });
  const args = { companyId: CO, docNo: 'HC-SA-2612-010', performedBy: 'u', warehouseId: WH_A, outReason: RACK_REASONS.adjustmentOut.out, backReason: RACK_REASONS.adjustmentOut.back };
  const qtyOf = (rows: Row[], id: string) => rows.find((r) => r.id === id)?.qty ?? 0;
  const onRack = (rows: Row[], rack: string) => rows.filter((r) => r.rack_id === rack && r.variant_key === SOFA_KEY).reduce((n, r) => n + Number(r.qty), 0);

  it('no rack picked: oldest placement of the same variant first, never another variant; edit and cancel put them back', async () => {
    const { sb, tables } = fakeDb(seed());
    const line = { item_code: 'SOFA-1', variant_key: SOFA_KEY, product_name: null, qty: 3, rack_id: null };
    expect(await syncDocRackTakeOff(sb, { ...args, wanted: [line] })).toMatchObject({ removed: 3, error: null });
    expect(qtyOf(tables.warehouse_rack_items, 'old')).toBe(0);
    expect(qtyOf(tables.warehouse_rack_items, 'new')).toBe(2);
    expect(qtyOf(tables.warehouse_rack_items, 'other')).toBe(9);

    expect(await syncDocRackTakeOff(sb, { ...args, wanted: [line] })).toMatchObject({ removed: 0, placed: 0 });

    await syncDocRackTakeOff(sb, { ...args, wanted: [{ ...line, qty: 1 }] });
    expect(onRack(tables.warehouse_rack_items, 'r2') + onRack(tables.warehouse_rack_items, 'r1')).toBe(4);

    await syncDocRackTakeOff(sb, { ...args, wanted: [] });
    expect(onRack(tables.warehouse_rack_items, 'r2')).toBe(2);
    expect(onRack(tables.warehouse_rack_items, 'r1')).toBe(3);
  });

  it('a picked rack: only that rack is touched', async () => {
    const { sb, tables } = fakeDb(seed());
    const res = await syncDocRackTakeOff(sb, { ...args, wanted: [{ item_code: 'SOFA-1', variant_key: SOFA_KEY, product_name: null, qty: 5, rack_id: 'r1' }] });
    expect(res).toMatchObject({ removed: 3, error: null });
    expect(qtyOf(tables.warehouse_rack_items, 'old')).toBe(2);
    expect(qtyOf(tables.warehouse_rack_items, 'new')).toBe(0);
  });

  it('parseAdjustmentLines keeps the rack of a decrease line', () => {
    const parsed = parseAdjustmentLines([{ itemCode: 'SOFA-1', qty: -2, reasonCode: 'DAMAGE', variantKey: SOFA_KEY, rackId: 'r1' }]);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.lines[0]).toMatchObject({ qty: -2, rack_id: 'r1', variant_key: SOFA_KEY });
  });
});

describe('a failed rack write never double-places on the next sync (review of #6222)', () => {
  const wanted = [{ rack_id: 'r1', item_code: 'A', variant_key: '', product_name: null, qty: 2, warehouse_id: WH_A }];
  const args = { companyId: CO, docNo: 'HC-SA-2612-020', performedBy: 'u', placedReason: RACK_REASONS.adjustment.placed, removedReason: RACK_REASONS.adjustment.removed };

  it('rack row insert fails: the movement is withdrawn, the error comes back, and a retry places once', async () => {
    let broken = true;
    const { sb, tables } = fakeDb({ warehouse_racks: racks(), warehouse_rack_items: [], warehouse_rack_movements: [] },
      (t, op) => (broken && t === 'warehouse_rack_items' && op === 'insert' ? 'disk full' : null));
    const first = await syncDocRacks(sb, { ...args, wanted });
    expect(first.error).toContain('disk full');
    expect(tables.warehouse_rack_items).toHaveLength(0);
    expect(tables.warehouse_rack_movements).toHaveLength(0);

    broken = false;
    expect((await syncDocRacks(sb, { ...args, wanted })).placed).toBe(2);
    expect((await syncDocRacks(sb, { ...args, wanted })).placed).toBe(0);
    expect(tables.warehouse_rack_items).toMatchObject([{ rack_id: 'r1', qty: 2 }]);
  });

  it('movement insert fails: nothing goes on the rack', async () => {
    const { sb, tables } = fakeDb({ warehouse_racks: racks(), warehouse_rack_items: [], warehouse_rack_movements: [] },
      (t, op) => (t === 'warehouse_rack_movements' && op === 'insert' ? 'timeout' : null));
    const res = await syncDocRacks(sb, { ...args, wanted });
    expect(res.error).toContain('timeout');
    expect(tables.warehouse_rack_items).toHaveLength(0);
  });

  it('take-off: a rack row delete fails, the movement is withdrawn, and the retry takes the units once', async () => {
    let broken = true;
    const { sb, tables } = fakeDb({
      warehouse_racks: racks(),
      warehouse_rack_items: [{ id: 'p1', rack_id: 'r1', item_code: 'A', variant_key: '', qty: 2, stocked_in_date: '2026-10-01', company_id: CO }],
      warehouse_rack_movements: [],
    }, (t, op) => (broken && t === 'warehouse_rack_items' && op === 'delete' ? 'lock timeout' : null));
    const take = {
      companyId: CO, docNo: 'HC-ST-2612-021', performedBy: 'u', warehouseId: WH_A, outReason: RACK_REASONS.transferOut.out, backReason: RACK_REASONS.transferOut.back,
      wanted: [{ item_code: 'A', variant_key: '', product_name: null, qty: 2, rack_id: null }],
    };
    expect((await syncDocRackTakeOff(sb, take)).error).toContain('lock timeout');
    expect(tables.warehouse_rack_movements).toHaveLength(0);
    expect(tables.warehouse_rack_items).toHaveLength(1);

    broken = false;
    expect((await syncDocRackTakeOff(sb, take)).removed).toBe(2);
    expect((await syncDocRackTakeOff(sb, take)).removed).toBe(0);
    expect(tables.warehouse_rack_items).toHaveLength(0);
    expect(tables.warehouse_rack_movements).toMatchObject([{ movement_type: 'STOCK_OUT', quantity: 2 }]);
  });
});
