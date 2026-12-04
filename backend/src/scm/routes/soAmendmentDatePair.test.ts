/* Owner 2026-12-04, HC-SO-012127 A10 / A11 (「应该是两个人都approve啊？不是顺着
 * approve？」). The order had no dates and a live PO; sales asked for both the
 * Processing Date (A10, Purchaser) and the Delivery Date (A11, Logistic). Each
 * half alone would leave the order with one date, so the approve-time pair
 * check refused both and neither could ever be approved. Pinned here:
 *
 *  · either desk approves first: recorded, nothing applied, "waiting for";
 *  · the second approval applies BOTH, the recorded half first, and the PO
 *    follow-up is raised once, for the LINES half;
 *  · a sibling rejected / withdrawn after one half was approved voids it;
 *  · a split whose halves stand alone applies each on its own, as before.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

const sb = fakeSb({});
const audits: Array<{ action: string; note?: string }> = [];
const applied: string[] = [];
const followUpsFor: string[] = [];
const notices: Array<{ amendmentNo: string; outcome: string; reason?: string }> = [];

vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));
vi.mock('../lib/so-audit', () => ({
  recordSoAudit: async (_sb: unknown, a: { action: string; note?: string }) => { audits.push(a); },
}));
vi.mock('../../services/amendmentNotify', () => ({
  notifySoAmendmentResolved: async (_env: unknown, n: { amendmentNo: string; outcome: string; reason?: string }) => { notices.push(n); },
  notifyPoAmendmentRaised: async () => {},
  notifySoAmendmentHandedOver: async () => {},
}));
vi.mock('../lib/so-revision', async (orig) => ({
  ...(await orig<typeof import('../lib/so-revision')>()),
  // The real apply bumps the SO version and releases its lease; so does this.
  applySoAmendment: async (db: typeof sb, id: string, _u: unknown, _c: unknown, cc: { soVersion: number } | null) => {
    applied.push(id);
    const so = (db.tables.mfg_sales_orders as Row[])[0]!;
    Object.assign(so, { version: (cc?.soVersion ?? 1) + 1, edit_lease_token: null, edit_lease_expires_at: null });
    return { soDocNo: DOC, revision: applied.length, addedLineIds: [] };
  },
}));
vi.mock('../lib/amendment-po-followup', () => ({
  raisePoFollowUps: async (_sb: unknown, _c: unknown, a: { soAmendmentId: string }) => {
    followUpsFor.push(a.soAmendmentId);
    return { followUps: [], warnings: [] };
  },
}));
vi.mock('../lib/autocount-outbox', () => ({ enqueueEdit: async () => {} }));
vi.mock('../lib/stock-allocation-job', () => ({ scheduleStockAllocationAfterCommand: async () => {} }));

const { soAmendments, approveSoCommandHandler } = await import('./so-amendments');

const DOC = 'HC-SO-012127';
const am = (id: string, lane: string, header_changes: Row, at: string): Row => ({
  id, so_doc_no: DOC, amendment_no: `${DOC}/${id}`, lane, status: 'REQUESTED', version: 1, company_id: 1,
  lane_flag_note: null, requested_by: 'staff-sales', reason: 'Set the dates', created_at: at,
  header_changes, purchaser_ok_at: null, pair_approved_at: null, pair_approved_by: null,
  apply_lease_token: null, apply_lease_expires_at: null,
});

function appFor(userId: number, permissions: string[]) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('companyId', 1);
    c.set('user', { id: `user-${userId}`, email: 'desk@houzs.test', name: 'Desk', permissions } as unknown as User);
    c.set('houzsUser', { id: userId, name: 'Desk', permissions } as unknown as Variables['houzsUser']);
    await next();
  });
  app.patch('/:id/approve-so', (c) => approveSoCommandHandler(c, sb));
  app.onError((e, c) => c.json({ error: e.message }, 500));
  app.route('/', soAmendments);
  return app;
}
const PURCHASER = { id: 11, perms: ['scm.amendment.approve_lines'] };
const LOGISTIC = { id: 12, perms: ['scm.amendment.approve_delivery'] };
const call = (who: { id: number; perms: string[] }, id: string, verb: string, body?: unknown) =>
  appFor(who.id, who.perms).request(`/${id}/${verb}`, {
    method: 'PATCH', ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
  });
const json = async (res: Response) => (await res.json()) as Record<string, unknown>;
const row = (id: string) => (sb.tables.so_amendments as Row[]).find((r) => r.id === id)!;

function seed(so: { processing_date: string | null; customer_delivery_date: string | null }, a10: Row, a11: Row) {
  sb.tables.so_amendments = [
    am('A10', 'LINES', a10, '2026-12-03T03:00:00.000Z'),
    am('A11', 'DELIVERY', a11, '2026-12-03T03:00:00.400Z'),
  ];
  sb.tables.mfg_sales_orders = [{
    doc_no: DOC, company_id: 1, ...so, debtor_name: 'Customer', address1: 'Jalan 1', postcode: '81100',
    version: 1, status: 'CONFIRMED', edit_lease_token: null, edit_lease_expires_at: null, salesperson_id: null,
  }];
  // A live PO, as on HC-SO-012127.
  sb.tables.mfg_sales_order_items = [{ id: 'si-1', doc_no: DOC }];
  sb.tables.purchase_order_items = [{ so_item_id: 'si-1', purchase_order_id: 'po-1' }];
  sb.tables.purchase_orders = [{ id: 'po-1', po_number: 'PO-2612-001', status: 'SUBMITTED' }];
}
const seed012127 = () => seed({ processing_date: null, customer_delivery_date: null },
  { processingDate: '2026-12-10' }, { customerDeliveryDate: '2026-12-20' });

beforeEach(() => {
  audits.length = 0; applied.length = 0; followUpsFor.length = 0; notices.length = 0;
  seed012127();
});

describe('HC-SO-012127: both desks approve, in any order', () => {
  it('Purchaser first, then Logistic: recorded, then both dates apply together', async () => {
    const first = await call(PURCHASER, 'A10', 'approve-so');
    expect(first.status).toBe(200);
    const body = await json(first);
    expect((body.waitingFor as { message: string }).message).toBe('Approved - waiting for Logistic to approve the Delivery Date');
    expect(applied).toEqual([]);
    expect(row('A10').status).toBe('REQUESTED');
    expect(row('A10').pair_approved_at).toBeTruthy();
    expect(row('A10').pair_approved_by).toBe('user-11');
    expect(row('A11').version).toBe(2);
    expect(audits.map((a) => a.action)).toEqual(['AMENDMENT_PAIR_APPROVED']);

    const again = await call(PURCHASER, 'A10', 'approve-so');
    expect(again.status).toBe(409);
    expect((await json(again)).error).toBe('pair_already_approved');

    const second = await call(LOGISTIC, 'A11', 'approve-so');
    expect(second.status).toBe(200);
    expect(((await json(second)).appliedWith as { amendmentNo: string }).amendmentNo).toBe(`${DOC}/A10`);
    expect(applied).toEqual(['A10', 'A11']);
    expect(row('A10').status).toBe('SO_APPROVED');
    expect(row('A11').status).toBe('SO_APPROVED');
    expect(row('A10').so_approved_by).toBe('user-11');
    expect(row('A11').so_approved_by).toBe('user-12');
    expect(followUpsFor).toEqual(['A10']);
  });

  it('Logistic first, then Purchaser: the same', async () => {
    const first = await call(LOGISTIC, 'A11', 'approve-so');
    expect(first.status).toBe(200);
    expect(((await json(first)).waitingFor as { message: string }).message)
      .toBe('Approved - waiting for Purchaser to approve the Processing Date');
    expect(applied).toEqual([]);

    const second = await call(PURCHASER, 'A10', 'approve-so');
    expect(second.status).toBe(200);
    expect(applied).toEqual(['A11', 'A10']);
    expect(row('A10').status).toBe('SO_APPROVED');
    expect(row('A11').status).toBe('SO_APPROVED');
    expect(followUpsFor).toEqual(['A10']);
  });

  it('the job card names the pair and the waiting desk', async () => {
    await call(PURCHASER, 'A10', 'approve-so');
    const res = await appFor(PURCHASER.id, [...PURCHASER.perms, 'scm.so.view_all']).request('/A10');
    const body = await json(res);
    expect(body.datePair).toMatchObject({ siblingId: 'A11', siblingLane: 'DELIVERY', waitingText: 'Approved - waiting for Logistic to approve the Delivery Date' });
  });

  it('the pair cannot be passed to the other desk once one half is recorded', async () => {
    await call(PURCHASER, 'A10', 'approve-so');
    const res = await call(PURCHASER, 'A10', 'flag-lane', { note: 'not mine' });
    expect(res.status).toBe(409);
  });
});

describe('the waiting sibling closes without approval', () => {
  it('rejected after one half was approved: the approved half is voided, nothing applied', async () => {
    await call(PURCHASER, 'A10', 'approve-so');
    const res = await call(LOGISTIC, 'A11', 'reject', { reason: 'Customer not ready' });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect((body.voided as { id: string }).id).toBe('A10');
    expect(row('A11').status).toBe('REJECTED');
    expect(row('A10').status).toBe('REJECTED');
    expect(String(row('A10').rejection_reason)).toMatch(/Re-request both dates together/);
    expect(applied).toEqual([]);
    expect(notices.some((n) => n.amendmentNo === `${DOC}/A10` && n.outcome === 'rejected')).toBe(true);
  });

  it('withdrawn after one half was approved: the same', async () => {
    await call(LOGISTIC, 'A11', 'approve-so');
    const res = await call(PURCHASER, 'A10', 'withdraw', { reason: 'Wrong date' });
    expect(res.status).toBe(200);
    expect(row('A11').status).toBe('REJECTED');
    expect(applied).toEqual([]);
  });

  it('rejecting a half whose sibling was never approved voids nothing', async () => {
    const res = await call(LOGISTIC, 'A11', 'reject', { reason: 'No' });
    expect(res.status).toBe(200);
    expect((await json(res)).voided).toBeUndefined();
    expect(row('A10').status).toBe('REQUESTED');
  });
});

describe('a split whose halves stand alone is unchanged', () => {
  it('each half applies on its own approval', async () => {
    seed({ processing_date: '2026-12-10', customer_delivery_date: '2026-12-20' },
      { processingDate: '2026-12-11' }, { customerDeliveryDate: '2026-12-22' });
    sb.tables.purchase_orders = [];
    const first = await call(LOGISTIC, 'A11', 'approve-so');
    expect(first.status).toBe(200);
    expect((await json(first)).waitingFor).toBeUndefined();
    expect(applied).toEqual(['A11']);
    expect(row('A11').status).toBe('SO_APPROVED');
    expect(row('A10').status).toBe('REQUESTED');
  });
});
