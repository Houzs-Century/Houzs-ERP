import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { Env, Variables } from '../env';
import { attachDoLines, buildDoListHeads } from '../lib/do-list-lines';
import { buildDoListRows } from '../lib/do-list-rows';
import { fakeSb, type Row } from '../lib/fake-postgrest';
import { DO_LIST_ROW_DEPS } from './delivery-orders-mfg';
import { doListRestHandler } from './delivery-orders-list-rest';

vi.mock('../lib/list-mrp-source', async (orig) => ({
  ...(await orig<typeof import('../lib/list-mrp-source')>()),
  resolveListMrp: vi.fn(async () => ({ result: { tag: 'SNAP' }, meta: null })),
}));

const doRow = (id: string, over: Row = {}): Row => ({
  id, company_id: 1, do_number: `HC-${id}`, linked_ac_docno: null, do_date: '2026-12-01', status: 'DELIVERED',
  debtor_code: '300-A', debtor_name: 'ALICE', so_doc_no: 'SO-1', customer_delivery_date: '2026-12-05', warehouse_id: null,
  sales_location: 'KL', salesperson_id: 's-1', agent: null, total_margin_sen: 900, ...over,
});
const tables = (): Record<string, Row[]> => ({
  delivery_orders: [doRow('do-1', { linked_ac_docno: 'DO-000001' }), doRow('do-2', { salesperson_id: 's-2' }), doRow('do-3', { company_id: 2 })],
  delivery_order_items: [
    { id: 'l-1', delivery_order_id: 'do-1', company_id: 1, line_no: 1, item_code: 'SKU-A', description: 'A', item_group: 'accessory', uom: 'UNIT', qty: 2, so_item_id: 'soi-1', line_total_sen: 100, si: { doc_no: 'SO-1', company_id: 1 } },
    { id: 'l-2', delivery_order_id: 'do-2', company_id: 1, line_no: 1, item_code: 'TRANSPORT', description: 'TRANSPORT', item_group: 'service', uom: 'UNIT', qty: 1, so_item_id: null, line_total_sen: 5000, si: null },
  ],
  sales_invoices: [{ id: 'si-1', company_id: 1, delivery_order_id: 'do-1', invoice_number: 'SI-1', invoice_date: '2026-12-06', created_at: '2026-12-06T00:00:00Z', status: 'SENT' }],
  sales_invoice_items: [], delivery_returns: [], delivery_return_items: [],
  mfg_sales_orders: [{ doc_no: 'SO-1', company_id: 1, processing_date: '2026-11-20', status: 'CONFIRMED' }],
  mfg_sales_order_items: [{ id: 'soi-1', company_id: 1, doc_no: 'SO-1', item_group: 'accessory', qty: 2 }],
  purchase_order_items: [], purchase_orders: [], supplier_material_bindings: [], warehouses: [],
  staff: [{ id: 's-1', name: 'MEI TING' }, { id: 's-2', name: 'NICO' }],
  inventory_movements: [], inventory_lot_consumptions: [], inventory_lots: [],
});

const { scope } = vi.hoisted(() => ({ scope: { ids: null as string[] | null } }));
vi.mock('../lib/salesScope', async (orig) => ({ ...(await orig<typeof import('../lib/salesScope')>()), resolveSalesScopeIds: vi.fn(async () => scope.ids) }));

type User = { id: number; permissions_set: Set<string> };
const boss: User = { id: 7, permissions_set: new Set(['*']) };
const clerk: User = { id: 8, permissions_set: new Set<string>() };

type Args = Parameters<typeof buildDoListRows>;
const ctxOf = (user: User) => ({ get: (k: string) => (({ companyId: 1, houzsUser: user }) as Record<string, unknown>)[k], env: {} }) as unknown as Args[1];
const sbOf = (t: Record<string, Row[]>) => fakeSb(t) as unknown as Args[0];

async function restOf(ids: string[], user: User | null = boss) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('supabase', sbOf(tables()) as Variables['supabase']);
    c.set('companyId', 1 as Variables['companyId']);
    if (user) c.set('houzsUser', user as unknown as Variables['houzsUser']);
    await next();
  });
  app.get('/list-rest', doListRestHandler);
  const res = await app.request(`/list-rest?ids=${ids.join(',')}`);
  return { status: res.status, body: await res.json() as { rest: Record<string, Row>; error?: string } };
}

const own = () => tables().delivery_orders!.filter((r) => r.company_id === 1) as Array<{ id: string } & Row>;

describe('the Delivery Orders list in two answers', () => {
  it('adds up to the one-answer row, for a finance viewer and for anyone else', async () => {
    for (const user of [boss, clerk]) {
      const c = ctxOf(user);
      const whole = await buildDoListRows(sbOf(tables()), c, own(), DO_LIST_ROW_DEPS, false);
      expect((await attachDoLines(sbOf(tables()), c, whole.rows, { charges: user === boss, followed: whole.followed })).error).toBeNull();
      const heads = await buildDoListHeads(sbOf(tables()), c, own(), DO_LIST_ROW_DEPS);
      expect(heads.error).toBeNull();
      const { status, body } = await restOf(['do-1', 'do-2'], user);
      expect(status).toBe(200);
      const joined = heads.rows.map((r) => ({ ...r, ...body.rest[r.id] }));
      expect(joined).toEqual(JSON.parse(JSON.stringify(whole.rows)));
      expect(joined[0]).toMatchObject({ ac_doc_no: 'DO-000001', invoiced_si_nos: ['SI-1'], so_processing_date: '2026-11-20' });
      expect('total_margin_sen' in heads.rows[0]!).toBe(user === boss);
    }
  });

  it('puts the document number, agent and debtor code in the first answer', async () => {
    const heads = await buildDoListHeads(sbOf(tables()), ctxOf(boss), own(), DO_LIST_ROW_DEPS);
    expect(heads.rows.map((r) => r.ac_doc_no)).toEqual(['DO-000001', 'HC-do-2']);
    expect(heads.rows[1]).toMatchObject({ ac_agent: 'NICO', ac_debtor_code: '300-A' });
    expect('lines' in heads.rows[0]!).toBe(false);
  });

  it('leaves out an order outside the salesperson\'s own scope', async () => {
    scope.ids = ['s-1'];
    try {
      expect(Object.keys((await restOf(['do-1', 'do-2'], clerk)).body.rest)).toEqual(['do-1']);
    } finally {
      scope.ids = null;
    }
  });

  it('never answers for another company, an unlinked account or an oversized ask', async () => {
    expect(Object.keys((await restOf(['do-1', 'do-3'])).body.rest)).toEqual(['do-1']);
    expect((await restOf(['do-1'], null)).status).toBe(403);
    expect((await restOf(Array.from({ length: 101 }, (_, i) => `x-${i}`))).status).toBe(400);
  });
});
