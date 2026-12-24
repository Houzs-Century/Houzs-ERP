import { beforeEach, expect, test, vi } from 'vitest';
import type { Env } from '../../types';
import { fakeSb, type Row } from '../../scm/lib/fake-postgrest';

const tables: Record<string, Row[]> = {};
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => fakeSb(tables, {}, [], [], null) }));

const { collectDeliveryBrief, deliveryLearning } = await import('./delivery-agent');

const db = { prepare: () => ({ bind: () => db.prepare(), first: async () => null, all: async () => ({ results: [] }) }) };
const env = { DB: db } as unknown as Env;
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const delivered = (n: number, deliveryType: string, days: number): Row => ({
  id: `${deliveryType}-${n}`, do_number: `${deliveryType}-${n}`, so_doc_no: `SO-${n}`, debtor_name: 'Tan', customer_state: 'Sabah', status: 'DELIVERED', delivery_type: deliveryType,
  dispatched_at: daysAgo(10 + days), delivered_at: daysAgo(10), pod_r2_key: null, signature_data: null,
});
const five = (deliveryType: string, days: number) => [1, 2, 3, 4, 5].map((n) => delivered(n, deliveryType, days));

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  tables.delivery_orders = [...five('LORRY', 0), ...five('POSTAGE', 9)];
});

test('the days a state takes are learned from lorry DOs only', async () => {
  expect(await deliveryLearning(env)).toMatchObject([{ samples: 5, actualAvgDays: 0 }]);
});

test('a parcel without a POD is not chased: no driver of ours delivered it', async () => {
  const { podGaps } = await collectDeliveryBrief(env);
  expect(podGaps.rows.map((r) => r.doNumber).sort()).toEqual(five('LORRY', 0).map((r) => r.do_number));
});
