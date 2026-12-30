import type { User } from '@supabase/supabase-js';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env, Variables } from '../env';
import { fakeSb, type Row } from '../lib/fake-postgrest';

const sb = fakeSb({});
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));
vi.mock('../../services/amendmentNotify', () => ({
  notifySoAmendmentRaised: async () => {}, notifySoAmendmentResolved: async () => {}, notifyPoAmendmentRaised: async () => {}, notifySoAmendmentHandedOver: async () => {},
}));
vi.mock('../lib/so-revision', async (orig) => ({
  ...(await orig<typeof import('../lib/so-revision')>()),
  applySoAmendment: async (db: typeof sb, _id: string, _u: unknown, _c: unknown, cc: { soVersion: number } | null) => {
    Object.assign((db.tables.mfg_sales_orders as Row[])[0]!, { version: (cc?.soVersion ?? 1) + 1, address1: '88 Jalan Baru', edit_lease_token: null, edit_lease_expires_at: null });
    return { soDocNo: 'SO-1', revision: 1, addedLineIds: [] };
  },
}));
vi.mock('../lib/amendment-po-followup', () => ({ raisePoFollowUps: async () => ({ followUps: [], warnings: [] }) }));
vi.mock('../lib/autocount-outbox', () => ({ enqueueEdit: async () => {} }));
vi.mock('../lib/stock-allocation-job', () => ({ scheduleStockAllocationAfterCommand: async () => {} }));

const { approveSoCommandHandler, soAmendments } = await import('./so-amendments');

const amendment = (id: string): Row => ({
  id, so_doc_no: 'SO-1', amendment_no: `SO-1/${id}`, lane: 'DELIVERY', status: 'REQUESTED', version: 1, company_id: 1, lane_flag_note: null, requested_by: null,
  reason: 'The customer sent a new address', created_at: '2026-12-30T03:00:00.000Z', header_changes: { address1: '88 Jalan Baru' }, purchaser_ok_at: null, pair_approved_at: null,
  pair_approved_by: null, apply_lease_token: null, apply_lease_expires_at: null,
});
const so = (): Row => (sb.tables.mfg_sales_orders as Row[])[0]!;

async function press(id: string, verb: 'approve-so' | 'reject', client: unknown = sb) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    const permissions = ['scm.amendment.approve_delivery'];
    c.set('companyId', 1);
    c.set('user', { id: 'user-12', email: 'desk@houzs.test', name: 'Desk', permissions } as unknown as User);
    c.set('houzsUser', { id: 12, name: 'Desk', permissions } as unknown as Variables['houzsUser']);
    await next();
  });
  app.patch('/:id/approve-so', (c) => approveSoCommandHandler(c, client));
  app.route('/', soAmendments);
  return app.request(`/${id}/${verb}`, { method: 'PATCH', body: JSON.stringify({ reason: 'Wrong address' }), headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  sb.tables.so_amendments = [amendment('A1')];
  sb.tables.mfg_sales_orders = [{
    doc_no: 'SO-1', company_id: 1, processing_date: '2026-12-10', customer_delivery_date: '2027-01-20', debtor_name: 'Tan', address1: '12 Jalan ABC', postcode: '40000', version: 1,
    status: 'CONFIRMED', edit_lease_token: null, edit_lease_expires_at: null, salesperson_id: null, postage_converted_at: null, postage_address_status: 'TO_UPDATE',
    postage_customer_reply: { at: '2026-12-30T02:00:00.000Z', event: 'postage_amend', words: '88 Jalan Baru', problem: 'waits', fields: null, amendmentId: 'A1' },
  }];
  sb.tables.mfg_sales_order_items = [{ id: 'si-1', doc_no: 'SO-1' }];
  sb.tables.purchase_order_items = [];
  sb.tables.purchase_orders = [];
});

describe('Logistic decides on the address a customer sent in WhatsApp (owner 2026-12-30)', () => {
  it('approved: the SO is address confirmed and goes to the parcels', async () => {
    expect((await press('A1', 'approve-so')).status).toBe(200);
    expect(so()).toMatchObject({ address1: '88 Jalan Baru', postage_address_status: 'CONFIRMED', postage_converted_at: expect.any(String), postage_customer_reply: { words: '88 Jalan Baru', problem: null } });
  });

  it('rejected: the SO stays on Address to update, for staff', async () => {
    expect((await press('A1', 'reject')).status).toBe(200);
    expect(so()).toMatchObject({ address1: '12 Jalan ABC', postage_address_status: 'TO_UPDATE', postage_converted_at: null });
  });

  it('another amendment approved: the SO stays on Address to update', async () => {
    Object.assign(so().postage_customer_reply as Row, { amendmentId: 'A2' });
    expect((await press('A1', 'approve-so')).status).toBe(200);
    expect(so()).toMatchObject({ postage_address_status: 'TO_UPDATE', postage_converted_at: null });
  });

  it('answers with an error, so the approval is undone, when the SO cannot be marked', async () => {
    const broken = Object.create(sb) as typeof sb;
    broken.from = (t: string) => {
      const q = sb.from(t);
      const update = q.update.bind(q);
      q.update = (p: Row) => (t === 'mfg_sales_orders' && 'postage_address_status' in p ? { eq: () => ({ eq: async () => ({ error: { message: 'down' } }) }) } as unknown as ReturnType<typeof update> : update(p));
      return q;
    };
    expect((await press('A1', 'approve-so', broken)).status).toBe(500);
  });
});
