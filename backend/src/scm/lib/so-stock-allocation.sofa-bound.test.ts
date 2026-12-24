/* SOFA LINES NEVER MET THE BOUND RULE THE OWNER NAMED THEM INTO.
 *
 * Owner 2026-08-10, quoted at BOUND_GROUPS: "SOFA 和 BEDFRAME…要走 Convert to
 * PO 的那个模式" — a bedframe or sofa line whose OWN converted PO has received
 * is READY, whatever the pooled buckets or dye lots say. Re-ruled in full on
 * 2026-08-29 (hard binding: per line, exclusive, partial receipt = partial
 * READY, until the migrated stock washes out).
 *
 * The allocator diverts every sofa line into the batch-matching pass BEFORE
 * `needs` is built, and bound mode reads only `needs` — so sofa lines never
 * reached it. A sofa set whose own PO stood fully received, with no single dye
 * lot covering the set (every migrated set, since balance-imported stock rarely
 * forms an exact multiset), stayed PENDING forever. Found on the 2026-08-28
 * re-import round: 11 sofa piece lines, recv complete, undelivered, dark
 * (docs/ac-reimport-2026-08-28-ledger.md, run 33233660301).
 *
 * The first test FAILS on the pre-fix code (the piece stays PENDING) and passes
 * once the sofa pass consults the dedication. The others pin what the fix must
 * NOT break: no dedication + no batch stays PENDING; partial receipt lights
 * PARTIAL with the received count; a covering batch still wins and stamps
 * allocated_batch_no.
 */
import { describe, expect, test } from 'vitest';
import { recomputeSoStockAllocation } from './so-stock-allocation';
import { withArrowAliases } from './fake-postgrest';

type Row = Record<string, any>;

function fakeSb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let pendingUpdate: Row | null = null;
    let pendingInsert: Row | Row[] | null = null;
    let cols = '';
    const src = () => (tables[table] ??= []);
    const rows = () => src().filter((r) => filters.every((f) => f(r)));

    const settle = () => {
      if (pendingInsert) {
        const add = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        src().push(...add);
        return { data: add, error: null };
      }
      if (pendingUpdate) {
        const hit = rows();
        for (const r of hit) Object.assign(r, pendingUpdate);
        return { data: hit, error: null };
      }
      return { data: rows().map((r) => withArrowAliases(r, cols)), error: null };
    };

    const builder: any = {
      select: (c?: string) => { cols = c ?? ''; return builder; },
      insert: (p: Row | Row[]) => { pendingInsert = p; return builder; },
      upsert: (p: Row | Row[]) => { pendingInsert = p; return builder; },
      update: (p: Row) => { pendingUpdate = p; return builder; },
      eq: (c: string, v: unknown) => {
        filters.push((r) => String(r[c]) === String(v)); return builder;
      },
      in: (c: string, vs: unknown[]) => {
        const set = new Set(vs.map(String));
        filters.push((r) => set.has(String(r[c]))); return builder;
      },
      gt: (c: string, v: unknown) => {
        if (c.includes('.')) {
          const [head, tail] = c.split('.') as [string, string];
          filters.push((r) => Array.isArray(r[head]) && r[head].some((e: Row) => Number(e[tail] ?? 0) > Number(v)));
        } else {
          filters.push((r) => Number(r[c] ?? 0) > Number(v));
        }
        return builder;
      },
      not: (c: string, op: string, v: string | null) => {
        if (op === 'is' && v === null) {
          filters.push((r) => r[c] !== null && r[c] !== undefined);
          return builder;
        }
        if (op !== 'in') throw new Error(`fake: unsupported not(${op})`);
        const set = new Set(String(v).replace(/^\(|\)$/g, '').split(',').map((s) => s.trim().replace(/^"|"$/g, '')));
        filters.push((r) => !set.has(String(r[c.includes('.') ? c.split('.').pop()! : c])));
        return builder;
      },
      or: () => builder,
      order: () => builder,
      range: () => builder,
      limit: () => builder,
      maybeSingle: async () => {
        const s = settle();
        return { data: (s.data as Row[])?.[0] ?? null, error: null };
      },
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(settle()).then(resolve),
    };
    return builder;
  };
  return { from, tables } as any;
}

