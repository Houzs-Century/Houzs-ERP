import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

const base = {
  from_warehouse_id: 'wh-1', to_warehouse_id: 'wh-2', transfer_date: '2026-12-14',
  notes: null, posted_at: '2026-12-14T00:00:00Z', cancelled_at: null,
  created_at: '2026-12-14T00:00:00Z', created_by: null,
  acknowledged_at: null, acknowledged_by: null, acknowledged_by_name: null,
};

function makeSb() {
  return Object.assign(
    fakeSb({
      stock_transfers: [
        { ...base, id: 'st-1', transfer_no: '2990-ST-2612-008', status: 'POSTED', company_id: 2, ack_required: true },
        { ...base, id: 'st-2', transfer_no: 'HC-ST-2612-001', status: 'POSTED', company_id: 1, ack_required: true },
        { ...base, id: 'st-3', transfer_no: '2990-ST-2612-006', status: 'CANCELLED', company_id: 2, ack_required: true, cancelled_at: '2026-12-14T01:00:00Z' },
        { ...base, id: 'st-4', transfer_no: '2990-ST-2611-001', status: 'POSTED', company_id: 2, ack_required: false },
      ],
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

const ACK = ['scm.transfer.acknowledge'];
const acknowledge = (id: string, capabilities: string[] = ACK, permissions: string[] = []) =>
  app(capabilities, permissions).request(`/${id}/acknowledge`, { method: 'POST' });

describe('POST stock-transfers/:id/acknowledge', () => {
  beforeEach(() => { sb = makeSb(); });

  it('records who acknowledged and when, and writes the history row', async () => {
    const res = await acknowledge('st-1');
    expect(res.status).toBe(200);
    expect(transfer('st-1').acknowledged_by).toBe(88);
    expect(transfer('st-1').acknowledged_by_name).toBe('Logistic Admin');
    expect(typeof transfer('st-1').acknowledged_at).toBe('string');
    expect(transfer('st-1').status).toBe('POSTED');
    expect(sb.tables.entity_audit_log.filter((r) => r.entity_id === 'st-1')).toHaveLength(1);
  });

  it('refuses a caller without the capability, whatever else they hold', async () => {
    const res = await acknowledge('st-1', ['scm.do.load', 'scm.grn.post'], ['scm.access']);
    expect(res.status).toBe(403);
    expect(transfer('st-1').acknowledged_at).toBeNull();
  });

  it('lets a wildcard holder acknowledge', async () => {
    const res = await acknowledge('st-1', [], ['*']);
    expect(res.status).toBe(200);
    expect(transfer('st-1').acknowledged_at).not.toBeNull();
  });

  it('does not reach another company\'s transfer', async () => {
    const res = await acknowledge('st-2');
    expect(res.status).toBe(404);
    expect(transfer('st-2').acknowledged_at).toBeNull();
  });

  it('refuses a cancelled transfer', async () => {
    const res = await acknowledge('st-3');
    expect(res.status).toBe(409);
    expect(transfer('st-3').acknowledged_at).toBeNull();
  });

  it('keeps the first acknowledgement when pressed twice', async () => {
    await acknowledge('st-1');
    const first = transfer('st-1').acknowledged_at;
    const res = await acknowledge('st-1');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { alreadyAcknowledged?: boolean }).alreadyAcknowledged).toBe(true);
    expect(transfer('st-1').acknowledged_at).toBe(first);
    expect(sb.tables.entity_audit_log.filter((r) => r.entity_id === 'st-1')).toHaveLength(1);
  });
});

describe('stock transfers waiting for acknowledgement', () => {
  beforeEach(() => { sb = makeSb(); });

  it('counts posted, unacknowledged transfers of the active company for a capability holder', async () => {
    const res = await app(ACK).request('/awaiting-ack/count');
    expect(await res.json()).toEqual({ count: 1 });
  });

  it('counts nothing for a caller who cannot acknowledge', async () => {
    const res = await app([]).request('/awaiting-ack/count');
    expect(await res.json()).toEqual({ count: 0 });
  });

  it('lists only the waiting transfers with ?ack=pending', async () => {
    const res = await app(ACK).request('/?ack=pending');
    const body = (await res.json()) as { transfers: Array<{ id: string }> };
    expect(body.transfers.map((t) => t.id)).toEqual(['st-1']);
  });

  it('leaves the list once acknowledged', async () => {
    await acknowledge('st-1');
    const res = await app(ACK).request('/awaiting-ack/count');
    expect(await res.json()).toEqual({ count: 0 });
  });
});
