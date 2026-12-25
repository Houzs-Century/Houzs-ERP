/* THE ALLOCATOR RANKS ON THE DATE THE CUSTOMER IS ACTUALLY WAITING FOR.
 *
 * The allocator hands scarce stock out greedily, earliest delivery first. It
 * ranked on `customer_delivery_date` — the customer's ORIGINAL promise, a column
 * that is deliberately never overwritten — while the delivery board, PO coverage
 * and the reservations screen had always ranked on
 * `amended_delivery_date ?? customer_delivery_date`. So a customer who
 * rescheduled moved on the board and did NOT move in the queue that decides who
 * gets the goods. Two screens, two answers, and nobody was told.
 *
 * Owner, 2026-08-18: "我们都没有排产的,我们都不是 Production,我们应该只是送货的
 * 日期而已." There is no production to schedule. There is one date — when the
 * goods must land — and everything plans on it.
 *
 * These pin BOTH directions of the flip, because a fix that simply preferred the
 * amended date in one direction and lost it in the other would look green:
 *   - an order rescheduled EARLIER must overtake one whose original was earlier;
 *   - an order rescheduled LATER must fall behind one whose original was later.
 * Both FAIL on the pre-fix code, and both fail with the SAME winner (the order
 * whose original date is earliest), which is exactly the old behaviour.
 *
 * The third test is the control: with no amendment anywhere, the earlier
 * original still wins. A "fix" that read the wrong column, or inverted the sort,
 * passes the first two and fails this one.
 *
 * Own fake, not the shared one — for the reason its sibling
 * so-stock-allocation.gate.test.ts gives: only the operators this module issues
 * are implemented, so a filter the fake does not understand throws instead of
 * silently returning every row and making a green test meaningless.
 */
import { describe, expect, test } from 'vitest';
import { recomputeSoStockAllocation } from './so-stock-allocation';
import { todayMyt } from './my-time';
import { DELIVERY_DATE_JUMP_DAYS, stockClaimKey } from '../shared';

type Row = Record<string, any>;

