/* Owner 2026-12-02, question 3, option A: a PO bought for a cancelled Houzs line
   that has not arrived moves to the next order that can use it (earliest
   delivery, same item + spec + warehouse, no PO of its own; a sofa only as a
   whole set). No match leaves it alone: free stock on receipt. 2990 untouched. */
import { describe, expect, test } from 'vitest';
import {
  planPoRelinks, relinkAuditNote, relinkCandidateOf, relinkGiveBack, relinkIsSofa, relinkKey, relinkOpenPoOfCancelledLines, relinkSourcesOf,
  type RelinkCandidate, type RelinkPoRow, type RelinkSource,
} from '../src/scm/lib/relink-cancelled-po';
import { planBackfillRelinks } from '../scripts/lib/cancelled-po-relink-plan.mjs';

type Row = Record<string, any>;

function fakeSb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const preds: Array<(r: Row) => boolean> = [];
    let patch: Row | null = null;
    let insert: Row | null = null;
    const run = () => {
      if (insert) { (tables[table] ??= []).push(insert); return { data: [insert], error: null }; }
      const hit = (tables[table] ?? []).filter((r) => preds.every((p) => p(r)));
      if (patch) for (const r of hit) Object.assign(r, patch);
      return { data: hit, error: null };
    };
    const q: any = {
      select: () => q, order: () => q, range: () => q,
      update: (p: Row) => { patch = p; return q; },
      insert: (r: Row) => { insert = r; return q; },
      eq: (c: string, v: unknown) => { preds.push((r) => String(r[c]) === String(v)); return q; },
      in: (c: string, vs: unknown[]) => { const s = new Set(vs.map(String)); preds.push((r) => s.has(String(r[c]))); return q; },
      not: (c: string, op: string, v: unknown) => { if (op === 'is' && v === null) preds.push((r) => r[c] != null); return q; },
      gt: (c: string, v: number) => { preds.push((r) => Number(r[c]) > v); return q; },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  };
  return { from, tables };
}

const RED = { fabricCode: 'RED' };
const src = (ref: string, over: Partial<RelinkSource> = {}): RelinkSource => ({
  ref, kind: 'line', poItemId: ref, poId: 'po1', poNumber: 'HC-PO-1', qty: 1, fromSoItemId: 'dead', fromDocNo: 'SO-DEAD',
  key: 'BF|RED|W1', sofa: false, ...over,
});
const cand = (id: string, over: Partial<RelinkCandidate> = {}): RelinkCandidate => ({
  id, docNo: `SO-${id}`, key: 'BF|RED|W1', need: 1, deliveryDate: '2026-12-10', hasPo: false, sofa: false, setKey: '', ...over,
});

describe('planPoRelinks', () => {
  test('moves to the earliest-delivery line that matches and has no PO', () => {
    const moves = planPoRelinks([src('p')], [cand('late', { deliveryDate: '2026-12-20' }), cand('early', { deliveryDate: '2026-12-05' }), cand('has-po', { deliveryDate: '2026-12-01', hasPo: true })]);
    expect(moves.map((m) => m.toSoItemId)).toEqual(['early']);
  });

  test('prefers a line that needs the whole PO qty; otherwise the earliest', () => {
    expect(planPoRelinks([src('p', { qty: 3 })], [cand('a', { need: 1, deliveryDate: '2026-12-01' }), cand('b', { need: 3 })])[0]!.toSoItemId).toBe('b');
    expect(planPoRelinks([src('p', { qty: 3 })], [cand('a', { need: 1 })])[0]!.toSoItemId).toBe('a');
  });

  test('another spec, warehouse or a fully delivered line never matches; a line serves one PO line', () => {
    expect(planPoRelinks([src('p')], [cand('x', { key: 'BF|BLUE|W1' }), cand('y', { key: 'BF|RED|W2' }), cand('z', { need: 0 })])).toEqual([]);
    expect(planPoRelinks([src('p1'), src('p2')], [cand('only')]).length).toBe(1);
  });

  test('a sofa moves only as a whole set onto a set it covers exactly', () => {
    const set = [src('s1', { sofa: true, key: 'SOFA-2A|RED|W1' }), src('s2', { sofa: true, key: 'SOFA-L|RED|W1' })];
    const whole = [cand('w1', { sofa: true, key: 'SOFA-2A|RED|W1', setKey: 'SO-W|SOFA' }), cand('w2', { sofa: true, key: 'SOFA-L|RED|W1', setKey: 'SO-W|SOFA' })];
    expect(planPoRelinks(set, whole).map((m) => m.toSoItemId).sort()).toEqual(['w1', 'w2']);
    const bigger = [...whole, cand('w3', { sofa: true, key: 'SOFA-1A|RED|W1', setKey: 'SO-W|SOFA' })];
    expect(planPoRelinks(set, bigger)).toEqual([]);
    expect(planPoRelinks(set, [whole[0]!])).toEqual([]);
    expect(planPoRelinks(set, [whole[0]!, { ...whole[1]!, hasPo: true }])).toEqual([]);
  });
});

