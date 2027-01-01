import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeBucket } from '../../../tests/helpers/fakeBucket';
import { fakeSb } from '../lib/fake-postgrest';
import { holdAnswer, holdCall, newItem, putBackHeld } from '../../lib/system-upgrade-held';
import type { KeptCall } from '../../lib/kept-calls';
import type { Env } from '../../types';

const audited = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); } }));
vi.mock('../../services/audit', () => ({ writeAudit: audited }));

import { keptAnswers } from './kept-answers';

const CODE = 'HC-TEST';
const staff = (permissions: string[]) => ({ id: 7, permissions, permissions_set: new Set(permissions), page_access: { 'scm.sales.orders': 'edit' } });
const HANDLER = staff(['scm.so.view_all']);
type Row = { id: string; orders: string[]; newer: boolean; event: string; why: string; details: { label: string; value: string }[] };

let env: Env;
let sb: ReturnType<typeof fakeSb>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  audited.mockClear();
  sb = fakeSb({
    wa_message_log: [],
    mfg_sales_orders: [{ doc_no: 'SO-TEST-1', linked_ac_docno: null, company_id: 1 }, { doc_no: 'SO-TEST-2', linked_ac_docno: null, company_id: 2 }],
    dp_orders: [],
  });
  env = {
    POD_BUCKET: fakeBucket().bucket, SYSTEM_UPGRADE_CODE: CODE, SYSTEM_UPGRADE_HOLD_KEYS: `1:${btoa('k'.repeat(32))}`,
    DB: { prepare: () => ({ bind: (no: string) => ({ first: async () => (no === 'HC-0001' ? { company_id: 1 } : null) }) }) },
  } as unknown as Env;
});

const ask = (path: string, companyId = 1, user = HANDLER, method = 'GET') => {
  const app = new Hono<{ Variables: Record<string, unknown> }>();
  app.use('*', async (c, next) => {
    for (const [k, v] of Object.entries({ houzsUser: user, supabase: sb, companyId, companies: [{ id: 1, code: 'HOUZS' }, { id: 2, code: '2990' }] })) c.set(k, v);
    await next();
  });
  app.route('/kept-answers', keptAnswers);
  return app.request(`/kept-answers${path}`, { method }, env);
};
const rows = async (companyId = 1, user = HANDLER) => (await (await ask('', companyId, user)).json<{ rows: Row[] }>()).rows;
const fail = async (...bodies: Record<string, unknown>[]) => {
  for (const body of bodies) {
    await holdAnswer(env, CODE, JSON.stringify(body));
    vi.setSystemTime(Date.now() + 3);
  }
  await putBackHeld(env, CODE, async () => true, { refsOf: () => [], calls: null, apply: async () => ({ finished: false, why: 'Made-up reason.', retry: false }) });
};
const confirm = (ref: string, more: Record<string, unknown> = {}) => ({ callback_id: ref, event: 'confirm', ref, ...more });

