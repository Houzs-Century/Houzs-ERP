import { describe, expect, test } from 'vitest';
import { groupLinkedSoDocNos, linkedSoDocNosByDoc, toLoanerLinks, withServedSoLine } from './loaner-so-link';
import { foldLoanerLinks } from '../routes/document-flow';

const so = new Map([['s1', { id: 's1', doc_no: 'HC-SO-1', item_code: 'BED-A', description: null, qty: 1 }]]);

describe('loaner CN / CO lines linked to the SO line they serve (owner 2026-12-07)', () => {
  test('a CN line and a CO line name their document and the SO', () => {
    const out = toLoanerLinks(
      [{ id: 'n1', consignment_delivery_order_id: 'cn1', item_code: 'BED-X', description: 'Loan bed', qty: 1, so_item_id: 's1' }],
      [{ id: 'o1', doc_no: 'HC-CO-1', item_code: 'BED-X', description: null, qty: 1, so_item_id: 's1' }],
      new Map([['cn1', { do_number: 'HC-CN-1', status: 'DISPATCHED' }]]),
      new Map([['HC-CO-1', { status: 'CONFIRMED' }]]),
      so,
    );
    expect(out.map((l) => [l.kind, l.docNo, l.soDocNo])).toEqual([['cn', 'HC-CN-1', 'HC-SO-1'], ['co', 'HC-CO-1', 'HC-SO-1']]);
  });

  test('an unlinked line, a cancelled CN and an SO line of another company are dropped', () => {
    const out = toLoanerLinks(
      [
        { id: 'n1', consignment_delivery_order_id: 'cn1', item_code: 'A', description: null, qty: 1, so_item_id: null },
        { id: 'n2', consignment_delivery_order_id: 'cn2', item_code: 'A', description: null, qty: 1, so_item_id: 's1' },
        { id: 'n3', consignment_delivery_order_id: 'cn1', item_code: 'A', description: null, qty: 1, so_item_id: 'foreign' },
      ],
      [],
      new Map([['cn1', { do_number: 'HC-CN-1', status: 'DISPATCHED' }], ['cn2', { do_number: 'HC-CN-2', status: 'CANCELLED' }]]),
      new Map(),
      so,
    );
    expect(out).toEqual([]);
  });

  test('a CN made from a Consignment Order line inherits that line\'s SO link', () => {
    const m = new Map([['o1', 's1']]);
    expect(withServedSoLine<{ consignment_so_item_id?: unknown; qty: number }>({ consignment_so_item_id: 'o1', qty: 1 }, m).so_item_id).toBe('s1');
    expect(withServedSoLine<{ consignment_so_item_id?: unknown; qty: number }>({ consignment_so_item_id: 'o2', qty: 1 }, m).so_item_id).toBeNull();
    expect(withServedSoLine<{ consignment_so_item_id?: unknown; qty: number }>({ qty: 1 }, m).so_item_id).toBeNull();
  });

  test('the Relationship Map joins SO -> CN with a loaner edge, once', () => {
    const nodes = new Map([['so:HC-SO-1', { key: 'so:HC-SO-1', type: 'so' as const, id: 'HC-SO-1', label: 'HC-SO-1', status: 'CONFIRMED', isAnchor: true }]]);
    const edges: Parameters<typeof foldLoanerLinks>[1] = [];
    const link = { kind: 'cn' as const, docId: 'cn1', docNo: 'HC-CN-1', docStatus: 'DISPATCHED', lineId: 'n1', itemCode: 'A', description: null, qty: 1, soItemId: 's1', soDocNo: 'HC-SO-1', soItemCode: 'BED-A' };
    foldLoanerLinks(nodes, edges, [link, { ...link, lineId: 'n2' }]);
    expect(nodes.get('cdo:cn1')?.label).toBe('HC-CN-1');
    expect(edges).toEqual([{ from: 'so:HC-SO-1', to: 'cdo:cn1', kind: 'full', linkage: 'loaner' }]);
  });

  test('from a CN anchor the SO it serves is added to the map', () => {
    const nodes = new Map([['cdo:cn1', { key: 'cdo:cn1', type: 'cdo' as const, id: 'cn1', label: 'HC-CN-1', status: 'DISPATCHED', isAnchor: true }]]);
    const edges: Parameters<typeof foldLoanerLinks>[1] = [];
    foldLoanerLinks(nodes, edges, [{ kind: 'cn', docId: 'cn1', docNo: 'HC-CN-1', docStatus: 'DISPATCHED', lineId: 'n1', itemCode: 'A', description: null, qty: 1, soItemId: 's1', soDocNo: 'HC-SO-1', soItemCode: 'BED-A' }]);
    expect(nodes.get('so:HC-SO-1')?.type).toBe('so');
    expect(edges[0]?.linkage).toBe('loaner');
  });
});

type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>) {
  return {
    from: (table: string) => {
      let rows = [...(tables[table] ?? [])];
      const q: Record<string, unknown> = {};
      Object.assign(q, {
        select: () => q,
        eq: (col: string, v: unknown) => { rows = rows.filter((r) => r[col] === v); return q; },
        in: (col: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[col])); return q; },
        order: () => q,
        range: (a: number, b: number) => { rows = rows.slice(a, b + 1); return q; },
        then: (ok: (v: { data: Row[]; error: null }) => unknown) => Promise.resolve(ok({ data: rows, error: null })),
      });
      return q;
    },
  };
}

describe('the list menus know which Sales Order a CN / CO already serves', () => {
  test('each document keeps its distinct SO numbers in line order; an unlinked line adds none', () => {
    const out = groupLinkedSoDocNos(
      [{ doc: 'cn1', so_item_id: 's1' }, { doc: 'cn1', so_item_id: 's2' }, { doc: 'cn1', so_item_id: 's3' }, { doc: 'cn2', so_item_id: null }],
      new Map([['s1', 'SO-1'], ['s2', 'SO-1'], ['s3', 'SO-2']]),
    );
    expect(out.get('cn1')).toEqual(['SO-1', 'SO-2']);
    expect(out.has('cn2')).toBe(false);
  });

  test('reads stay inside the company: a line or SO line of another company is never reported', async () => {
    const db = fakeDb({
      consignment_delivery_order_items: [
        { company_id: 2, id: 'n1', consignment_delivery_order_id: 'cn1', so_item_id: 's1' },
        { company_id: 1, id: 'n2', consignment_delivery_order_id: 'cn1', so_item_id: 's9' },
        { company_id: 2, id: 'n3', consignment_delivery_order_id: 'cn2', so_item_id: 's9' },
      ],
      mfg_sales_order_items: [
        { company_id: 2, id: 's1', doc_no: '2990-SO-2612-010' },
        { company_id: 1, id: 's9', doc_no: 'HC-SO-2612-001' },
      ],
    });
    const res = await linkedSoDocNosByDoc(db, 2, 'cn', ['cn1', 'cn2']);
    expect(res.ok && Object.fromEntries(res.rows)).toEqual({ cn1: ['2990-SO-2612-010'] });
  });

  test('a Consignment Order is keyed by its doc no', async () => {
    const db = fakeDb({
      consignment_sales_order_items: [{ company_id: 2, id: 'o1', doc_no: '2990-CO-2612-001', so_item_id: 's1' }],
      mfg_sales_order_items: [{ company_id: 2, id: 's1', doc_no: '2990-SO-2612-010' }],
    });
    const res = await linkedSoDocNosByDoc(db, 2, 'co', ['2990-CO-2612-001']);
    expect(res.ok && res.rows.get('2990-CO-2612-001')).toEqual(['2990-SO-2612-010']);
  });
});
