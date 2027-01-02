/* Delivery Problems (owner 2026-12-08), route-level over the in-memory PostgREST
 * fake with supabaseAuth stubbed to a passthrough: who may decide or switch,
 * that every read and write stays in the active company, and what the list
 * shows Operation. The decisions themselves are tested in
 * lib/delivery-problems.test.ts. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { SupabaseClient, User } from '@supabase/supabase-js';

import { fakeSb } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));
vi.mock('../lib/my-time', async (orig) => ({ ...(await orig<Record<string, unknown>>()), todayMyt: () => '2026-12-20' }));
const countProblemDelivered = vi.fn();
const markProblemRescheduled = vi.fn();
vi.mock('../lib/delivery-problem-actions', () => ({
  countProblemDelivered: (...a: unknown[]) => countProblemDelivered(...a),
  markProblemRescheduled: (...a: unknown[]) => markProblemRescheduled(...a),
}));

const { deliveryProblems } = await import('./delivery-problems');

const CO_A = 1;
const CO_B = 2;
const CALLER = { id: 'staff-uuid', email: 'x@houzs.test', app_metadata: {}, user_metadata: {}, aud: 'authenticated', created_at: '' } as unknown as User;

type Caller = { perms?: string[]; capabilities?: string[]; sales?: boolean };
let tables: Record<string, Array<Record<string, unknown>>>;
let onTheWay: Array<Record<string, unknown>>;
let onTheWayReads: unknown[][];

const NAMES: Record<number, string> = { 7: 'Driver Ali', 9: 'Ops Mei' };
const CASE_STAGE: Record<number, string> = { 32: 'completed' };
const env = {
  DB: {
    prepare: (sql: string) => ({
      bind: (...ids: number[]) => ({
        all: async () => {
          if (sql.includes('FROM scm.delivery_orders')) {
            onTheWayReads.push(ids);
            return { results: onTheWay };
          }
          return {
            results: sql.includes('FROM users')
              ? ids.map((id) => ({ id, name: NAMES[id] ?? null }))
              : ids.map((id) => ({ id, stage: CASE_STAGE[id] ?? 'In progress' })),
          };
        },
      }),
    }),
  },
} as unknown as Env;

function app(who: Caller) {
  const sb = fakeSb(tables);
  const a = new Hono<{ Bindings: Env; Variables: Variables }>();
  a.use('*', async (c, next) => {
    c.set('user', CALLER);
    c.set('companyId', CO_A as Variables['companyId']);
    c.set('allowedCompanyIds', [CO_A, CO_B] as Variables['allowedCompanyIds']);
    c.set('supabase', sb as unknown as SupabaseClient);
    c.set('houzsUser', {
      id: 9, name: 'Ops Mei',
      permissions: who.perms ?? [], permissions_set: new Set(who.perms ?? []),
      position_capabilities: who.capabilities ?? [],
      ...(who.sales ? { position_name: 'Sales Executive', department_name: 'Sales' } : {}),
    } as unknown as Variables['houzsUser']);
    await next();
  });
  a.route('/delivery-problems', deliveryProblems);
  return a;
}

const call = (who: Caller, path: string, init?: RequestInit) => app(who).request(`/delivery-problems${path}`, init, env);
const send = (who: Caller, method: string, path: string, body: unknown) =>
  call(who, path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const OPS: Caller = { capabilities: ['scm.do.problems'] };
const FINANCE: Caller = { perms: ['scm.payment_voucher.post'] };

const issue = (over: Record<string, unknown>) => ({
  id: 'iss', company_id: CO_A, delivery_order_id: 'do-1', do_number: 'HC-DO-001', so_doc_no: 'HC-SO-001',
  kinds: ['gate_shut'], note: null, photo_keys: [], assr_case_id: null, assr_no: null, reported_by: 7,
  reported_at: '2026-12-20T03:00:00Z', holds_invoice: true, resolution: null, resolved_at: null, resolved_by: null, resolution_note: null,
  ...over,
});

const unpressedRow = (id: string, over: Record<string, unknown> = {}) => ({
  id, do_number: `HC-DO-${id}`, so_doc_no: `HC-SO-${id}`, debtor_name: 'Chong', status: 'LOADED', local_total_sen: 250000,
  do_date: '2026-12-15', customer_delivery_date: '2026-12-17', amended_delivery_date: null, so_amended_delivery_date: null,
  customer_state: 'Johor', customer_country: 'Malaysia', salesperson_id: 'rep-other',
  driver: 'Driver Ali', plate: 'AAA1', own_lorry: false, transporter: 'Carrier One', ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  onTheWay = [];
  onTheWayReads = [];
  tables = {
    acc_company_settings: [
      { company_id: CO_A, delivery_invoice_flow_enabled: true, delivery_invoice_flow_from: '2026-12-15' },
      { company_id: CO_B, delivery_invoice_flow_enabled: false, delivery_invoice_flow_from: null },
    ],
    delivery_problem_reasons: [
      { company_id: CO_A, code: 'gate_shut', label: 'Gate shut', needs_note: false, active: true, sort_order: 1 },
      { company_id: CO_B, code: 'gate_shut', label: '2990 words', needs_note: false, active: true, sort_order: 1 },
    ],
    delivery_issues: [
      issue({ id: 'held' }),
      issue({ id: 'after', holds_invoice: false, delivery_order_id: 'do-2', do_number: 'HC-DO-002', kinds: ['not_delivered'] }),
      issue({ id: 'waiting-case', assr_case_id: 31, assr_no: 'ASSR/2612-001' }),
      issue({ id: 'counted', resolution: 'counted', resolved_at: '2026-12-20T05:00:00Z', resolved_by: 9 }),
      issue({ id: 'other-co', company_id: CO_B, delivery_order_id: 'do-9', do_number: '2990-DO-009' }),
      issue({ id: 'no-do', delivery_order_id: null }),
    ],
    delivery_orders: [
      { id: 'do-1', company_id: CO_A, status: 'DISPATCHED', debtor_name: 'Wong', so_doc_no: 'HC-SO-001', do_number: 'HC-DO-001', pod_r2_key: 'slips/x.jpg' },
      { id: 'do-2', company_id: CO_A, status: 'DELIVERED', debtor_name: 'Tan', so_doc_no: 'HC-SO-001', do_number: 'HC-DO-002', pod_r2_key: 'slips/y.jpg' },
      { id: 'do-3', company_id: CO_A, status: 'DELIVERED', debtor_name: 'Lim', so_doc_no: 'HC-SO-003', do_number: 'HC-DO-003', pod_r2_key: null,
        delivered_at: '2026-12-16T04:00:00Z', customer_delivered_date: '2026-12-16' },
      { id: 'do-4', company_id: CO_A, status: 'DELIVERED', debtor_name: 'Old', so_doc_no: 'HC-SO-004', do_number: 'HC-DO-004', pod_r2_key: null,
        delivered_at: '2026-12-01T04:00:00Z', customer_delivered_date: '2026-12-01' },
      { id: 'do-9', company_id: CO_B, status: 'DISPATCHED', debtor_name: 'Other', so_doc_no: '2990-SO-009', do_number: '2990-DO-009', pod_r2_key: null,
        delivered_at: '2026-12-18T04:00:00Z' },
    ],
    sales_invoices: [
      { company_id: CO_A, so_doc_no: 'HC-SO-001', invoice_number: 'HC-SI-001', status: 'POSTED' },
      { company_id: CO_A, so_doc_no: 'HC-SO-001', invoice_number: 'HC-SI-002', status: 'DRAFT' },
      { company_id: CO_B, so_doc_no: 'HC-SO-001', invoice_number: '2990-SI-001', status: 'POSTED' },
    ],
  };
});

describe('GET /config', () => {
  it('reads the active company\'s switch and list, and says what the caller may do', async () => {
    const res = await call(OPS, '/config');
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      flow: { enabled: true, fromDate: '2026-12-15', activeToday: true },
      reasons: [{ code: 'gate_shut', label: 'Gate shut' }],
      customReasons: true, canSettle: true, canSwitch: false,
    });
    const fin = await (await call(FINANCE, '/config')).json() as Record<string, unknown>;
    expect(fin).toMatchObject({ canSettle: false, canSwitch: true });
  });
});

describe('PUT /flow', () => {
  it('only Finance switches it, and only for the active company', async () => {
    const refused = await send(OPS, 'PUT', '/flow', { enabled: false, fromDate: null });
    expect(refused.status).toBe(403);
    expect(tables.acc_company_settings!.find((r) => r.company_id === CO_A)!.delivery_invoice_flow_enabled).toBe(true);

    const ok = await send(FINANCE, 'PUT', '/flow', { enabled: false, fromDate: null });
    expect(ok.status).toBe(200);
    expect(tables.acc_company_settings!.find((r) => r.company_id === CO_A)!.delivery_invoice_flow_enabled).toBe(false);
    expect(tables.acc_company_settings!.find((r) => r.company_id === CO_B)!.delivery_invoice_flow_enabled).toBe(false);
  });

  it('a start day in the past is refused', async () => {
    tables.acc_company_settings = [];
    const res = await send(FINANCE, 'PUT', '/flow', { enabled: true, fromDate: '2026-12-19' });
    expect(res.status).toBe(400);
    expect(tables.acc_company_settings).toEqual([]);
  });
});

describe('PUT /reasons', () => {
  it('needs the config-write cohort', async () => {
    const res = await send(OPS, 'PUT', '/reasons', { reasons: [{ code: 'gate_shut', label: 'Gate locked', needsNote: false, active: true }] });
    expect(res.status).toBe(403);
    expect(tables.delivery_problem_reasons!.find((r) => r.company_id === CO_A)!.label).toBe('Gate shut');
  });

  it('renames in the active company only', async () => {
    const res = await send({ perms: ['scm.config.write'] }, 'PUT', '/reasons', {
      reasons: [{ code: 'gate_shut', label: 'Gate locked', needsNote: false, active: true }],
    });
    expect(res.status).toBe(200);
    expect(tables.delivery_problem_reasons!.find((r) => r.company_id === CO_A)!.label).toBe('Gate locked');
    expect(tables.delivery_problem_reasons!.find((r) => r.company_id === CO_B)!.label).toBe('2990 words');
  });
});

describe('GET / — the list Operation decides from', () => {
  it('open: the active company\'s undecided reports, in its words, with the order\'s live invoices', async () => {
    const res = await call(OPS, '?state=open');
    expect(res.status).toBe(200);
    const body = await res.json() as { problems: Array<Record<string, unknown>>; noPhoto: Array<Record<string, unknown>>; canSettle: boolean };
    expect(body.problems.map((p) => p.id).sort()).toEqual(['after', 'held', 'waiting-case']);
    expect(body.problems.find((p) => p.id === 'waiting-case')).toMatchObject({ state: 'waiting_case', caseNo: 'ASSR/2612-001', caseStage: 'In progress' });
    const held = body.problems.find((p) => p.id === 'held')!;
    expect(held).toMatchObject({
      state: 'decide', holdsInvoice: true, doStatus: 'DISPATCHED', customer: 'Wong', labels: ['Gate shut'],
      reportedBy: 'Driver Ali', invoiceNumbers: ['HC-SI-001'],
    });
    expect(body.problems.find((p) => p.id === 'after')).toMatchObject({ labels: ['Not delivered, goods back on lorry'], customer: 'Tan' });
    expect(body.canSettle).toBe(true);
    expect(body.noPhoto).toEqual([{ doId: 'do-3', doNumber: 'HC-DO-003', soDocNo: 'HC-SO-003', customer: 'Lim', deliveredDay: '2026-12-16' }]);
  });

  it('a Problem whose service case is closed waits for Operation again, not for the case', async () => {
    tables.delivery_issues = [issue({ id: 'case-closed', assr_case_id: 32, assr_no: 'ASSR/2612-002' })];
    const body = await (await call(OPS, '?state=open')).json() as { problems: Array<Record<string, unknown>> };
    expect(body.problems).toHaveLength(1);
    expect(body.problems[0]).toMatchObject({ id: 'case-closed', state: 'decide', caseStage: 'completed' });
  });

  it('a delivery Operation already counted is not asked for a photo again', async () => {
    tables.delivery_issues!.push(issue({ id: 'do3-counted', delivery_order_id: 'do-3', resolution: 'counted' }));
    const body = await (await call(OPS, '?state=open')).json() as { noPhoto: unknown[] };
    expect(body.noPhoto).toEqual([]);
  });

  it('done: the decided ones, with who decided', async () => {
    const body = await (await call(OPS, '?state=done')).json() as { problems: Array<Record<string, unknown>>; noPhoto: unknown[] };
    expect(body.problems.map((p) => p.id)).toEqual(['counted']);
    expect(body.problems[0]).toMatchObject({ state: 'handled', resolution: 'counted', resolvedBy: 'Ops Mei' });
    expect(body.noPhoto).toEqual([]);
  });

  it('a complaint after delivery that has its service case is done, with the case and its stage', async () => {
    tables.delivery_issues = [issue({ id: 'waiting-case', assr_case_id: 31, assr_no: 'ASSR/2612-001', holds_invoice: false })];
    const open = await (await call(OPS, '?state=open')).json() as { problems: unknown[] };
    const done = await (await call(OPS, '?state=done')).json() as { problems: Array<Record<string, unknown>> };
    expect(open.problems).toEqual([]);
    expect(done.problems[0]).toMatchObject({ caseId: 31, caseNo: 'ASSR/2612-001', caseStage: 'In progress' });
  });
});

describe('GET / — deliveries whose day passed with nobody pressing Delivered', () => {
  type Listed = { unpressed: Array<Record<string, unknown>> };
  beforeEach(() => {
    onTheWay = [unpressedRow('61'), unpressedRow('62', { customer_delivery_date: '2026-12-20' })];
    tables.delivery_orders!.push(
      { id: '61', company_id: CO_A, status: 'LOADED', do_number: 'HC-DO-61' },
      { id: '62', company_id: CO_A, status: 'LOADED', do_number: 'HC-DO-62' },
    );
    tables.delivery_order_items = [
      { id: 'di-61', delivery_order_id: '61', item_code: 'BED', qty: 1, unit_price_sen: 250000, discount_sen: 0 },
      { id: 'di-62', delivery_order_id: '62', item_code: 'BED', qty: 1, unit_price_sen: 250000, discount_sen: 0 },
    ];
  });

  it('to decide: the active company\'s, due since the flow started and before today', async () => {
    const body = await (await call(OPS, '?state=open')).json() as Listed;
    expect(onTheWayReads).toEqual([[String(CO_A), '2026-12-15']]);
    expect(body.unpressed).toEqual([{
      doId: '61', doNumber: 'HC-DO-61', soDocNo: 'HC-SO-61', customer: 'Chong', status: 'LOADED', dueDay: '2026-12-17',
      amountSen: 250000, driver: 'Driver Ali', lorryPlate: 'AAA1', transporter: 'Carrier One', ownLorry: false,
    }]);
  });

  it('a salesperson gets their own deliveries only', async () => {
    tables.staff = [{ id: 'rep-me', user_id: 9 }];
    expect((await (await call({ sales: true }, '?state=open')).json() as Listed).unpressed).toEqual([]);
  });

  it('decided, or a company whose flow is off: nothing is read', async () => {
    expect((await (await call(OPS, '?state=done')).json() as Listed).unpressed).toEqual([]);
    tables.acc_company_settings![0]!.delivery_invoice_flow_enabled = false;
    expect((await (await call(OPS, '?state=open')).json() as Listed).unpressed).toEqual([]);
    expect(onTheWayReads).toEqual([]);
  });
});

describe('POST decisions', () => {
  it('count-delivered needs the Delivery problems capability', async () => {
    const res = await send(FINANCE, 'POST', '/held/count-delivered', {});
    expect(res.status).toBe(403);
    expect(countProblemDelivered).not.toHaveBeenCalled();
  });

  it('count-delivered decides in the active company and answers with the invoice raised', async () => {
    countProblemDelivered.mockResolvedValue({ ok: true, invoice: { ok: true, status: 'invoiced', invoiceNumber: 'HC-SI-010' } });
    const res = await send(OPS, 'POST', '/held/count-delivered', { note: '  customer confirmed  ' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, invoiceNumber: 'HC-SI-010', invoiceStatus: 'invoiced' });
    expect(countProblemDelivered.mock.calls[0]![2]).toMatchObject({ companyId: CO_A, id: 'held', byUserId: 9, note: 'customer confirmed' });
  });

  it('a refusal from the decision is passed on with its status', async () => {
    countProblemDelivered.mockResolvedValue({ ok: false, status: 409, error: 'already_settled', reason: 'Someone already settled this report. Refresh the list.' });
    const res = await send(OPS, 'POST', '/held/count-delivered', {});
    expect(res.status).toBe(409);
  });

  it('rescheduled needs the capability and decides in the active company', async () => {
    expect((await send(FINANCE, 'POST', '/held/rescheduled', {})).status).toBe(403);
    markProblemRescheduled.mockResolvedValue({ ok: true });
    const res = await send(OPS, 'POST', '/held/rescheduled', {});
    expect(res.status).toBe(200);
    expect(markProblemRescheduled.mock.calls[0]![1]).toMatchObject({ companyId: CO_A, id: 'held', byUserId: 9, note: null });
  });
});
