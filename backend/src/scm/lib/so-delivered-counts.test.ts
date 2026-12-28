import { describe, expect, it } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';
import { soDeliverableRemaining, soDeliveredCounts } from './so-deliverable-remaining';
import { boardDeliverableByDoc } from './board-deliverable';

const line = (id: string, doc_no: string, item_code: string, qty: number, extra: Row = {}): Row => ({
  id, doc_no, item_code, item_group: 'ACCESSORY', qty, cancelled: false, line_no: Number(id.replace(/\D/g, '')) || null,
  created_at: '2026-10-01T00:00:00+00:00', description: `Item ${item_code}`, unit_price_sen: 10000, variants: {}, ...extra,
});
const sofa = (id: string, cellIndex: number, x: number): Row =>
  line(id, 'SO-S', `MOD-${id}`, 1, { item_group: 'SOFA', variants: { buildKey: 'b1', cellIndex, x, y: 0, rot: 0 } });

function world(): Record<string, Row[]> {
  const dos = [
    { id: 'do-1', so_doc_no: 'SO-A', status: 'DELIVERED' }, { id: 'do-2', so_doc_no: 'SO-A', status: 'DRAFT' },
    { id: 'do-3', so_doc_no: 'SO-A', status: 'CANCELLED' }, { id: 'do-4', so_doc_no: 'SO-B', status: 'IN_TRANSIT' },
    { id: 'do-5', so_doc_no: 'SO-A', status: 'LOADED' }, { id: 'do-s', so_doc_no: 'SO-S', status: 'DELIVERED' },
  ];
  const drs = [{ id: 'dr-1', status: 'RECEIVED' }, { id: 'dr-2', status: 'CANCELLED' }];
  const doById = new Map(dos.map((d) => [d.id, d]));
  const drById = new Map(drs.map((d) => [d.id, d]));
  const dl = (id: string, delivery_order_id: string, so_item_id: string | null, item_code: string, qty: number): Row =>
    ({ id, delivery_order_id, so_item_id, item_code, qty, parent: doById.has(delivery_order_id) ? { status: doById.get(delivery_order_id)!.status } : null });
  const ri = (id: string, delivery_return_id: string, do_item_id: string, qty_returned: number): Row =>
    ({ id, delivery_return_id, do_item_id, qty_returned, parent: { status: drById.get(delivery_return_id)!.status } });
  return {
    mfg_sales_orders: [
      { doc_no: 'SO-A', debtor_code: 'D1', debtor_name: 'ALICE' }, { doc_no: 'SO-B', debtor_code: 'D2', debtor_name: 'BOB' },
      { doc_no: 'SO-S', debtor_code: 'D3', debtor_name: 'SAM' },
    ],
    mfg_sales_order_items: [
      line('a1', 'SO-A', 'PIL-1', 4), line('a2', 'SO-A', 'PIL-1', 2), line('a3', 'SO-A', 'MAT-1', 3, { item_group: 'MATTRESS' }),
      line('a4', 'SO-A', 'SVC-1', 1, { item_group: 'SERVICE' }), line('a5', 'SO-A', 'MAT-1', 9, { cancelled: true }),
      line('b1', 'SO-B', 'PIL-1', 5), line('b2', 'SO-B', 'MAT-1', 1, { line_no: null }),
      sofa('s1', 2, 60), sofa('s2', 1, 0), sofa('s3', 3, 30), line('s4', 'SO-S', 'PIL-1', 2),
    ],
    delivery_orders: dos,
    delivery_order_items: [
      dl('dl-01', 'do-1', 'a1', 'PIL-1', 2), dl('dl-02', 'do-2', 'a1', 'PIL-1', 1), dl('dl-03', 'do-3', 'a3', 'MAT-1', 3),
      dl('dl-04', 'do-5', 'a3', 'MAT-1', 1), dl('dl-05', 'do-1', 'a3', 'MAT-1', 3), dl('dl-06', 'do-1', null, 'pil-1 ', 3),
      dl('dl-07', 'do-4', 'b1', 'PIL-1', 5), dl('dl-09', 'do-missing', 'a4', 'SVC-1', 1),
      dl('dl-s1', 'do-s', null, 'PIL-1', 1), dl('dl-s2', 'do-s', 's2', 'MOD-s2', 1),
    ],
    delivery_returns: drs,
    delivery_return_items: [
      ri('ri-1', 'dr-1', 'dl-05', 1), ri('ri-2', 'dr-2', 'dl-07', 2), ri('ri-3', 'dr-1', 'dl-06', 1), ri('ri-4', 'dr-1', 'dl-s1', 1),
    ],
  };
}

