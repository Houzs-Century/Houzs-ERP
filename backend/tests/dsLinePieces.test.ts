// A READY line of qty N on N one-piece DS lots stands on every one of them, not only the first it carries
// (staging HC-SO-2610-420 / -421, DIVAN ONLY-(K) on HC-DS403..406).
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { dsPiecesOfLines, loadDsLinePieces, withDsPieces, type DsPieceLine } from '../src/scm/lib/ds-line-pieces';
import { dsLineClaims } from '../src/scm/lib/ds-held-goods';
import { deadStock } from '../src/scm/routes/dead-stock';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';

const line = (o: Partial<DsPieceLine> & { id: string }): DsPieceLine => ({ docNo: o.id, deliveryDate: null, need: 1, pinned: null, hand: [], ...o });

describe('dsPiecesOfLines', () => {
  test('two qty-2 lines on 4 one-piece DS lots: 403+404 / 405+406, none left free', () => {
    const out = dsPiecesOfLines(
      [line({ id: '420', docNo: 'HC-SO-2610-420', deliveryDate: '2026-12-20', need: 2, pinned: 'HC-DS403' }),
        line({ id: '421', docNo: 'HC-SO-2610-421', deliveryDate: '2026-12-21', need: 2, pinned: 'HC-DS405' })],
      ['HC-DS403', 'HC-DS404', 'HC-DS405', 'HC-DS406'].map((dsNo) => ({ dsNo, qty: 1 })),
    );
    expect(out.get('420')).toEqual([{ dsNo: 'HC-DS403', qty: 1 }, { dsNo: 'HC-DS404', qty: 1 }]);
    expect(out.get('421')).toEqual([{ dsNo: 'HC-DS405', qty: 1 }, { dsNo: 'HC-DS406', qty: 1 }]);
  });

  test('a qty-2 line with 1 DS lot plus PO stock: the DS number only, the rest is the PO batch, no invented DS', () => {
    const out = dsPiecesOfLines(
      [line({ id: 'a', need: 2, pinned: 'HC-DS410' })],
      [{ dsNo: 'HC-DS410', qty: 1 }, { dsNo: 'HC-PO-2611-001', qty: 1 }, { dsNo: 'HC-DS411', qty: 1 }],
    );
    expect(out.get('a')).toEqual([{ dsNo: 'HC-DS410', qty: 1 }]);
  });

  test('bulk: one DS lot carrying 475 pcs gives N of M, and a hand allocation is counted once', () => {
    const out = dsPiecesOfLines(
      [line({ id: 'hand', need: 20, pinned: 'HC-DS700', hand: ['HC-DS700'] }), line({ id: 'pool', need: 100, pinned: 'HC-DS700' })],
      [{ dsNo: 'HC-DS700', qty: 475 }],
    );
    expect(out.get('hand')).toEqual([{ dsNo: 'HC-DS700', qty: 20 }]);
    expect(out.get('pool')).toEqual([{ dsNo: 'HC-DS700', qty: 100 }]);
    expect([...out.values()].flat().reduce((n, p) => n + p.qty, 0)).toBe(120);
  });

  test('the earlier delivery takes the free DS pieces first; lines never take more than the lots hold', () => {
    const out = dsPiecesOfLines(
      [line({ id: 'late', docNo: 'B', deliveryDate: '2026-12-30', need: 2 }), line({ id: 'early', docNo: 'A', deliveryDate: '2026-12-01', need: 2 })],
      [{ dsNo: 'HC-DS902', qty: 1 }, { dsNo: 'HC-DS901', qty: 1 }, { dsNo: 'HC-DS903', qty: 1 }],
    );
    expect(out.get('early')).toEqual([{ dsNo: 'HC-DS901', qty: 1 }, { dsNo: 'HC-DS902', qty: 1 }]);
    expect(out.get('late')).toEqual([{ dsNo: 'HC-DS903', qty: 1 }]);
  });
});

describe('withDsPieces names the Source chips', () => {
  test('the FIFO guess 403+406 becomes 403+404; a PO chip stays', () => {
    const chips = [{ po: null, qty: 1, kind: 'adjustment', doc: 'HC-DS403' }, { po: null, qty: 1, kind: 'adjustment', doc: 'HC-DS406' }, { po: 'HC-PO-1', qty: 1, kind: 'po' }];
    expect(withDsPieces(chips, [{ dsNo: 'HC-DS403', qty: 1 }, { dsNo: 'HC-DS404', qty: 1 }]).map((c) => c.doc ?? c.po)).toEqual(['HC-DS403', 'HC-DS404', 'HC-PO-1']);
  });
  test('the live shape (kind po, DS number in po, with its trail): 403+406 becomes 403+404, 403 keeps its trail', () => {
    const placed = [{ type: 'STOCK_TRANSFER', docNo: 'HC-ST-2612-017', qty: 1 }];
    const chips = [{ po: 'HC-DS403', kind: 'po', qty: 1, placed }, { po: 'HC-DS406', kind: 'po', qty: 1, placed }];
    const out = withDsPieces(chips, [{ dsNo: 'HC-DS403', qty: 1 }, { dsNo: 'HC-DS404', qty: 1 }]);
    expect(out).toEqual([{ po: 'HC-DS403', kind: 'po', qty: 1, placed }, { po: 'HC-DS404', kind: 'po', qty: 1 }]);
  });
  test('different DS totals leave the chips alone rather than invent or lose a unit', () => {
    const chips = [{ po: null, qty: 2, kind: 'adjustment', doc: 'HC-DS403' }];
    expect(withDsPieces(chips, [{ dsNo: 'HC-DS403', qty: 1 }])).toEqual(chips);
  });
});