const WH = 'WH-MAIN';
const PIECE = '9058-1S';

const world = (line: Row, poItems: Row[]) => fakeSb({
  stock_allocation_recompute_lock: [{ lock_key: 'GLOBAL', locked_by: null, locked_until: null }],
  mfg_sales_orders: [{
    doc_no: 'TEST-SO-0001',
    status: 'CONFIRMED',
    created_at: '2026-08-01T00:00:00Z',
    customer_delivery_date: '2026-09-01',
    company_id: 1,
    processing_date: '2026-08-15',
    proceeded_at: null,
  }],
  mfg_sales_order_items: [{
    id: 'line-1',
    doc_no: 'TEST-SO-0001',
    item_code: PIECE,
    item_group: 'sofa',
    variants: null,
    qty: 1,
    warehouse_id: WH,
    stock_status: 'PENDING',
    stock_qty_ready: 0,
    cancelled: false,
    allocated_batch_no: null,
    po_items: poItems,
    company_id: 1,
    ...line,
  }],
  mfg_products: [{ code: PIECE, category: 'SOFA' }],
  inventory_balances: [],
  v_inventory_lots_open: [],
  delivery_orders: [],
  delivery_order_items: [],
  delivery_returns: [],
  delivery_return_items: [],
  purchase_order_items: [],
  mfg_so_audit_log: [],
  mfg_so_status_changes: [],
});

const lineOf = (sb: any) => sb.tables['mfg_sales_order_items'][0];

/* Owner 2026-12-01: the line's own PO (received `received`) with `onHand`
   units of it still in an open lot at WH. */
const ownPo = (sb: any, received: number, onHand: number) => {
  sb.tables['purchase_orders'] = [{ id: 'po-1', po_number: 'HC-PO-1', company_id: 1 }];
  sb.tables['purchase_order_items'] = [{ id: 'poi-1', purchase_order_id: 'po-1', item_code: PIECE, so_item_id: 'line-1', received_qty: received, company_id: 1 }];
  if (onHand > 0) {
    const lot = { warehouse_id: WH, item_code: PIECE, variant_key: '', batch_no: 'HC-PO-1', qty_remaining: onHand, received_at: '2026-08-10T00:00:00Z' };
    sb.tables['inventory_lots'] = [{ id: 'lot-1', company_id: 1, ...lot }];
    sb.tables['v_inventory_lots_open'].push(lot);
  }
};

describe('sofa lines under hard binding', () => {
  test('a sofa piece whose own PO was received but whose unit is no longer on hand is NOT ready (2026-12-01)', async () => {
    const sb = world({}, [{ qty: 1, received_qty: 1 }]);
    ownPo(sb, 1, 0);

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(res.reason).toBeUndefined();
    expect(lineOf(sb).stock_status).toBe('PENDING');
    expect(lineOf(sb).stock_qty_ready).toBe(0);
  });

  test('a sofa piece whose own received unit is on hand is READY on its own batch', async () => {
    const sb = world({}, [{ qty: 1, received_qty: 1 }]);
    ownPo(sb, 1, 1);

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(lineOf(sb).stock_status).toBe('READY');
    expect(lineOf(sb).stock_qty_ready).toBe(1);
    expect(lineOf(sb).allocated_batch_no).toBe('HC-PO-1');
  });

  test('partial receipt lights PARTIAL with the on-hand count, never the full need', async () => {
    /* The owner's 2026-08-29 clause verbatim: a PO with three bedframes where
       one arrived must not mark all three READY. Same per-line arithmetic
       here: ordered 2, received 1 -> PARTIAL(1). */
    const sb = world({ qty: 2 }, [{ qty: 2, received_qty: 1 }]);
    ownPo(sb, 1, 1);

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(res.reason).toBeUndefined();
    expect(lineOf(sb).stock_status).toBe('PARTIAL');
    expect(lineOf(sb).stock_qty_ready).toBe(1);
  });

  test('no dedication and no covering batch stays PENDING — hard binding, not pooled', async () => {
    const sb = world({ po_items: [] }, []);

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(res.reason).toBeUndefined();
    expect(lineOf(sb).stock_status).toBe('PENDING');
    expect(lineOf(sb).stock_qty_ready).toBe(0);
  });

  test('a free covering DS piece of the same non-blank variant still wins and stamps allocated_batch_no', async () => {
    const sb = world({ po_items: [], variants: { fabricCode: 'EZ-003' } }, []);
    sb.tables['inventory_lots'] = [{
      id: 'lot-777', company_id: 1, warehouse_id: WH, item_code: PIECE, variant_key: 'fabriccode=ez-003', batch_no: 'HC-DS777',
      qty_remaining: 1, received_at: '2026-08-10T00:00:00Z',
    }];

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(res.reason).toBeUndefined();
    expect(lineOf(sb).stock_status).toBe('READY');
    expect(lineOf(sb).stock_qty_ready).toBe(1);
    expect(lineOf(sb).allocated_batch_no).toBe('HC-DS777');
  });

  test('a blank-variant sofa piece is never covered by a free batch (owner 2026-12-02)', async () => {
    const sb = world({ po_items: [] }, []);
    sb.tables['inventory_lots'] = [{
      id: 'lot-777', company_id: 1, warehouse_id: WH, item_code: PIECE, variant_key: '', batch_no: 'PO-777',
      qty_remaining: 1, received_at: '2026-08-10T00:00:00Z',
    }];

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(lineOf(sb).stock_status).toBe('PENDING');
    expect(lineOf(sb).allocated_batch_no).toBeNull();
  });
});

