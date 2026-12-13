/* The red count on the "Sales Order Amendment" sidebar entry (owner 2026-09-09:
 * "根据目前还有多少单需要被审批 — 在需要审批人员账号显示").
 *
 * The number has one job and two ways to be useless:
 *
 *  · TOO BIG. If it counted every open amendment rather than the ones this
 *    caller can sign, a purchaser would carry logistics' backlog on their menu
 *    forever. It never goes down no matter what they approve, so they stop
 *    reading it — and the badge is then worse than nothing, because the real
 *    number is hidden inside a wrong one.
 *
 *  · SHOWN TO THE WRONG PEOPLE. "在需要审批人员账号显示" is enforced by the count
 *    itself: someone with no approve key gets 0, and the badge renders nothing
 *    at 0. There is deliberately no second visibility rule in the frontend to
 *    keep in step with this one.
 *
 * Both are decided here, in SQL, from the same LANE_APPROVE_KEY table the
 * approval gate reads — so the badge and the button can never disagree about
 * whose work it is.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';

import { fakeSb, type Row } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

const sb = fakeSb({ so_amendments: [] });

vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));

const { soAmendments } = await import('./so-amendments');

const ROWS = (): Row[] => [
  { id: 'a1', lane: 'LINES',    status: 'REQUESTED',   company_id: 1 },
  { id: 'a2', lane: 'LINES',    status: 'REQUESTED',   company_id: 1 },
  { id: 'a3', lane: 'DELIVERY', status: 'REQUESTED',   company_id: 1 },
  { id: 'a4', lane: null,       status: 'REQUESTED',   company_id: 1 },
  { id: 'a5', lane: 'LINES',    status: 'SO_APPROVED', company_id: 1 },
  { id: 'a6', lane: 'DELIVERY', status: 'REJECTED',    company_id: 1 },
];

function appFor(permissions: string[]) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('companyId', 1);
    c.set('user', {
      id: 7, email: 'desk@houzs.test', name: 'Desk', permissions,
    } as unknown as User);
    await next();
  });
  app.route('/', soAmendments);
  return app;
}

async function countFor(permissions: string[]): Promise<number> {
  const res = await appFor(permissions).request('/pending-count');
  expect(res.status).toBe(200);
  return ((await res.json()) as { count: number }).count;
}

beforeEach(() => { sb.tables.so_amendments = ROWS(); });

describe('GET /so-amendments/pending-count', () => {
  it('counts only the lane the caller can actually sign', async () => {
    expect(await countFor(['scm.amendment.approve_lines'])).toBe(2);
    expect(await countFor(['scm.amendment.approve_delivery'])).toBe(1);
  });

  it('adds both lanes for someone who signs both', async () => {
    expect(
      await countFor(['scm.amendment.approve_lines', 'scm.amendment.approve_delivery']),
    ).toBe(3);
  });

  it('answers 0 for the WILDCARD holder — the Owner account carries no badge', async () => {
    /* Owner ruling 2026-09-09, after the notice and the badge disagreed in
       production: `*` opens every gate, so hasHouzsPerm says yes and the Owner
       account was carrying every desk's backlog on its menu while the bell —
       which already excluded the wildcard — said nothing. One rule now. The
       wildcard holder can still approve anything and still sees every row
       inside the module; they are simply not told it is theirs. */
    expect(await countFor(['*'])).toBe(0);
    expect(await countFor(['*', 'scm.amendment.approve_lines'])).toBe(2);
  });

  it('answers 0 for someone who cannot approve — the badge never renders', async () => {
    expect(await countFor(['scm.amendment.create'])).toBe(0);
    expect(await countFor([])).toBe(0);
  });

  it('counts the legacy lane-NULL backlog for the legacy key holder', async () => {
    expect(await countFor(['scm.amendment.approve_so'])).toBe(1);
    expect(await countFor(['scm.amendment.approve_lines', 'scm.amendment.approve_so'])).toBe(3);
  });

  it('on Postgres asks one SQL count for the lanes the caller signs, and reads nothing through PostgREST', async () => {
    const sent: unknown[][] = [];
    const DB = { prepare: () => ({ bind: (...args: unknown[]) => ({ first: async () => { sent.push(args); return { n: 4 }; } }) }) };
    sb.tables.so_amendments = [];
    const res = await appFor(['scm.amendment.approve_lines', 'scm.amendment.approve_delivery'])
      .request('/pending-count', undefined, { DATABASE_URL: 'postgres://x', DB });
    expect(((await res.json()) as { count: number }).count).toBe(4);
    expect(sent).toEqual([['1', 'LINES,DELIVERY', false]]);
  });

  it('never counts a resolved amendment', async () => {
    sb.tables.so_amendments = ROWS().filter((r) => r.status !== 'REQUESTED');
    expect(await countFor(['scm.amendment.approve_lines', 'scm.amendment.approve_delivery'])).toBe(0);
  });
});