function fakeSb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let pendingUpdate: Row | null = null;
    let pendingInsert: Row | Row[] | null = null;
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
      return { data: rows(), error: null };
    };

    const builder: any = {
      select: () => builder,
      insert: (p: Row | Row[]) => { pendingInsert = p; return builder; },
      upsert: (p: Row | Row[]) => { pendingInsert = p; return builder; },
      update: (p: Row) => { pendingUpdate = p; return builder; },
      eq: (c: string, v: unknown) => { filters.push((r) => String(r[c]) === String(v)); return builder; },
      in: (c: string, vs: unknown[]) => {
        const set = new Set(vs.map(String));
        filters.push((r) => set.has(String(r[c]))); return builder;
      },
      gt: (c: string, v: unknown) => { filters.push((r) => Number(r[c] ?? 0) > Number(v)); return builder; },
      not: (c: string, op: string, v: string) => {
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
const CODE = 'MATTRESS-TEST-SKU';

const order = (docNo: string, dates: Row): Row => ({
  doc_no: docNo,
  status: 'CONFIRMED',
  created_at: '2026-08-01T00:00:00Z',
  processing_date: '2026-08-15',
  company_id: 1,
  amended_delivery_date: null,
  ...dates,
});

const line = (docNo: string): Row => ({
  id: `line-${docNo}`,
  doc_no: docNo,
  item_code: CODE,
  item_group: 'mattress',
  variants: null,
  qty: 1,
  warehouse_id: WH,
  stock_status: 'PENDING',
  stock_qty_ready: 0,
  cancelled: false,
  allocated_batch_no: null,
});

const world = (a: Row, b: Row) => fakeSb({
  stock_allocation_recompute_lock: [{ lock_key: 'GLOBAL', locked_by: null, locked_until: null }],
  mfg_sales_orders: [a, b],
  mfg_sales_order_items: [line(String(a['doc_no'])), line(String(b['doc_no']))],
  mfg_products: [{ code: CODE, category: 'MATTRESS' }],
  inventory_balances: [{ warehouse_id: WH, item_code: CODE, variant_key: '', qty: 1 }],
  delivery_orders: [],
  delivery_order_items: [],
  delivery_returns: [],
  delivery_return_items: [],
  purchase_order_items: [],
  mfg_so_audit_log: [],
  mfg_so_status_changes: [],
});

const statusOf = (sb: any, docNo: string) =>
  sb.tables['mfg_sales_order_items'].find((r: Row) => r['doc_no'] === docNo)?.['stock_status'];

describe('stock allocation priority — the EFFECTIVE delivery date', () => {
  test('an order rescheduled EARLIER overtakes one whose original date was earlier', async () => {
    const sb = world(
      order('TEST-SO-A', { customer_delivery_date: '2026-11-01' }),
      order('TEST-SO-B', { customer_delivery_date: '2026-12-01', amended_delivery_date: '2026-10-01' }),
    );

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(res.reason).toBeUndefined();
    expect(statusOf(sb, 'TEST-SO-B')).toBe('READY');
    expect(statusOf(sb, 'TEST-SO-A')).toBe('PENDING');
  });

  test('a Delivery Date more than 5 days out replaces the Sales Exemption date in the queue (owner 2026-12-07)', async () => {
    const sb = world(
      order('TEST-SO-A', { customer_delivery_date: '2026-11-01', amended_delivery_date: '2099-01-01' }),
      order('TEST-SO-B', { customer_delivery_date: '2026-12-01' }),
    );

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(statusOf(sb, 'TEST-SO-B')).toBe('READY');
    expect(statusOf(sb, 'TEST-SO-A')).toBe('PENDING');
  });

  test('two Delivery Dates more than 5 days out queue by Delivery Date, whatever their Sales Exemption dates', async () => {
    const sb = world(
      order('TEST-SO-A', { customer_delivery_date: '2026-11-01', sales_exemption_expiry: '2026-11-01', amended_delivery_date: '2099-03-01' }),
      order('TEST-SO-B', { customer_delivery_date: '2026-12-20', sales_exemption_expiry: '2026-12-20', amended_delivery_date: '2099-02-01' }),
    );

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(statusOf(sb, 'TEST-SO-B')).toBe('READY');
    expect(statusOf(sb, 'TEST-SO-A')).toBe('PENDING');
  });

  test('an earlier UNCONFIRMED date beats a confirmed Delivery Date within 5 days, even when it has passed (owner 2026-12-22)', async () => {
    const sb = world(
      order('TEST-SO-A', { customer_delivery_date: '2026-11-01' }),
      order('TEST-SO-B', { customer_delivery_date: '2099-01-01', amended_delivery_date: todayMyt(3) }),
    );

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(statusOf(sb, 'TEST-SO-A')).toBe('READY');
    expect(statusOf(sb, 'TEST-SO-B')).toBe('PENDING');
  });

  test('HC-SO-2611-170 reduced: an unconfirmed order due today beats a messaged order confirmed 8 days out (ranked at day 3)', async () => {
    const sb = world(
      order('TEST-SO-A', { customer_delivery_date: todayMyt(0), sales_exemption_expiry: todayMyt(0) }),
      order('TEST-SO-B', { customer_delivery_date: '2026-01-01', amended_delivery_date: todayMyt(8), delivery_message_status: 'Sent' }),
    );

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(statusOf(sb, 'TEST-SO-A')).toBe('READY');
    expect(statusOf(sb, 'TEST-SO-B')).toBe('PENDING');
  });

  test('same day: the confirmed Delivery Date goes first, even with the later processing date (owner 2026-12-22)', async () => {
    const sb = world(
      order('TEST-SO-A', { customer_delivery_date: todayMyt(2), processing_date: '2026-01-01' }),
      order('TEST-SO-B', { customer_delivery_date: '2099-01-01', amended_delivery_date: todayMyt(2), processing_date: '2026-12-01' }),
    );

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(statusOf(sb, 'TEST-SO-B')).toBe('READY');
    expect(statusOf(sb, 'TEST-SO-A')).toBe('PENDING');
  });

  test('the window is 5 days and reads the queue date, confirmed or not (owner 2026-12-08, 2026-12-22)', () => {
    expect(DELIVERY_DATE_JUMP_DAYS).toBe(5);
    const until = todayMyt(DELIVERY_DATE_JUMP_DAYS);
    expect(stockClaimKey({ amended_delivery_date: todayMyt(5) }, until, false)?.startsWith('1|')).toBe(true);
    expect(stockClaimKey({ amended_delivery_date: todayMyt(6) }, until, false)?.startsWith('2|')).toBe(true);
    expect(stockClaimKey({ customer_delivery_date: todayMyt(5) }, until, false)?.startsWith('1|')).toBe(true);
    expect(stockClaimKey({ sales_exemption_expiry: todayMyt(6) }, until, false)?.startsWith('2|')).toBe(true);
    expect(stockClaimKey({ customer_delivery_date: '2026-11-01' }, until, false)).toBe('1|2026-11-01|1|9999-12-31');
  });

  test('the Sales Exemption date ranks before the original date, and a tie goes to the earlier processing date', async () => {
    const sb = world(
      order('TEST-SO-A', { customer_delivery_date: '2026-11-01', sales_exemption_expiry: '2026-12-10', processing_date: '2026-11-01' }),
      order('TEST-SO-B', { customer_delivery_date: '2026-12-20', sales_exemption_expiry: '2026-12-10', processing_date: '2026-10-01' }),
    );

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(statusOf(sb, 'TEST-SO-B')).toBe('READY');
    expect(statusOf(sb, 'TEST-SO-A')).toBe('PENDING');
  });

  test('CONTROL — with no amendment the earlier original still wins', async () => {
    const sb = world(
      order('TEST-SO-A', { customer_delivery_date: '2026-11-01' }),
      order('TEST-SO-B', { customer_delivery_date: '2026-12-01' }),
    );

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(res.reason).toBeUndefined();
    expect(statusOf(sb, 'TEST-SO-A')).toBe('READY');
    expect(statusOf(sb, 'TEST-SO-B')).toBe('PENDING');
  });
});

describe('a draft DO holds its goods first (owner 2026-12-10, option A)', () => {
  test('the last unit goes to the line on a draft DO, even with the later date; the other SO is short', async () => {
    const sb = world(
      order('TEST-SO-A', { customer_delivery_date: '2026-11-01', amended_delivery_date: todayMyt(1) }),
      order('TEST-SO-B', { customer_delivery_date: '2099-01-01' }),
    );
    sb.tables['delivery_orders'].push({ id: 'do-draft', status: 'DRAFT', company_id: 1, so_doc_no: 'TEST-SO-B' });
    sb.tables['delivery_order_items'].push({ id: 'doi-1', delivery_order_id: 'do-draft', so_item_id: 'line-TEST-SO-B', company_id: 1, item_code: CODE, qty: 1 });

    const res = await recomputeSoStockAllocation(sb);

    expect(res.ok).toBe(true);
    expect(statusOf(sb, 'TEST-SO-B')).toBe('READY');
    expect(statusOf(sb, 'TEST-SO-A')).toBe('PENDING');
  });
});