describe('a returned sofa set is owed again to its order (owner 2026-12-04: returns follow the Houzs rule; supersedes 2990-0011)', () => {
  const VK = { fabricCode: 'EZ-003', seatHeight: '28', legHeight: '6"' };
  const line = (id: string, docNo: string, extra: Row = {}): Row => ({
    id, doc_no: docNo, item_code: PIECE, item_group: 'sofa', variants: VK, qty: 1,
    warehouse_id: WH, stock_status: 'PENDING', stock_qty_ready: 0, cancelled: false,
    allocated_batch_no: null, ...extra,
  });
  const order = (docNo: string, delivery: string): Row => ({
    doc_no: docNo, status: 'READY_TO_SHIP', created_at: '2026-06-11T00:00:00Z',
    customer_delivery_date: delivery, company_id: 2, processing_date: '2026-06-17', proceeded_at: null,
  });

  test('the returned order, delivering earlier, takes the set back; the next order waits', async () => {
    const sb = fakeSb({
      stock_allocation_recompute_lock: [{ lock_key: 'GLOBAL', locked_by: null, locked_until: null }],
      mfg_sales_orders: [order('2990-SO-2606-001', '2026-07-19'), order('2990-SO-2611-001', '2026-12-01')],
      mfg_sales_order_items: [
        line('returned', '2990-SO-2606-001', { do_items: [{ id: 'doi-1', qty: 1, delivery_order_id: 'do-1' }] }),
        line('next', '2990-SO-2611-001'),
      ],
      mfg_products: [{ code: PIECE, category: 'SOFA' }],
      inventory_balances: [],
      v_inventory_lots_open: [{
        warehouse_id: WH, item_code: PIECE, variant_key: 'fabriccode=ez-003|seatheight=28|legheight=6"',
        batch_no: '2990-PO-2606-010', qty_remaining: 1, received_at: '2026-10-19T08:50:58Z',
      }],
      delivery_orders: [{ id: 'do-1', status: 'DELIVERED' }],
      delivery_order_items: [],
      delivery_returns: [{ id: 'dr-1', status: 'RECEIVED' }],
      delivery_return_items: [{ do_item_id: 'doi-1', qty_returned: 1, delivery_return_id: 'dr-1' }],
      purchase_order_items: [],
      mfg_so_audit_log: [],
      mfg_so_status_changes: [],
    });

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    const byId = (id: string) => sb.tables['mfg_sales_order_items'].find((r: Row) => r.id === id);
    expect(byId('returned').stock_status).toBe('READY');
    expect(byId('returned').allocated_batch_no).toBe('2990-PO-2606-010');
    expect(byId('next').stock_status).toBe('PENDING');
  });
});
