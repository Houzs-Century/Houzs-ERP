import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

vi.mock('../middleware/auth', () => ({
  supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); },
}));

import type { Env, Variables } from '../env';
import { dpOrders } from './dp-orders';

const STORED = {
  id: 'dp-1', company_id: 1, status: 'SCHEDULED', job_type: 'DELIVERY', trip_stop_id: null, party_name: 'Test Customer',
  contact_name: '+60 12-345 6789', contact_phone: null,
  address1: '1 Test Road', city: 'Puchong', postcode: '47100', state: 'Selangor',
};

let written: Record<string, unknown> | null = null;

function app() {
  const from = () => {
    let payload: Record<string, unknown> | null = null;
    const q = {
      select: () => q, eq: () => q, neq: () => q, in: () => q,
      insert: (p: Record<string, unknown>) => { payload = p; return q; },
      update: (p: Record<string, unknown>) => { payload = p; return q; },
      maybeSingle: async () => {
        if (payload) written = payload;
        return { data: { ...STORED, ...payload }, error: null };
      },
    };
    return q;
  };
  const a = new Hono<{ Bindings: Env; Variables: Variables }>();
  a.use('*', async (c, next) => {
    c.set('supabase', { from } as unknown as Variables['supabase']);
    c.set('companyId', 1);
    await next();
  });
  a.route('/dp-orders', dpOrders);
  return a;
}

const send = (method: string, path: string, body?: unknown) =>
  app().request(path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }, {});

beforeEach(() => { written = null; });

describe('a DP order whose phone was typed into Contact', () => {
  test('saves the number as the phone on create', async () => {
    const res = await send('POST', '/dp-orders', {
      jobType: 'DELIVERY',
      overrides: { party_name: 'Test Customer', contact_name: '012-345 6789', address1: '1 Test Road', postcode: '47100', city: 'Puchong', state: 'Selangor' },
    });
    expect(res.status).toBeLessThan(300);
    expect(written).toMatchObject({ contact_name: null, contact_phone: '+60123456789' });
  });

  test('saves the number as the phone on edit, and leaves both alone when the edit is about something else', async () => {
    expect((await send('PATCH', '/dp-orders/dp-1', { contactName: '012-345 6789', contactPhone: null })).status).toBe(200);
    expect(written).toMatchObject({ contact_name: null, contact_phone: '+60123456789' });

    expect((await send('PATCH', '/dp-orders/dp-1', { remark: 'gate code 12' })).status).toBe(200);
    expect(written).not.toHaveProperty('contact_name');
    expect(written).not.toHaveProperty('contact_phone');
  });

  test('an older order reads back with the number as its phone', async () => {
    const res = await send('GET', '/dp-orders/dp-1');
    expect(((await res.json()) as { dpOrder: unknown }).dpOrder).toMatchObject({ contact_name: null, contact_phone: '+60123456789' });
  });
});