describe('relinkKey', () => {
  test('a blank variant or no warehouse matches nothing', () => {
    expect(relinkKey('BF', 'BEDFRAME', {}, 'W1')).toBeNull();
    expect(relinkKey('BF', 'BEDFRAME', RED, null)).toBeNull();
  });
});

const poRow = (ref: string, over: Partial<RelinkPoRow> = {}): RelinkPoRow => ({
  ref, kind: 'line', poItemId: ref, poId: 'po1', poNumber: 'HC-PO-1', qty: 1, fromSoItemId: `dead-${ref}`, fromDocNo: 'SO-DEAD',
  poStatus: 'SUBMITTED', purchaseLocationId: null, receivedQty: 0, itemCode: 'BF', itemGroup: 'BEDFRAME', variants: RED, warehouseId: 'W1', ...over,
});
const sofaOf = (_code: string | null, group: string | null) => relinkIsSofa(null, group);

describe('relinkSourcesOf', () => {
  test('an un-arrived line on an open PO moves; received, closed or blank ones say why not', () => {
    const { sources, skipped } = relinkSourcesOf([
      poRow('ok'), poRow('got', { receivedQty: 1 }), poRow('closed', { poStatus: 'RECEIVED' }), poRow('draft', { poStatus: 'DRAFT' }),
      poRow('blank', { variants: {} }), poRow('nowh', { warehouseId: null }), poRow('pl', { warehouseId: null, purchaseLocationId: 'W1' }),
    ], sofaOf);
    expect(sources.map((s) => s.ref).sort()).toEqual(['ok', 'pl']);
    expect(Object.fromEntries(skipped.map((k) => [k.row.ref, k.reason]))).toEqual({
      got: 'partly-received', closed: 'po-not-open', draft: 'po-not-open', blank: 'blank-variant', nowh: 'blank-variant',
    });
  });

  test('one held-back part of a cancelled sofa set holds back the whole set', () => {
    const sofa = { itemGroup: 'SOFA', fromDocNo: 'SO-S' };
    const { sources, skipped } = relinkSourcesOf([
      poRow('a', { ...sofa, itemCode: 'ALBA-2A' }), poRow('b', { ...sofa, itemCode: 'ALBA-L', receivedQty: 1 }),
      poRow('c', { ...sofa, itemCode: 'ALBA-1A', fromDocNo: 'SO-T' }),
    ], sofaOf);
    expect(sources.map((s) => s.ref)).toEqual(['c']);
    expect(skipped.map((k) => `${k.row.ref}:${k.reason}`).sort()).toEqual(['a:sofa-set-incomplete', 'b:partly-received']);
  });
});

