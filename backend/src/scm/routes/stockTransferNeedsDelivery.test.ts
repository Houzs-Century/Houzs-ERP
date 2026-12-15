import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';
import { needsDeliveryInput } from '../lib/transfer-delivery-need';

const base = {
  from_warehouse_id: 'wh-1', to_warehouse_id: 'wh-2', transfer_date: '2026-12-14',
  notes: null, posted_at: '2026-12-14T00:00:00Z', cancelled_at: null,
  created_by: null, ack_required: true,
  acknowledged_at: null, acknowledged_by: null, acknowledged_by_name: null,
};

function makeSb() {
  return Object.assign(
    fakeSb({
      stock_transfers: [
        { ...base, id: 'st-1', transfer_no: '2990-ST-0000-001', status: 'POSTED', company_id: 2, needs_delivery: true, created_at: '2026-12-14T01:00:00Z' },
        { ...base, id: 'st-2', transfer_no: '2990-ST-0000-002', status: 'POSTED', company_id: 2, needs_delivery: true, created_at: '2026-12-14T02:00:00Z' },
        { ...base, id: 'st-3', transfer_no: '2990-ST-0000-003', status: 'POSTED', company_id: 2, needs_delivery: false, created_at: '2026-12-14T03:00:00Z' },
        { ...base, id: 'st-4', transfer_no: '2990-ST-0000-004', status: 'POSTED', company_id: 2, needs_delivery: null, created_at: '2026-12-14T04:00:00Z' },
        { ...base, id: 'st-5', transfer_no: '2990-ST-0000-005', status: 'CANCELLED', company_id: 2, needs_delivery: true, created_at: '2026-12-14T05:00:00Z' },
        { ...base, id: 'st-6', transfer_no: 'HC-ST-0000-001', status: 'POSTED', company_id: 1, needs_delivery: true, created_at: '2026-12-14T06:00:00Z' },
        { ...base, id: 'st-7', transfer_no: '2990-ST-0000-007', status: 'POSTED', company_id: 2, needs_delivery: true, created_at: '2026-12-14T07:00:00Z' },
      ],
      dp_orders: [
        { id: 'dp-1', dp_no: 'DP-0001', status: 'PENDING_SCHEDULE', stock_transfer_id: 'st-2', company_id: 2 },
        { id: 'dp-2', dp_no: 'DP-0002', status: 'CANCELLED', stock_transfer_id: 'st-7', company_id: 2 },
      ],
      warehouses: [],
      stock_transfer_lines: [],
      entity_audit_log: [],
      app_config: [],
    }),
    { rpc: async () => ({ data: true, error: null }) },
  );
}

let sb = makeSb();
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));

const transfer = (id: string) => sb.tables.stock_transfers.find((r) => r.id === id) as Row;

const CALLER = {
  id: '88', email: 'logistic@houzs.test', name: 'Logistic Admin', app_metadata: {},
  user_metadata: { name: 'Logistic Admin' }, aud: 'authenticated', created_at: '',
};

const { stockTransfers } = await import('./stock-transfers');

function app(capabilities: string[], permissions: string[] = []) {
  const a = new Hono<{ Bindings: Env; Variables: Variables }>();
  a.use('*', async (c, next) => {
    c.set('user', { ...CALLER, permissions, position_capabilities: capabilities } as unknown as User);
    c.set('companyId', 2);
    c.set('supabase', sb as unknown as Variables['supabase']);
    await next();
  });
  a.route('/', stockTransfers);
  return a;
}

const ARRANGE = ['scm.transfer.arrange_delivery'];
const waiting = async (capabilities: string[] = ARRANGE) => {
  const res = await app(capabilities).request('/awaiting-delivery');
  return ((await res.json()) as { transfers: Array<{ id: string; transferNo: string }> }).transfers.map((t) => t.id);
};

describe('GET stock-transfers/awaiting-delivery', () => {
  beforeEach(() => { sb = makeSb(); });

  it('lists posted transfers marked as needing a lorry that have no live delivery job, oldest first', async () => {
    expect(await waiting()).toEqual(['st-1', 'st-7']);
  });

  it('is empty for a caller without the capability', async () => {
    expect(await waiting(['scm.transfer.acknowledge', 'scm.do.load'])).toEqual([]);
  });

  it('drops a transfer once a delivery job is tied to it', async () => {
    sb.tables.dp_orders.push({ id: 'dp-3', dp_no: 'DP-0003', status: 'PENDING_SCHEDULE', stock_transfer_id: 'st-1', company_id: 2 });
    expect(await waiting()).toEqual(['st-7']);
  });
});

describe('POST stock-transfers/:id/delivery-not-needed', () => {
  beforeEach(() => { sb = makeSb(); });
  const clear = (id: string, capabilities: string[] = ARRANGE) =>
    app(capabilities).request(`/${id}/delivery-not-needed`, { method: 'POST' });

  it('clears the notice and writes one history row', async () => {
    const res = await clear('st-1');
    expect(res.status).toBe(200);
    expect(transfer('st-1').needs_delivery).toBe(false);
    expect(sb.tables.entity_audit_log.filter((r) => r.entity_id === 'st-1')).toHaveLength(1);
    expect(await waiting()).toEqual(['st-7']);
  });

  it('refuses a caller without the capability', async () => {
    const res = await clear('st-1', ['scm.transfer.acknowledge']);
    expect(res.status).toBe(403);
    expect(transfer('st-1').needs_delivery).toBe(true);
  });

  it('does not reach another company\'s transfer', async () => {
    const res = await clear('st-6');
    expect(res.status).toBe(404);
    expect(transfer('st-6').needs_delivery).toBe(true);
  });

  it('a second press changes nothing and writes no second history row', async () => {
    await clear('st-1');
    const res = await clear('st-1');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { alreadyCleared?: boolean }).alreadyCleared).toBe(true);
    expect(sb.tables.entity_audit_log.filter((r) => r.entity_id === 'st-1')).toHaveLength(1);
  });
});

describe('the Needs lorry answer', () => {
  it('keeps yes and no, and treats anything else as not asked', () => {
    expect(needsDeliveryInput(true)).toBe(true);
    expect(needsDeliveryInput(false)).toBe(false);
    expect(needsDeliveryInput(undefined)).toBeNull();
    expect(needsDeliveryInput('yes')).toBeNull();
  });
});