const CO = 1;
const OTHER = 2;
const WH = 'w-srw';
const VARIANTS = { fabricCode: 'PC151-09', divanHeight: '8"', legHeight: 'No Leg', totalHeight: '8"' };
const VK = 'fabriccode=pc151-09|divanheight=8"|legheight=no leg|totalheight=8"';

function staging(): Record<string, Row[]> {
  const lots = ['HC-DS403', 'HC-DS404', 'HC-DS405', 'HC-DS406'].map((b, i) => ({
    id: `l${i}`, company_id: CO, batch_no: b, item_code: 'DIVAN ONLY-(K)', variant_key: VK, warehouse_id: WH, qty_remaining: 1, unit_cost_sen: 30000,
  }));
  const tag = (ds: string): Row => ({
    id: `t-${ds}`, company_id: CO, ds_no: ds, item_code: 'DIVAN ONLY-(K)', variant_key: VK, product_name: 'Divan', warehouse_id: WH, rack_id: null,
    source_batch_no: null, set_key: null, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st', source_doc_no: 'HC-ST-1', status: 'ACTIVE',
    void_reason: null, voided_at: null, printed_at: null, print_count: 0, so_item_id: null, allocated_at: null, created_at: '2026-12-15T00:00:00Z',
    condition: 'GOOD', set_seq: 1, set_size: 1, qty: 1,
  });
  const soLine = (id: string, doc: string, pinned: string): Row => ({
    id, company_id: CO, doc_no: doc, item_code: 'DIVAN ONLY-(K)', item_group: 'bedframe', variants: VARIANTS, qty: 2, stock_qty_ready: 2, stock_status: 'READY',
    allocated_batch_no: pinned, warehouse_id: WH, cancelled: false, line_delivery_date: null, line_delivery_date_overridden: false,
  });
  return {
    v_inventory_lots_open: [...lots, { ...lots[0]!, id: 'x', company_id: OTHER, batch_no: '2990-DS001', qty_remaining: 9 }],
    inventory_lots: lots.map((l) => ({ ...l })),
    mfg_sales_order_items: [soLine('i420', 'HC-SO-2610-420', 'HC-DS403'), soLine('i421', 'HC-SO-2610-421', 'HC-DS405'),
      { ...soLine('i-other', '2990-SO-1', '2990-DS001'), company_id: OTHER }],
    mfg_sales_orders: [
      { doc_no: 'HC-SO-2610-420', company_id: CO, status: 'READY_TO_SHIP', customer_delivery_date: '2026-12-20', amended_delivery_date: null },
      { doc_no: 'HC-SO-2610-421', company_id: CO, status: 'READY_TO_SHIP', customer_delivery_date: '2026-12-21', amended_delivery_date: null },
      { doc_no: '2990-SO-1', company_id: OTHER, status: 'READY_TO_SHIP', customer_delivery_date: '2026-12-01', amended_delivery_date: null },
    ],
    dead_stock_tags: ['HC-DS403', 'HC-DS404', 'HC-DS405', 'HC-DS406'].map(tag),
    warehouses: [{ id: WH, code: 'SRW WAREHOUSE', name: 'SRW', company_id: CO }],
    inventory_movements: [], warehouse_racks: [], purchase_orders: [], mfg_products: [{ code: 'DIVAN ONLY-(K)', category: 'BEDFRAME', company_id: CO, name: 'Divan' }],
  };
}

describe('loadDsLinePieces on the staging case, company-scoped', () => {
  test('-420 stands on 403+404, -421 on 405+406; the other company is never read into it', async () => {
    const p = await loadDsLinePieces(fakeSb(staging()), CO, ['DIVAN ONLY-(K)']);
    expect(p.byLine.get('i420')?.map((x) => x.dsNo)).toEqual(['HC-DS403', 'HC-DS404']);
    expect(p.byLine.get('i421')?.map((x) => x.dsNo)).toEqual(['HC-DS405', 'HC-DS406']);
    expect(p.byLine.has('i-other')).toBe(false);
  });

  test('heldGoods counts each DS lot once, by the line that stands on it', async () => {
    const claims = await dsLineClaims(fakeSb(staging()), CO, ['HC-DS404', 'HC-DS406']);
    expect(claims.map((c) => `${c.batchNo}:${c.soDocNo}:${c.qty}`).sort()).toEqual(['HC-DS404:HC-SO-2610-420:1', 'HC-DS406:HC-SO-2610-421:1']);
  });

  test('the DS page shows all four MATCHED to their orders, so 404 and 406 leave the free list', async () => {
    const sb = fakeSb(staging());
    const a = new Hono();
    a.use('*', async (c, next) => {
      c.set('supabase' as never, sb as never);
      c.set('companyId' as never, CO as never);
      c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID } as never);
      await next();
    });
    a.route('/dead-stock', deadStock);
    const res = await a.request('/dead-stock/tags');
    expect(res.status).toBe(200);
    const { tags } = (await res.json()) as { tags: Array<{ dsNo: string; status: string; soDocNo: string | null }> };
    expect(Object.fromEntries(tags.map((t) => [t.dsNo, `${t.status} ${t.soDocNo}`]))).toEqual({
      'HC-DS403': 'MATCHED HC-SO-2610-420', 'HC-DS404': 'MATCHED HC-SO-2610-420',
      'HC-DS405': 'MATCHED HC-SO-2610-421', 'HC-DS406': 'MATCHED HC-SO-2610-421',
    });
  });
});
