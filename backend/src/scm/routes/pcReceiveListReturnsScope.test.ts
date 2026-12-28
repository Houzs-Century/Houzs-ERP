import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

import { fakeSb } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

const CO = 1;

const sb = fakeSb({
  purchase_consignment_receives: [
    { id: 'r1', company_id: CO, receive_number: 'PCR-1', status: 'SUBMITTED', received_at: '2026-12-01', total_sen: 0 },
    { id: 'r2', company_id: CO, receive_number: 'PCR-2', status: 'SUBMITTED', received_at: '2026-12-02', total_sen: 0 },
  ],
  purchase_consignment_receive_items: [],
  purchase_consignment_returns: [
    { id: 't1', pc_receive_id: 'r1', company_id: CO, return_number: 'PCT-MINE', status: 'POSTED', return_date: '2026-12-05' },
    { id: 't2', pc_receive_id: 'r1', company_id: 2, return_number: 'PCT-OTHER-COMPANY', status: 'POSTED', return_date: '2026-12-06' },
    { id: 't3', pc_receive_id: 'r1', company_id: CO, return_number: 'PCT-CANCELLED', status: 'CANCELLED', return_date: '2026-12-07' },
    { id: 't4', pc_receive_id: 'r2', company_id: CO, return_number: 'PCT-ONLY-CANCELLED', status: 'CANCELLED', return_date: '2026-12-07' },
  ],
});

vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));

const { purchaseConsignmentReceives } = await import('./purchase-consignment-receives');

function app() {
  const a = new Hono<{ Bindings: Env; Variables: Variables }>();
  a.use('*', async (c, next) => {
    c.set('companyId', CO);
    c.set('houzsUser' as never, { id: 9, name: 'Acct', permissions_set: new Set(['*']) } as never);
    await next();
  });
  a.route('/', purchaseConsignmentReceives);
  return a;
}

describe('PC Receive list: PC Return No. shows live Returns of this company only', () => {
  it('lists only this company\'s Return numbers on a Receive, never another company\'s', async () => {
    const res = await app().request('/');
    expect(res.status).toBe(200);
    const body = await res.json() as { grns: Array<{ id: string; return_numbers: string[] }> };
    const r1 = body.grns.find((g) => g.id === 'r1');
    expect(r1?.return_numbers).toEqual(['PCT-MINE']);
  });

  it('leaves out a cancelled Return, so a Receive with only cancelled Returns lists none', async () => {
    const res = await app().request('/');
    expect(res.status).toBe(200);
    const body = await res.json() as { grns: Array<{ id: string; return_numbers: string[] }> };
    expect(Object.fromEntries(body.grns.map((g) => [g.id, g.return_numbers]))).toEqual({ r1: ['PCT-MINE'], r2: [] });
  });
});