function recorded() {
  const sb = fakeSb(world());
  const reads: Array<{ table: string; cols: string }> = [];
  return {
    reads,
    sb: {
      ...sb,
      from(table: string) {
        const q = sb.from(table);
        const select = q.select.bind(q);
        q.select = (cols?: string, opts?: unknown) => { reads.push({ table, cols: cols ?? '*' }); return select(cols, opts); };
        return q;
      },
    },
  };
}

const DOCS = ['SO-A', 'SO-B', 'SO-S'];

describe('soDeliveredCounts', () => {
  it('answers the same delivered / returned / remaining as soDeliverableRemaining, in the same order', async () => {
    const full = await soDeliverableRemaining(fakeSb(world()), DOCS);
    const counts = await soDeliveredCounts(fakeSb(world()), DOCS);
    expect([...counts.keys()]).toEqual([...full.keys()]);
    for (const [id, f] of full) {
      expect(counts.get(id)).toEqual({ soItemId: id, docNo: f.docNo, itemCode: f.itemCode, itemGroup: f.itemGroup, qty: f.qty, delivered: f.delivered, returned: f.returned, remaining: f.remaining });
    }
    expect([...full.values()].some((l) => l.returned > 0)).toBe(true);
  });

  it('reads no price, description or debtor column and no order header', async () => {
    const { sb, reads } = recorded();
    await soDeliveredCounts(sb, DOCS);
    const lineReads = reads.filter((r) => r.table === 'mfg_sales_order_items');
    expect(lineReads.length).toBeGreaterThan(0);
    for (const r of lineReads) expect(r.cols).not.toMatch(/unit_price_sen|description|debtor_|custom_specials/);
    expect(reads.some((r) => r.table === 'mfg_sales_orders')).toBe(false);
  });

  it('an empty request reads nothing', async () => {
    const { sb, reads } = recorded();
    expect((await soDeliveredCounts(sb, [])).size).toBe(0);
    expect(reads).toEqual([]);
  });
});

describe('soDeliverableRemaining debtor', () => {
  it('takes debtor code and name from the order header and reads no debtor column on the lines (Supabase egress)', async () => {
    const { sb, reads } = recorded();
    const out = await soDeliverableRemaining(sb, DOCS);
    expect(out.get('a1')).toMatchObject({ debtorCode: 'D1', debtorName: 'ALICE' });
    expect(out.get('b1')).toMatchObject({ debtorCode: 'D2', debtorName: 'BOB' });
    for (const r of reads.filter((x) => x.table === 'mfg_sales_order_items')) expect(r.cols).not.toMatch(/debtor_/);
  });
});

describe('boardDeliverableByDoc', () => {
  it('sums the same delivered / remaining per order as soDeliverableRemaining, from the narrow line read (Supabase egress)', async () => {
    const full = await soDeliverableRemaining(fakeSb(world()), DOCS);
    const delivered = new Map<string, number>();
    const remaining = new Map<string, number>();
    for (const l of full.values()) {
      delivered.set(l.docNo, (delivered.get(l.docNo) ?? 0) + l.delivered);
      remaining.set(l.docNo, (remaining.get(l.docNo) ?? 0) + l.remaining);
    }
    const { sb, reads } = recorded();
    const out = await boardDeliverableByDoc(sb, DOCS);
    expect(out.deliveredByDoc).toEqual(delivered);
    expect(out.remainingByDoc).toEqual(remaining);
    for (const r of reads.filter((x) => x.table === 'mfg_sales_order_items')) expect(r.cols).not.toMatch(/unit_price_sen|description|custom_specials/);
    expect(reads.some((r) => r.table === 'mfg_sales_orders')).toBe(false);
  });
});
