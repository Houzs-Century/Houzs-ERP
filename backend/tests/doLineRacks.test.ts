// BUG-102 (Sim, 2026-10-10): HC-DO-2610-156 printed six racks (L10.1, L4.1,
// L5.1, L5.2, L6.1, L9.2) on both JAGER-(Q) lines although neither line's PO
// was received onto a rack. The RACK column now names only the racks the line's
// own source PO was received onto by its GRN; a GRN without a rack prints a dash.
import { describe, expect, test } from 'vitest';
import { canonicalVariantKey } from '../src/scm/shared';
import { resolveDoLineRacks, racksForDoLine, shippedFromRacks, doLineRackAnswer } from '../src/scm/lib/do-line-racks';

type Row = Record<string, unknown>;

function fakeSb(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let win: [number, number] | null = null;
      const q = {
        select: () => q,
        in: (col: string, vals: unknown[]) => { filters.push((r) => vals.includes(r[col])); return q; },
        order: () => q,
        range: (from: number, to: number) => { win = [from, to]; return q; },
        then: (resolve: (v: { data: Row[]; error: null }) => unknown) => {
          const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
          return resolve({ data: win ? rows.slice(win[0], win[1] + 1) : rows, error: null });
        },
      };
      return q;
    },
  };
}

const CODE = 'JAGER-(Q)';
const tables: Record<string, Row[]> = {
  warehouse_racks: [
    { id: 'r-l4', rack: 'L4.1', warehouse_id: 'wh-1' },
    { id: 'r-l5', rack: 'L5.1', warehouse_id: 'wh-1' },
    { id: 'r-l6', rack: 'L6.1', warehouse_id: 'wh-1' },
    { id: 'r-l9', rack: 'L9.2', warehouse_id: 'wh-1' },
    { id: 'r-x1', rack: 'X1.1', warehouse_id: 'wh-2' },
  ],
  warehouse_rack_items: [
    { rack_id: 'r-l4', item_code: CODE, source_grn_id: 'grn-a' },
    { rack_id: 'r-l5', item_code: CODE, source_grn_id: 'grn-other' },
    { rack_id: 'r-l6', item_code: CODE, source_grn_id: 'grn-multi' },
    { rack_id: 'r-l9', item_code: CODE, source_grn_id: null },
    { rack_id: 'r-x1', item_code: CODE, source_grn_id: 'grn-a' },
  ],
  grn_items: [
    { grn_id: 'grn-a', item_code: CODE, rack_id: 'r-l4', purchase_order_item_id: 'poi-a' },
    { grn_id: 'grn-a', item_code: CODE, rack_id: 'r-x1', purchase_order_item_id: 'poi-a' },
    { grn_id: 'grn-b', item_code: CODE, rack_id: null, purchase_order_item_id: 'poi-b' },
    { grn_id: 'grn-other', item_code: CODE, rack_id: 'r-l5', purchase_order_item_id: 'poi-other' },
    { grn_id: 'grn-multi', item_code: CODE, rack_id: 'r-l6', purchase_order_item_id: null },
  ],
  grns: [
    { id: 'grn-a', purchase_order_id: 'po-a' },
    { id: 'grn-b', purchase_order_id: 'po-b' },
    { id: 'grn-other', purchase_order_id: 'po-other' },
    { id: 'grn-multi', purchase_order_id: 'po-c' },
  ],
  purchase_order_items: [
    { id: 'poi-a', purchase_order_id: 'po-a' },
    { id: 'poi-b', purchase_order_id: 'po-b' },
    { id: 'poi-other', purchase_order_id: 'po-other' },
  ],
  purchase_orders: [
    { id: 'po-a', po_number: 'HC-PO-2609-013' },
    { id: 'po-b', po_number: 'HC-PO-010015' },
    { id: 'po-other', po_number: 'HC-PO-2608-001' },
    { id: 'po-c', po_number: 'HC-PO-2607-044' },
  ],
};

async function racksFor(sourcePos: string[], rackId: string | null = null) {
  const items = [{ id: 'l1', item_code: CODE }];
  const r = await resolveDoLineRacks(fakeSb(tables), items, new Map([['l1', 'wh-1']]));
  return racksForDoLine(r, { warehouseId: 'wh-1', itemCode: CODE, rackId, sourcePos }, null);
}

describe('DO line RACK column follows the source PO', () => {
  test("a line shows only the rack its own PO's GRN placed it on", async () => {
    expect(await racksFor(['HC-PO-2609-013'])).toEqual(['L4.1']);
  });

  test('a PO whose GRN recorded no rack shows nothing, not every rack holding the code', async () => {
    expect(await racksFor(['HC-PO-010015'])).toEqual([]);
  });

  test('a line with no source PO shows nothing', async () => {
    expect(await racksFor([])).toEqual([]);
  });

  test('a GRN line without a PO item link falls back to the GRN header PO', async () => {
    expect(await racksFor(['HC-PO-2607-044'])).toEqual(['L6.1']);
  });

  test('a line shipped from two POs lists both racks', async () => {
    expect(await racksFor(['HC-PO-2609-013', 'HC-PO-2608-001'])).toEqual(['L4.1', 'L5.1']);
  });

  test("the operator's picked rack wins", async () => {
    expect(await racksFor(['HC-PO-2609-013'], 'r-l9')).toEqual(['L9.2']);
  });
});

