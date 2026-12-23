import { describe, expect, test, vi } from 'vitest';
import type { Env } from '../src/types';
import { fakeSb } from '../src/scm/lib/fake-postgrest';

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
vi.mock('../src/db/supabase', () => ({ getSupabaseService: () => fakeSb(tables) }));

const { tmsInternal } = await import('../src/scm/routes/tms-internal');

const TOKEN = 't';
const env = { TMS_SERVICE_TOKEN: TOKEN } as unknown as Env;
const headers = { authorization: `Bearer ${TOKEN}`, 'x-company-id': '1', 'x-acting-user': 'u1' };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WH = id(900);

const dos: Array<[n: number, header: string | null, extra?: Row]> = [
  [1, 'SO-1'],
  [2, 'SO-1'],
  [3, 'SO-3'],
  [4, 'SO-3'],
  [5, null],
  [6, 'SO-2'],
  [7, 'SO-1', { status: 'CANCELLED' }],
  [8, 'SO-1', { delivery_type: 'LORRY' }],
  [9, 'SO-1', { company_id: 2 }],
];
const lines: Array<[doN: number, soItem: string | null, company?: number]> = [
  [1, 'soi-1a'], [1, 'soi-2a'],
  [2, 'soi-2a'], [2, 'soi-2b'],
  [4, null], [4, null],
  [5, 'soi-3a'],
  [6, 'soi-1a'], [6, 'soi-1b'], [6, null],
  [7, 'soi-1b'],
  [8, 'soi-1a'],
  [9, 'soi-x', 2],
];

function seed() {
  tables.mfg_sales_orders = ['SO-1', 'SO-2', 'SO-3'].map((doc) => ({ doc_no: doc, company_id: 1, debtor_name: 'Tan Mei Ling' }));
  tables.mfg_sales_order_items = [
    { id: 'soi-1a', doc_no: 'SO-1', company_id: 1 }, { id: 'soi-1b', doc_no: 'SO-1', company_id: 1 },
    { id: 'soi-2a', doc_no: 'SO-2', company_id: 1 }, { id: 'soi-2b', doc_no: 'SO-2', company_id: 1 },
    { id: 'soi-3a', doc_no: 'SO-3', company_id: 1 },
    { id: 'soi-x', doc_no: 'SO-1', company_id: 2 },
  ];
  tables.delivery_orders = dos.map(([n, header, extra]) => ({
    id: id(n), company_id: 1, delivery_type: 'POSTAGE', do_number: `DO-${n}`, so_doc_no: header, status: 'DRAFT',
    warehouse_id: WH, dispatched_at: null, delivered_at: null, created_at: `2026-12-${String(n).padStart(2, '0')}T00:00:00+00:00`, ...extra,
  }));
  tables.delivery_order_items = lines.map(([doN, soItem, company], i) => ({
    id: id(100 + i), company_id: company ?? 1, delivery_order_id: id(doN), so_item_id: soItem, line_no: i + 1,
    created_at: '2026-12-22T00:00:00Z', item_code: `ITEM-${i}`, description: null, qty: 1, uom: 'UNIT', unit_price_sen: 100,
  }));
}

describe('endpoints 1 and 2 agree on which SOs a postage DO belongs to', () => {
  test('every (DO, SO) pair endpoint 1 names, endpoint 2 returns, and the other way round', async () => {
    seed();
    const res1 = await tmsInternal.request(`/delivery-orders/lines?ids=${dos.map(([n]) => id(n)).join(',')}`, { headers }, env);
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as { deliveryOrders: Array<{ doNumber: string; soNumbers: string[] }> };
    const fromEp1 = body1.deliveryOrders.flatMap((d) => d.soNumbers.map((so) => `${d.doNumber}>${so}`)).sort();

    const fromEp2: string[] = [];
    for (const so of ['SO-1', 'SO-2', 'SO-3']) {
      const res2 = await tmsInternal.request(`/sales-orders/${so}/postage-delivery-orders`, { headers }, env);
      expect(res2.status).toBe(200);
      const body2 = (await res2.json()) as { deliveryOrders: Array<{ doNumber: string }> };
      fromEp2.push(...body2.deliveryOrders.map((d) => `${d.doNumber}>${so}`));
    }

    expect(fromEp1).toEqual(fromEp2.sort());
    expect(fromEp1).toEqual([
      'DO-1>SO-1', 'DO-1>SO-2',
      'DO-2>SO-2',
      'DO-3>SO-3',
      'DO-4>SO-3',
      'DO-5>SO-3',
      'DO-6>SO-1',
      'DO-7>SO-1',
    ]);
  });
});