describe('relinkCandidateOf / relinkIsSofa / relinkAuditNote', () => {
  test('warehouse falls back to the order, need nets delivered DOs, delivery date is the amended one', () => {
    const masters = { warehouses: [{ id: 'W1', code: 'KL', name: 'Kuala Lumpur' }], stateMappings: [] };
    const c = relinkCandidateOf({
      id: 'l1', doc_no: 'SO-1', item_code: 'BF', item_group: 'BEDFRAME', variants: RED, qty: 3, warehouse_id: null,
      so: { customer_delivery_date: '2026-12-20', amended_delivery_date: '2026-12-08', customer_state: null, sales_location: 'Kuala Lumpur' },
      dos: [{ qty: 1, do: { status: 'DELIVERED' } }],
    }, masters, false, false);
    expect(c.key).toBe(relinkKey('BF', 'BEDFRAME', RED, 'W1'));
    expect(c.need).toBe(2);
    expect(c.deliveryDate).toBe('2026-12-08');
    expect(c.setKey).toBe('');
  });

  test('sofa by master category or by group; the note names both orders', () => {
    expect(relinkIsSofa('sofa', null)).toBe(true);
    expect(relinkIsSofa(null, 'Sofa Set')).toBe(true);
    expect(relinkIsSofa('BEDFRAME', 'BEDFRAME')).toBe(false);
    expect(relinkAuditNote('SO-A', 2, 'SO-B')).toBe('Sales Order SO-A was cancelled; 2 unit(s) of this PO not yet received now serve Sales Order SO-B.');
  });
});

describe('relinkGiveBack', () => {
  test('a line now holding another PO too goes back, a sofa set as a whole', () => {
    const landed = [
      { source: src('p'), toSoItemId: 'n1', toDocNo: 'SO-1' },
      { source: src('s1', { sofa: true, key: 'SOFA-2A|RED|W1' }), toSoItemId: 'n2', toDocNo: 'SO-2' },
      { source: src('s2', { sofa: true, key: 'SOFA-L|RED|W1' }), toSoItemId: 'n3', toDocNo: 'SO-2' },
    ];
    const { kept, back } = relinkGiveBack(landed, new Map([['n1', 1], ['n2', 2], ['n3', 1]]));
    expect(kept.map((m) => m.source.ref)).toEqual(['p']);
    expect(back.map((m) => m.source.ref)).toEqual(['s1', 's2']);
  });
});

describe('planBackfillRelinks', () => {
  test('the earlier cancel picks first, one PO line per live line, no cancel time goes last', () => {
    const sources = [src('none', { fromDocNo: 'SO-A' }), src('late', { fromDocNo: 'SO-B' }), src('early', { fromDocNo: 'SO-C' })];
    const candidates = [cand('first', { deliveryDate: '2026-12-05' }), cand('second', { deliveryDate: '2026-12-09' })];
    const moves = planBackfillRelinks(sources, candidates, new Map([['SO-B', '2026-11-20 09:00'], ['SO-C', '2026-11-01 09:00']]));
    expect(moves.map((m) => `${m.source.ref}>${m.toSoItemId}`)).toEqual(['early>first', 'late>second']);
    expect(candidates.map((c) => c.hasPo)).toEqual([false, false]);
  });
});

const soHead = (status: string, date: string) => ({ status, customer_delivery_date: date, amended_delivery_date: null, customer_state: null, sales_location: null });
const world = (over: { received?: number; poStatus?: string; candWh?: string } = {}) => fakeSb({
  purchase_order_items: [
    { id: 'poi-1', company_id: 1, so_item_id: 'dead-1', item_code: 'BF', item_group: 'BEDFRAME', variants: RED, qty: 1, received_qty: over.received ?? 0, warehouse_id: 'W1',
      po: { id: 'po-1', po_number: 'HC-PO-1', status: over.poStatus ?? 'SUBMITTED', purchase_location_id: 'W1' } },
  ],
  purchase_order_item_allocations: [],
  mfg_sales_order_items: [
    { id: 'dead-1', company_id: 1, doc_no: 'SO-DEAD', item_code: 'BF', item_group: 'BEDFRAME', variants: RED, qty: 1, warehouse_id: 'W1', cancelled: true, so: soHead('CANCELLED', '2026-12-01'), dos: [] },
    { id: 'next-1', company_id: 1, doc_no: 'SO-NEXT', item_code: 'BF', item_group: 'BEDFRAME', variants: RED, qty: 1, warehouse_id: over.candWh ?? 'W1', cancelled: false, so: soHead('CONFIRMED', '2026-12-08'), dos: [] },
  ],
  warehouses: [{ id: 'W1', company_id: 1, code: 'W1', name: 'W1' }],
  state_warehouse_mappings: [],
  mfg_products: [{ code: 'BF', company_id: 1, category: 'BEDFRAME' }],
  entity_audit_log: [],
});

