import { describe, expect, test } from 'vitest';
import { toLoanerLinks, withServedSoLine } from './loaner-so-link';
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
