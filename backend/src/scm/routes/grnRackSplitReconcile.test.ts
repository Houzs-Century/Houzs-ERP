// Rack split reconcile on a DRAFT GRN line edit (docs/modules/grn.md — line
// racks). Editing a line's accepted qty down used to leave its rack split
// (scm.grn_item_racks) stale: the stale split silently blocked posting, and for
// a single-rack line the stale qty was invisible in the quick-view. Production
// GRN HC-GRN-2612-001, DIVAN ONLY-(K): received qty 2 on one rack, edited to
// qty_accepted 1 — the rack row still held 2, so Post failed with "The racks
// hold 2 of the 1 accepted".
//
// This drives the REAL PATCH /:id/items/:itemId handler and asserts the
// reconcile the handler now runs after a qty_accepted change on a draft:
//   1. one split row follows the new accepted qty, and the GRN posts clean;
//   2. a multi-rack split that no longer adds up is cleared (rows gone, rack_id
//      null) so the storekeeper re-splits deliberately, and posting is clean.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import { grnRackSplitPostRefusal } from '../lib/grn-line-racks';
import type { Env, Variables } from '../env';

function makeSb() {
  return Object.assign(
    fakeSb({
      grns: [{ id: 'grn-1', grn_number: 'HC-GRN-2612-001', status: 'DRAFT', company_id: 1, purchase_order_id: null, warehouse_id: 'wh-1' }],
      grn_items: [
        { id: 'li-single', company_id: 1, grn_id: 'grn-1', purchase_order_item_id: null, item_code: 'DIVAN ONLY-(K)', item_group: null, variants: null, qty_received: 2, qty_accepted: 2, unit_price_sen: 10000, discount_sen: 0, line_total_sen: 20000, rack_id: 'R7', version: 1 },
        { id: 'li-multi', company_id: 1, grn_id: 'grn-1', purchase_order_item_id: null, item_code: 'DIVAN TWO-(K)', item_group: null, variants: null, qty_received: 2, qty_accepted: 2, unit_price_sen: 10000, discount_sen: 0, line_total_sen: 20000, rack_id: null, version: 1 },
      ],
      grn_item_racks: [
        { id: 'S1', company_id: 1, grn_item_id: 'li-single', rack_id: 'R7', qty: 2 },
        { id: 'S2', company_id: 1, grn_item_id: 'li-multi', rack_id: 'RA', qty: 1 },
        { id: 'S3', company_id: 1, grn_item_id: 'li-multi', rack_id: 'RB', qty: 1 },
      ],
      warehouse_racks: [
        { id: 'R7', company_id: 1, rack: 'R7.1', warehouse_id: 'wh-1' },
        { id: 'RA', company_id: 1, rack: 'RA.1', warehouse_id: 'wh-1' },
        { id: 'RB', company_id: 1, rack: 'RB.1', warehouse_id: 'wh-1' },
      ],
      entity_audit_log: [],
    }),
    { rpc: async () => ({ data: true, error: null }) },
  );
}

let sb: ReturnType<typeof makeSb>;

vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));

const CALLER = {
  id: '7', email: 'store@houzs.test', app_metadata: {},
  user_metadata: { name: 'Store' }, aud: 'authenticated', created_at: '',
} as unknown as User;

const { grns } = await import('./grns');

function patchLine(itemId: string, body: Record<string, unknown>) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('user', CALLER);
    c.set('companyId', 1);
    c.set('houzsUser', { id: 5 } as never);
    c.set('supabase', sb as never);
    await next();
  });
  app.route('/', grns);
  return app.request(`/grn-1/items/${itemId}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}

const racksOf = (itemId: string) => sb.tables.grn_item_racks.filter((r) => r.grn_item_id === itemId);
const lineRow = (itemId: string) => sb.tables.grn_items.find((r) => r.id === itemId) as Row;

beforeEach(() => { sb = makeSb(); });

describe('PATCH grn line — rack split reconciled when accepted qty drops', () => {
  it('a single-rack split follows the new accepted qty, and the GRN posts clean', async () => {
    const res = await patchLine('li-single', { qty: 1 });
    expect(res.status).toBe(200);
    expect(lineRow('li-single').qty_accepted).toBe(1);

    expect(racksOf('li-single').map((r) => [r.rack_id, r.qty])).toEqual([['R7', 1]]);
    expect(lineRow('li-single').rack_id).toBe('R7');

    expect(await grnRackSplitPostRefusal(sb, 'grn-1', 1)).toBeNull();
  });

  it('a multi-rack split that no longer adds up is cleared for a deliberate re-split', async () => {
    const res = await patchLine('li-multi', { qty: 1 });
    expect(res.status).toBe(200);
    expect(lineRow('li-multi').qty_accepted).toBe(1);

    expect(racksOf('li-multi')).toEqual([]);
    expect(lineRow('li-multi').rack_id).toBeNull();

    expect(await grnRackSplitPostRefusal(sb, 'grn-1', 1)).toBeNull();
  });

  it('leaves another company\'s split untouched (reconcile stays company-scoped)', async () => {
    sb.tables.grn_item_racks.push({ id: 'X1', company_id: 2, grn_item_id: 'li-single', rack_id: 'R7', qty: 2 });
    const res = await patchLine('li-single', { qty: 1 });
    expect(res.status).toBe(200);
    expect(sb.tables.grn_item_racks.find((r) => r.id === 'X1')?.qty).toBe(2);
  });
});