describe('relinkOpenPoOfCancelledLines', () => {
  test('an un-arrived PO line moves to the next order and the PO history says so', async () => {
    const sb = world();
    const moves = await relinkOpenPoOfCancelledLines(sb, 1, ['dead-1'], null);
    expect(moves.map((m) => m.toDocNo)).toEqual(['SO-NEXT']);
    expect(sb.tables.purchase_order_items[0]!.so_item_id).toBe('next-1');
    expect(sb.tables.entity_audit_log.length).toBe(1);
    expect(String(sb.tables.entity_audit_log[0]!.note)).toContain('SO-NEXT');
  });

  test('a received, draft or cancelled PO does not move', async () => {
    for (const over of [{ received: 1 }, { poStatus: 'DRAFT' }, { poStatus: 'CANCELLED' }]) {
      const sb = world(over);
      expect(await relinkOpenPoOfCancelledLines(sb, 1, ['dead-1'], null)).toEqual([]);
      expect(sb.tables.purchase_order_items[0]!.so_item_id).toBe('dead-1');
    }
  });

  test('no matching order (another warehouse) leaves the PO alone', async () => {
    const sb = world({ candWh: 'W9' });
    expect(await relinkOpenPoOfCancelledLines(sb, 1, ['dead-1'], null)).toEqual([]);
    expect(sb.tables.purchase_order_items[0]!.so_item_id).toBe('dead-1');
  });

  test('2990 (company 2) is never touched', async () => {
    const sb = world();
    expect(await relinkOpenPoOfCancelledLines(sb, 2, ['dead-1'], null)).toEqual([]);
    expect(sb.tables.purchase_order_items[0]!.so_item_id).toBe('dead-1');
  });

  test('a consolidated PO line moves its slice, not the line', async () => {
    const sb = world();
    const poi = sb.tables.purchase_order_items[0]!;
    poi.so_item_id = null;
    sb.tables.purchase_order_item_allocations.push({ id: 'sl-1', company_id: 1, purchase_order_item_id: 'poi-1', qty: 1, seq: 1, so_item_id: 'dead-1' });
    const moves = await relinkOpenPoOfCancelledLines(sb, 1, ['dead-1'], null);
    expect(moves.map((m) => m.source.kind)).toEqual(['slice']);
    expect(sb.tables.purchase_order_item_allocations[0]!.so_item_id).toBe('next-1');
    expect(poi.so_item_id).toBeNull();
  });

  test('two orders cancelled at the same time never leave two POs on one line', async () => {
    const sb = world();
    sb.tables.purchase_order_items.push({ ...sb.tables.purchase_order_items[0]!, id: 'poi-2', so_item_id: 'dead-2', po: { id: 'po-2', po_number: 'HC-PO-2', status: 'SUBMITTED', purchase_location_id: 'W1' } });
    sb.tables.mfg_sales_order_items.push({ ...sb.tables.mfg_sales_order_items[0]!, id: 'dead-2', doc_no: 'SO-DEAD2' });
    await Promise.all([relinkOpenPoOfCancelledLines(sb, 1, ['dead-1'], null), relinkOpenPoOfCancelledLines(sb, 1, ['dead-2'], null)]);
    expect(sb.tables.purchase_order_items.filter((r) => r.so_item_id === 'next-1').length).toBeLessThanOrEqual(1);
    expect(sb.tables.entity_audit_log.length).toBe(sb.tables.purchase_order_items.filter((r) => r.so_item_id === 'next-1').length);
  });
});
