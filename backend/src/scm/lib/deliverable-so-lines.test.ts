import { describe, expect, it } from 'vitest';

import { fakeSb, type Row } from './fake-postgrest';
import { DELIVERABLE_SO_LINES_SQL, deliverableSoLinesRest, foldDeliverableSoLines, type DeliverableSqlRows } from './deliverable-so-lines';

const line = (id: string, doc: string, extra: Row): Row => ({
  id, doc_no: doc, item_code: 'X', item_group: 'MATTRESS', description: `d-${id}`, description2: null, uom: 'UNIT', qty: 1,
  unit_price_sen: 100, unit_cost_sen: 50, discount_sen: 0, variants: null, gap_inches: null, divan_height_inches: null,
  divan_price_sen: 0, leg_height_inches: null, leg_price_sen: 0, custom_specials: null, line_suffix: null, special_order_price_sen: 0,
  company_id: 1, stock_status: 'READY', warehouse_id: null, allocated_batch_no: null, cancelled: false, line_no: 1,
  created_at: '2026-01-01T00:00:00Z', ...extra,
});

const items: Row[] = [
  line('a1', 'SO-B', { item_code: 'SOFA-1', item_group: 'SOFA', qty: 3, line_no: 2 }),
  line('a2', 'SO-B', { item_code: 'bed-1 ', item_group: 'BEDFRAME', qty: 2, line_no: 1, stock_status: 'PARTIAL' }),
  line('a3', 'SO-B', { qty: 9, cancelled: true, line_no: 3 }),
  line('a4', 'SO-B', { item_code: 'MAT-1', qty: 2, line_no: null, stock_status: 'WAITING', warehouse_id: 'w-show' }),
  line('b1', 'SO-A', { item_code: 'MAT-1', qty: 4, stock_status: 'WAITING' }),
  line('c1', 'SO-C', { company_id: 2, item_group: 'DINING', item_code: 'TBL', qty: 1, stock_status: 'READY' }),
];
const heads: Row[] = [
  { doc_no: 'SO-A', company_id: 1, debtor_code: 'D1', debtor_name: 'Alpha', ref: 'R-A', customer_so_no: null, processing_date: null },
  { doc_no: 'SO-B', company_id: 1, debtor_code: 'D2', debtor_name: 'Beta', ref: 'R-B', customer_so_no: 'C-B', processing_date: '2026-01-02' },
  { doc_no: 'SO-C', company_id: 2, debtor_code: 'D3', debtor_name: 'Gamma', ref: 'R-C', customer_so_no: null, processing_date: '2026-01-02' },
];
const dos: Row[] = [
  { id: 'dB1', so_doc_no: 'SO-B', status: 'DELIVERED' },
  { id: 'dB2', so_doc_no: 'SO-B', status: 'DRAFT' },
  { id: 'dA1', so_doc_no: 'SO-A', status: 'DELIVERED' },
];
const doItems: Row[] = [
  { id: 'l1', delivery_order_id: 'dB1', so_item_id: 'a1', item_code: 'SOFA-1', qty: 2 },
  { id: 'l2', delivery_order_id: 'dB2', so_item_id: 'a1', item_code: 'SOFA-1', qty: 1 },
  { id: 'l3', delivery_order_id: 'dB1', so_item_id: null, item_code: 'BED-1', qty: 1 },
  { id: 'l4', delivery_order_id: 'dA1', so_item_id: null, item_code: 'MAT-1', qty: 1 },
];
const returns: Row[] = [
  { id: 'r1', do_item_id: 'l1', delivery_return_id: 'R1', qty_returned: 1 },
  { id: 'r2', do_item_id: 'l3', delivery_return_id: 'R2', qty_returned: 1 },
];
const drStatus: Record<string, string> = { R1: 'RECEIVED', R2: 'CANCELLED' };
const pos: Row[] = [{ id: 'po1', po_number: 'PO-1', company_id: 1 }, { id: 'po2', po_number: 'PO-2', company_id: 2 }];
const poItems: Row[] = [
  { id: 'pi1', purchase_order_id: 'po1', so_item_id: 'a1', received_qty: 3, company_id: 1 },
  { id: 'pi2', purchase_order_id: 'po1', so_item_id: 'a2', received_qty: 0, company_id: 1 },
  { id: 'pi3', purchase_order_id: 'po2', so_item_id: 'c1', received_qty: 1, company_id: 2 },
];
const warehouses: Row[] = [{ id: 'w-show', code: 'SHOW', name: 'Showroom', type: 'showroom' }, { id: 'w-main', code: 'MAIN', name: 'Main', type: 'main' }];

const ctx = (companyId: number | undefined, allowed: number[] | undefined) =>
  ({ get: (k: string) => (k === 'companyId' ? companyId : k === 'allowedCompanyIds' ? allowed : undefined) });

const doStatus = new Map(dos.map((d) => [d.id, d.status]));
const s = (v: unknown): string => String(v);