describe('customer answers that need a person, on Sales Orders', () => {
  test('each company sees its own orders; an answer about nobody\'s order goes to IT only', async () => {
    await fail(confirm('SO-TEST-1'), confirm('SO-TEST-2'), confirm('SO-TEST-404'), confirm('HC-0001', { leg: 'delivery' }));
    expect((await rows(1)).map((r) => r.orders)).toEqual([['SO-TEST-1'], ['HC-0001']]);
    expect((await rows(2)).map((r) => r.orders)).toEqual([['SO-TEST-2']]);
    const it_ = await rows(1, staff(['*']));
    expect(it_.filter((r) => r.orders.length === 0)).toHaveLength(1);
    expect(JSON.stringify(it_)).not.toContain('SO-TEST-2');
  });

  test('an answer naming orders of two companies shows each company only its own', async () => {
    await fail(confirm('SO-TEST-1', { refs: 'SO-TEST-1,SO-TEST-2' }));
    expect((await rows(1)).map((r) => r.orders)).toEqual([['SO-TEST-1']]);
  });

  test('a salesperson who sees only their own orders gets no list and may not act', async () => {
    await fail(confirm('SO-TEST-1'));
    const [{ id }] = await rows(1);
    expect(await rows(1, staff([]))).toEqual([]);
    expect((await ask(`/${id}/settled`, 1, staff([]), 'POST')).status).toBe(403);
    expect((await ask(`/${id}/settled`, 2, HANDLER, 'POST')).status).toBe(404);
    expect(await rows(1)).toHaveLength(1);
  });

  test('says what the customer answered, without the unfilled blanks', async () => {
    await fail({ callback_id: 'a', event: 'amend', ref: 'SO-TEST-1', delivery_date: '2030-02-01', reason: '{reason}' });
    expect((await rows(1))[0]).toMatchObject({ event: 'amend', details: [{ label: 'New date', value: '2030-02-01' }], why: 'Made-up reason.', newer: false });
  });

  test('once the customer answered again, the older one cannot be put in', async () => {
    await fail(confirm('SO-TEST-1'));
    const [{ id }] = await rows(1);
    sb.tables.wa_message_log.push({ id: 'x', source: 'chat-callback', doc_no: 'SO-TEST-1', company_id: 1, payload: '{"event":"amend"}', created_at: '2999-01-01T00:00:00.000Z' });
    expect((await rows(1))[0].newer).toBe(true);
    expect((await ask(`/${id}/again`, 1, HANDLER, 'POST')).status).toBe(409);
    expect((await ask(`/${id}/settled`, 1, HANDLER, 'POST')).status).toBe(200);
    expect(await rows(1)).toEqual([]);
  });

  test('changed by hand: the older answers about that order leave the list too', async () => {
    await fail(confirm('SO-TEST-1'), { callback_id: 'b', event: 'amend', ref: 'SO-TEST-1' }, { callback_id: 'c', event: 'property', ref: 'SO-TEST-1' });
    const [older, newest] = await rows(1);
    expect([older.newer, newest.newer]).toEqual([true, false]);
    await ask(`/${newest.id}/settled`, 1, HANDLER, 'POST');
    expect((await rows(1)).map((r) => r.event)).toEqual(['property']);
  });

  test('rows typed in the Delivery sheet: only for the company of that sheet, and typed by a person, never put in again', async () => {
    const call: KeptCall = {
      door: 'sheet', method: 'POST', path: '/api/delivery-sheet/updates', type: 'application/json', file: null, link: null, provisional: null, sheetCompany: '2990',
      body: JSON.stringify({ updates: [{ DocNo: 'SO-TEST-2', Remark4: '', ExpiryDate: '20/01/2030' }] }),
    };
    await holdCall(env, CODE, newItem(), call);
    await putBackHeld(env, CODE, async () => true, {
      refsOf: () => [], apply: async () => ({ finished: true }),
      calls: { refsOf: () => [], repeatable: () => true, apply: async () => ({ finished: false, why: 'Made-up reason.', retry: false }) },
    });
    expect(await rows(1)).toEqual([]);
    const [row] = await rows(2);
    expect(row).toMatchObject({
      event: 'sheet', orders: ['SO-TEST-2'], retry: false,
      details: [{ label: 'SO-TEST-2 new delivery date', value: '20/01/2030' }, { label: 'SO-TEST-2 remark', value: 'Cleared' }],
    });
    expect((await ask(`/${row.id}/settled`, 1, HANDLER, 'POST')).status).toBe(404);
    expect((await ask(`/${row.id}/again`, 2, HANDLER, 'POST')).status).toBe(409);
    expect((await ask(`/${row.id}/settled`, 2, HANDLER, 'POST')).status).toBe(200);
    expect(await rows(2)).toEqual([]);
  });

  test('put in again goes back to wait, and the press is written down', async () => {
    await fail(confirm('SO-TEST-1'));
    const [{ id }] = await rows(1);
    expect((await ask(`/${id}/again`, 1, HANDLER, 'POST')).status).toBe(200);
    expect(await rows(1)).toEqual([]);
    expect(audited).toHaveBeenCalledWith(env, expect.objectContaining({ action: 'held_answer.put_back', entityId: id, actorId: 7 }));
    const seen = vi.fn(async () => ({ finished: true as const }));
    await putBackHeld(env, CODE, async () => true, { refsOf: () => [], calls: null, apply: seen });
    expect(seen).toHaveBeenCalledTimes(1);
  });
});