describe('after the DO took the goods off their rack (owner 2026-11-10, 2990-DO-2611-016)', () => {
  const empty = { byPo: new Map<string, string[]>(), labelById: new Map<string, string>() };
  test('the rack the goods left is shown once the placement is gone', () => {
    const left = shippedFromRacks([{ item_code: 'CODY-(K)', rack_label: 'Rack L8.2' }, { item_code: 'SVC-DELIVERY', rack_label: null }]);
    expect(racksForDoLine(empty, { warehouseId: 'wh-1', itemCode: 'CODY-(K)', rackId: null, sourcePos: ['2990-PO-2610-028'] }, left)).toEqual(['Rack L8.2']);
  });
  test('two racks the same line left are both named, once each', () => {
    const left = shippedFromRacks([{ item_code: 'X', rack_label: 'B2' }, { item_code: 'X', rack_label: 'A1' }, { item_code: 'X', rack_label: 'A1' }]);
    expect(left.get('X')).toEqual(['A1', 'B2']);
  });
  test('an explicit pick still wins; no stock-out keeps the receipt answer', () => {
    const r = { byPo: new Map([['wh-1::X::PO-1', ['R1']]]), labelById: new Map([['rk', 'PICKED']]) };
    expect(racksForDoLine(r, { warehouseId: 'wh-1', itemCode: 'X', rackId: 'rk', sourcePos: ['PO-1'] }, new Map([['X', ['L1']]]))).toEqual(['PICKED']);
    expect(racksForDoLine(r, { warehouseId: 'wh-1', itemCode: 'X', rackId: null, sourcePos: ['PO-1'] }, null)).toEqual(['R1']);
  });
});

// Review of #6222: with no PO trace the DO printed EVERY rack holding the
// item+variant, so a stale rack row put racks on the paper that the goods were
// not on. It now names ONE rack, the oldest non-GRN placement of the same
// variant, and marks it suggested.
describe('no PO trace: one suggested rack, never a list', () => {
  const held = (id: string, rack: string, variantKey: string, placedOn: string, byDocument = true) =>
    ({ id, rack, variantKey: canonicalVariantKey(variantKey), byDocument, placedOn });
  const r = {
    byPo: new Map<string, string[]>(),
    labelById: new Map<string, string>(),
    holding: new Map([['wh-1::SOFA', [
      held('c', 'L9.1', 'fabriccode=PC-151', '2026-11-20'),
      held('a', 'L2.1', 'fabriccode=PC-151', '2026-10-01'),
      held('b', 'L5.1', 'fabriccode=PC-151', '2026-10-15'),
      held('z', 'L1.1', 'fabriccode=OTHER', '2026-01-01'),
      held('n', 'L3.1', '', '2026-01-01', false),
    ]]]),
  };
  const line = { warehouseId: 'wh-1', itemCode: 'SOFA', rackId: null, sourcePos: [] as string[] };

  test('three racks hold the variant: only the oldest placement is named, marked suggested', () => {
    expect(doLineRackAnswer(r, { ...line, variantKey: 'fabriccode=PC-151' }, null)).toEqual({ racks: ['L2.1'], suggested: true });
  });

  test('another variant is never suggested; nothing of the variant = no rack', () => {
    expect(doLineRackAnswer(r, { ...line, variantKey: 'fabriccode=NONE' }, null)).toEqual({ racks: [], suggested: false });
  });

  test('a blank variant counts only rows a stock-in document placed (BUG-102)', () => {
    expect(doLineRackAnswer(r, { ...line, variantKey: '' }, null)).toEqual({ racks: [], suggested: false });
  });

  test('a traced or picked rack is not a suggestion', () => {
    const traced = { ...r, byPo: new Map([['wh-1::SOFA::PO-1', ['L7.1']]]), labelById: new Map([['rk', 'PICKED']]) };
    expect(doLineRackAnswer(traced, { ...line, variantKey: 'fabriccode=PC-151', sourcePos: ['PO-1'] }, null)).toEqual({ racks: ['L7.1'], suggested: false });
    expect(doLineRackAnswer(traced, { ...line, variantKey: 'fabriccode=PC-151', rackId: 'rk' }, null)).toEqual({ racks: ['PICKED'], suggested: false });
    expect(doLineRackAnswer(r, { ...line, variantKey: 'fabriccode=PC-151' }, new Map([['SOFA', ['L8.2']]]))).toEqual({ racks: ['L8.2'], suggested: false });
  });

  test('read from the rack ledger: the oldest stocked_in_date wins', async () => {
    const sb = fakeSb({
      warehouse_racks: [{ id: 'r-a', rack: 'A1', warehouse_id: 'wh-1' }, { id: 'r-b', rack: 'B1', warehouse_id: 'wh-1' }],
      warehouse_rack_items: [
        { id: 'i2', rack_id: 'r-b', item_code: 'SOFA', variant_key: 'fabriccode=PC-151', source_grn_id: null, notes: null, stocked_in_date: '2026-11-02' },
        { id: 'i1', rack_id: 'r-a', item_code: 'SOFA', variant_key: 'fabriccode=PC-151', source_grn_id: null, notes: null, stocked_in_date: '2026-10-02' },
      ],
    });
    const got = await resolveDoLineRacks(sb, [{ id: 'l1', item_code: 'SOFA' }], new Map([['l1', 'wh-1']]));
    expect(doLineRackAnswer(got, { ...line, variantKey: 'fabriccode=PC-151' }, null)).toEqual({ racks: ['A1'], suggested: true });
  });
});