function sqlRows(docs: string[], active: number | null, allowed: number[] | undefined): DeliverableSqlRows {
  const inDocs = (d: unknown) => docs.includes(s(d));
  const live = items.filter((i) => inDocs(i.doc_no) && !i.cancelled);
  const inActive = (co: unknown) => active == null || co === active;
  const dosIn = dos.filter((d) => inDocs(d.so_doc_no));
  const unlinked = doItems.filter((l) => l.so_item_id == null && dosIn.some((d) => d.id === l.delivery_order_id));
  const linked = doItems.filter((l) => live.some((i) => i.id === l.so_item_id));
  return {
    items: live.map((i) => ({ ...i, in_active: inActive(i.company_id) })) as unknown as DeliverableSqlRows['items'],
    linked: linked.map((l) => ({ id: s(l.id), so_item_id: s(l.so_item_id), qty: Number(l.qty), parent_status: s(doStatus.get(l.delivery_order_id)), has_parent: true })),
    dos: dosIn.map((d) => ({ id: s(d.id), so_doc_no: s(d.so_doc_no), status: s(d.status) })),
    unlinked: unlinked.map((l) => ({ id: s(l.id), delivery_order_id: s(l.delivery_order_id), item_code: s(l.item_code), qty: Number(l.qty) })),
    rets: returns.filter((r) => [...linked, ...unlinked].some((l) => l.id === r.do_item_id))
      .map((r) => ({ do_item_id: s(r.do_item_id), qty_returned: Number(r.qty_returned), parent_status: drStatus[s(r.delivery_return_id)] ?? null, has_parent: true })),
    heads: heads.filter((h) => inDocs(h.doc_no)).map((h) => ({
      doc_no: s(h.doc_no), debtor_code: h.debtor_code as string | null, debtor_name: h.debtor_name as string | null,
      ref: h.ref as string | null, customer_so_no: h.customer_so_no as string | null, processing_date: h.processing_date as string | null,
      in_active: inActive(h.company_id), in_allowed: allowed === undefined || allowed.includes(Number(h.company_id)),
    })),
    own_po: poItems.flatMap((p) => {
      const it = live.find((i) => i.id === p.so_item_id);
      const po = pos.find((o) => o.id === p.purchase_order_id);
      if (!it || !po || Number(p.received_qty) <= 0 || !inActive(it.company_id)) return [];
      if (!['READY', 'PARTIAL'].includes(s(it.stock_status)) || p.company_id !== (it.company_id ?? active)) return [];
      return [{ id: s(p.id), so_item_id: s(p.so_item_id), po_number: s(po.po_number) }];
    }),
    warehouses,
  };
}

const restSb = () => fakeSb({
  mfg_sales_order_items: items,
  mfg_sales_orders: heads,
  delivery_orders: dos,
  delivery_order_items: doItems.map((l) => ({ ...l, parent: { status: doStatus.get(l.delivery_order_id) } })),
  delivery_return_items: returns.map((r) => ({ ...r, parent: { status: drStatus[s(r.delivery_return_id)] } })),
  purchase_orders: pos,
  purchase_order_items: poItems,
  warehouses,
});

describe('foldDeliverableSoLines = deliverableSoLinesRest', () => {
  const docs = ['SO-C', 'SO-B', 'SO-A'];
  for (const [label, active, allowed] of [
    ['active company 1, allowed 1', 1, [1]],
    ['active company 2, allowed 1 and 2', 2, [1, 2]],
    ['no company context', undefined, undefined],
    ['allowed nothing', 1, []],
  ] as Array<[string, number | undefined, number[] | undefined]>) {
    it(label, async () => {
      const rest = await deliverableSoLinesRest(restSb(), ctx(active, allowed), docs);
      const folded = foldDeliverableSoLines(docs, active ?? null, sqlRows(docs, active ?? null, allowed));
      expect(folded).toEqual(rest);
      expect(rest.length).toBeGreaterThan(0);
    });
  }

  it('covers remaining, returns, unlinked lines, not-ready, binding and refs', async () => {
    const rows = await deliverableSoLinesRest(restSb(), ctx(1, [1]), docs);
    const byId = new Map(rows.map((r) => [r.soItemId, r]));
    expect(byId.get('a1')).toMatchObject({ delivered: 2, returned: 1, remaining: 2, soRef: 'R-B', soCustomerSoNo: 'C-B', bindingKind: 'po', bindingRef: 'PO-1' });
    expect(byId.get('a2')).toMatchObject({ delivered: 1, returned: 0, remaining: 1 });
    expect(byId.get('a4')?.notReady?.reason).toMatch(/Showroom|SHOW/);
    expect(byId.get('b1')).toMatchObject({ remaining: 3, notReady: expect.objectContaining({ reason: expect.stringMatching(/processing date/) }) });
    expect(byId.get('c1')).toMatchObject({ soRef: null, notReady: null, bindingKind: null });
    expect(rows.map((r) => r.soItemId).sort()).toEqual(['a1', 'a2', 'a4', 'b1', 'c1']);
  });

  it('every JSON placeholder is funnelled through ::text', () => {
    expect(DELIVERABLE_SO_LINES_SQL).toMatch(/\$1::text::jsonb/);
    expect(DELIVERABLE_SO_LINES_SQL).not.toMatch(/\$\d::jsonb/);
    expect(DELIVERABLE_SO_LINES_SQL).not.toMatch(/\$\d::bigint/);
  });
});
