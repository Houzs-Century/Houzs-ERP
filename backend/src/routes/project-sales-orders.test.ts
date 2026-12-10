import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { Env, Variables } from '../scm/env';
import { fakeSb } from '../scm/lib/fake-postgrest';

vi.mock('../scm/lib/salesScope', () => ({
  resolveSalesScopeIds: vi.fn(async (_sb: unknown, _env: unknown, _uid: unknown, canViewAll: boolean) =>
    canViewAll ? null : ['staff-a']),
  applySoScope: (q: { in(col: string, vals: unknown[]): unknown }, ids: string[] | null) =>
    ids ? q.in('salesperson_id', ids) : q,
}));

const { projectSalesOrdersHandler, projectSalesOrderTotals } = await import('./project-sales-orders');

type Row = Record<string, unknown>;
type Caller = { accessLevel: 'full' | 'partial'; position: string | null; perms: string[] };

function harness(tables: Record<string, Row[]>, caller: Caller) {
  const sb = fakeSb(tables, {});
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('supabase', sb as unknown as Variables['supabase']);
    c.set('companyId', 1 as Variables['companyId']);
    c.set('access_level', caller.accessLevel);
    c.set('houzsUser', {
      id: 9, name: 'Tester', position_name: caller.position, permissions_set: new Set(caller.perms),
    } as unknown as Variables['houzsUser']);
    await next();
  });
  app.get('/project-sales-orders/:projectId', projectSalesOrdersHandler);
  return app;
}

const NO_SHOWROOM_DB = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) };
const get = (app: Hono<{ Bindings: Env; Variables: Variables }>, id: string) =>
  app.request(`/project-sales-orders/${id}`, undefined, { DB: NO_SHOWROOM_DB } as unknown as Env);

const DIRECTOR: Caller = { accessLevel: 'full', position: 'Sales Director', perms: [] };
const REP: Caller = { accessLevel: 'partial', position: 'Sales Executive', perms: [] };

const TABLES: Record<string, Row[]> = {
  mfg_sales_orders: [
    { doc_no: 'HC-SO-000001', company_id: 1, project_id: 77, status: 'CONFIRMED', so_date: '2026-09-18',
      ref: null, customer_so_no: 'HC 13503', debtor_name: 'Lim Ah Kow', phone: '0123456789', salesperson_id: 'staff-a',
      local_total_sen: 500000, total_revenue_sen: 500000, deposit_sen: 0, fair_match: 'PICKED', linked_ac_docno: null, created_at: '2026-09-18T02:00:00Z' },
    { doc_no: 'HC-SO-000002', company_id: 1, project_id: 77, status: 'CONFIRMED', so_date: '2026-09-19',
      ref: 'HC13504', debtor_name: 'Tan Mei', phone: null, salesperson_id: 'staff-b',
      local_total_sen: 300000, total_revenue_sen: 0, deposit_sen: 100000, fair_match: 'PICKED', linked_ac_docno: null, created_at: '2026-09-19T02:00:00Z' },
    { doc_no: 'HC-SO-000003', company_id: 1, project_id: 77, status: 'DRAFT', so_date: '2026-09-20',
      ref: 'HC13505', debtor_name: 'Draft Customer', phone: null, salesperson_id: 'staff-a',
      local_total_sen: 120000, total_revenue_sen: 120000, deposit_sen: 0, fair_match: null, linked_ac_docno: null, created_at: '2026-09-20T02:00:00Z' },
    { doc_no: 'HC-SO-000004', company_id: 1, project_id: 77, status: 'CANCELLED', so_date: '2026-09-20',
      ref: 'HC13506', debtor_name: 'Gone', phone: null, salesperson_id: 'staff-a',
      local_total_sen: 999900, total_revenue_sen: 999900, deposit_sen: 0, fair_match: null, linked_ac_docno: null, created_at: '2026-09-20T03:00:00Z' },
    { doc_no: 'HC-SO-000005', company_id: 1, project_id: 78, status: 'CONFIRMED', so_date: '2026-09-21',
      ref: 'HC13507', debtor_name: 'Other Fair', phone: null, salesperson_id: 'staff-a',
      local_total_sen: 700000, total_revenue_sen: 700000, deposit_sen: 0, fair_match: 'PICKED', linked_ac_docno: null, created_at: '2026-09-21T02:00:00Z' },
    { doc_no: '2990-SO-000001', company_id: 2, project_id: 77, status: 'CONFIRMED', so_date: '2026-09-18',
      ref: 'ZZ1', debtor_name: 'Other Company', phone: null, salesperson_id: 'staff-a',
      local_total_sen: 800000, total_revenue_sen: 800000, deposit_sen: 0, fair_match: 'PICKED', linked_ac_docno: null, created_at: '2026-09-18T02:00:00Z' },
  ],
  mfg_sales_order_payments: [
    { id: 'p1', company_id: 1, so_doc_no: 'HC-SO-000001', amount_sen: 200000, is_deposit: true },
    { id: 'p2', company_id: 1, so_doc_no: 'HC-SO-000001', amount_sen: 50000, is_deposit: false },
    { id: 'p3', company_id: 2, so_doc_no: 'HC-SO-000001', amount_sen: 999900, is_deposit: false },
    { id: 'p4', company_id: 1, so_doc_no: 'HC-SO-000002', amount_sen: 100000, is_deposit: true },
  ],
  staff: [
    { id: 'staff-a', name: 'Anthony' },
    { id: 'staff-b', name: 'Adrian' },
  ],
};

type Body = {
  data: Array<Record<string, unknown>>;
  totals: { count: number; draft_count: number; amount_sen: number; paid_sen: number; balance_sen: number };
  scoped: boolean;
};

describe('GET /project-sales-orders/:projectId', () => {
  it('lists the fair\'s live orders of the active company, newest first, with ledger paid and staff names', async () => {
    const res = await get(harness(TABLES, DIRECTOR), '77');
    expect(res.status).toBe(200);
    const body = await res.json() as Body;
    expect(body.scoped).toBe(false);
    expect(body.data.map((r) => r.doc_no)).toEqual(['HC-SO-000003', 'HC-SO-000002', 'HC-SO-000001']);

    const first = body.data.find((r) => r.doc_no === 'HC-SO-000001')!;
    expect(first.customer_name).toBe('Lim Ah Kow');
    expect(first.salesperson_name).toBe('Anthony');
    expect(first.ref).toBe('HC 13503');
    expect(body.data.find((r) => r.doc_no === 'HC-SO-000002')!.ref).toBe('HC13504');
    expect(first.amount_sen).toBe(500000);
    expect(first.paid_sen).toBe(250000);
    expect(first.balance_sen).toBe(250000);

    const second = body.data.find((r) => r.doc_no === 'HC-SO-000002')!;
    expect(second.amount_sen).toBe(300000);
    expect(second.paid_sen).toBe(100000);
    expect(second.salesperson_name).toBe('Adrian');

    expect(body.totals).toEqual({
      count: 3, draft_count: 1, amount_sen: 920000, paid_sen: 350000, balance_sen: 570000, service_sen: 0,
    });
  });

  it('holds a scoped rep to their own orders and says so', async () => {
    const res = await get(harness(TABLES, REP), '77');
    expect(res.status).toBe(200);
    const body = await res.json() as Body;
    expect(body.scoped).toBe(true);
    expect(body.data.map((r) => r.doc_no)).toEqual(['HC-SO-000003', 'HC-SO-000001']);
    expect(body.totals.count).toBe(2);
    expect(body.totals.amount_sen).toBe(620000);
  });

  it('answers an empty list, not an error, for a fair with no orders', async () => {
    const res = await get(harness(TABLES, DIRECTOR), '79');
    expect(res.status).toBe(200);
    const body = await res.json() as Body;
    expect(body.data).toEqual([]);
    expect(body.totals.count).toBe(0);
  });

  it('refuses a non-integer project id', async () => {
    const res = await get(harness(TABLES, DIRECTOR), 'abc');
    expect(res.status).toBe(400);
  });

  it('flags an order whose venue is not the fair\'s — "Venue differs" (owner 2026-10-19)', async () => {
    const tables = {
      ...TABLES,
      mfg_sales_orders: TABLES.mfg_sales_orders!.map((r) =>
        r.doc_no === 'HC-SO-000001' ? { ...r, venue: 'mid  valley' } : r.doc_no === 'HC-SO-000002' ? { ...r, venue: 'KLCC' } : r),
    };
    const calls: unknown[][] = [];
    const DB = {
      prepare: (sql: string) => ({
        bind: (...vals: unknown[]) => ({
          all: async () => {
            if (/FROM project_activity/.test(sql)) return { results: [] };
            if (/project_sales_attendees/.test(sql)) return { results: [] };
            if (/project_event_types st/.test(sql)) return { results: [] };
            calls.push(vals);
            return { results: [{ id: 77, venue: 'MID VALLEY', organizer: 'REX', brand: 'AKEMI', startdate: '2026-09-18', enddate: '2026-09-20', status: 'confirmed' }] };
          },
        }),
      }),
    };
    const res = await harness(tables, DIRECTOR).request('/project-sales-orders/77', undefined, { DB } as unknown as Env);
    const body = await res.json() as Body;
    const flag = (doc: string) => body.data.find((r) => r.doc_no === doc)!.venue_differs;
    expect(flag('HC-SO-000001')).toBeNull();
    expect(flag('HC-SO-000002')).toBe('KLCC');
    expect(flag('HC-SO-000003')).toBeNull();
    expect(calls).toEqual([[77]]);
  });

  it('the evening reports decide (owner 2026-10-20): this fair\'s report proves the link, another fair\'s names where to move it', async () => {
    const tables = {
      ...TABLES,
      mfg_sales_orders: TABLES.mfg_sales_orders!.map((r) =>
        r.doc_no === 'HC-SO-000001' || r.doc_no === 'HC-SO-000002' ? { ...r, venue: 'KLCC' } : r),
    };
    const reporter = { author_email: 'ummuaimanlm@gmail.com', author_position: 'Operation Executive', start_date: '2026-09-18' };
    const FAIRS: Record<number, Row> = {
      77: { id: 77, venue: 'MID VALLEY', organizer: 'REX', brand: 'AKEMI', startdate: '2026-09-18', enddate: '2026-09-20', status: 'confirmed' },
      80: { id: 80, venue: 'KLCC', organizer: 'MLE', brand: 'AKEMI', startdate: '2026-09-18', enddate: '2026-09-20', status: 'confirmed' },
    };
    const DB = {
      prepare: (sql: string) => ({
        bind: (...vals: unknown[]) => ({
          all: async () => (/FROM project_activity/.test(sql)
            ? { results: [
                { id: 1, project_id: 77, note: '19/9\n1. HC13503 RM5000 Anthony', created_at: '2026-09-19 10:00:00', ...reporter },
                { id: 2, project_id: 80, note: '19/9\n1. HC13504 RM3000 Adrian', created_at: '2026-09-19 11:00:00', ...reporter },
              ] }
            : /project_sales_attendees/.test(sql)
              ? { results: [] }
              : { results: vals.map((v) => FAIRS[Number(v)]).filter(Boolean) }),
        }),
      }),
    };
    const FINANCE: Caller = { accessLevel: 'full', position: 'Finance Executive', perms: ['scm.finance.accounting'] };
    const res = await harness(tables, FINANCE).request('/project-sales-orders/77', undefined, { DB } as unknown as Env);
    const body = await res.json() as Body & { can_transfer: boolean };
    const row = (doc: string) => body.data.find((r) => r.doc_no === doc)!;
    expect(row('HC-SO-000001').venue_differs).toBeNull();
    expect(row('HC-SO-000001').report_elsewhere).toBeNull();
    expect(row('HC-SO-000002').venue_differs).toBe('KLCC');
    expect(row('HC-SO-000002').report_elsewhere).toEqual({ project_id: 80, label: 'AKEMI — KLCC — MLE (09/18 - 09/20)', report_date: '2026-09-19' });
    expect(body.can_transfer).toBe(true);

    const director = await (await harness(tables, DIRECTOR).request('/project-sales-orders/77', undefined, { DB } as unknown as Env)).json() as { can_transfer: boolean };
    expect(director.can_transfer).toBe(false);
  });

  it('a Showroom project also lists the orders linked to no project sold at its venue since it opened (owner 2026-12-09)', async () => {
    const so = (doc: string, o: Row): Row => ({
      doc_no: doc, company_id: 1, project_id: null, status: 'CONFIRMED', ref: null, customer_so_no: null, debtor_name: 'C', phone: null,
      salesperson_id: 'staff-a', local_total_sen: 100000, total_revenue_sen: 100000, deposit_sen: 0, fair_match: null, linked_ac_docno: null,
      created_at: '2026-09-01T00:00:00Z', venue: 'Showroom One', ...o,
    });
    const tables = {
      ...TABLES,
      mfg_sales_orders: [
        ...TABLES.mfg_sales_orders!,
        so('HC-SO-000010', { project_id: 10, so_date: '2026-09-20' }),
        so('HC-SO-000011', { so_date: '2026-09-25', venue: ' showroom one ' }),
        so('HC-SO-000012', { so_date: '2026-08-31' }),
        so('HC-SO-000013', { so_date: '2026-09-26', venue: 'Showroom One Annex' }),
        so('HC-SO-000014', { so_date: '2026-09-27', company_id: 2 }),
        so('HC-SO-000015', { so_date: '2026-09-28', status: 'CANCELLED' }),
      ],
    };
    const DB = {
      prepare: (sql: string) => ({
        bind: (..._vals: unknown[]) => ({
          all: async () => (/project_event_types st/.test(sql)
            ? { results: [{ id: 10, companyid: 1, venue: 'Showroom One', startdate: '2026-09-01', enddate: null }] }
            : { results: [] }),
        }),
      }),
    };
    const res = await harness(tables, DIRECTOR).request('/project-sales-orders/10', undefined, { DB } as unknown as Env);
    expect(res.status).toBe(200);
    const body = await res.json() as Body;
    expect(body.data.map((r) => r.doc_no)).toEqual(['HC-SO-000011', 'HC-SO-000010']);
    expect(body.totals.count).toBe(2);

    const fair = await (await harness(tables, DIRECTOR).request('/project-sales-orders/10', undefined, { DB: NO_SHOWROOM_DB } as unknown as Env)).json() as Body;
    expect(fair.data.map((r) => r.doc_no), 'a fair lists its linked orders only').toEqual(['HC-SO-000010']);
  });

  it('and the ones written under a name its store had before a rename, each once (owner 2026-12-10)', async () => {
    const so = (doc: string, o: Row): Row => ({
      doc_no: doc, company_id: 1, project_id: null, status: 'CONFIRMED', ref: null, customer_so_no: null, debtor_name: 'C', phone: null,
      salesperson_id: 'staff-a', local_total_sen: 100000, total_revenue_sen: 100000, deposit_sen: 0, fair_match: null, linked_ac_docno: null,
      created_at: '2026-09-01T00:00:00Z', ...o,
    });
    const tables = {
      ...TABLES,
      mfg_sales_orders: [
        ...TABLES.mfg_sales_orders!,
        so('HC-SO-000021', { so_date: '2026-09-21', venue: 'Showroom One' }),
        so('HC-SO-000022', { so_date: '2026-09-22', venue: 'showroom' }),
        so('HC-SO-000023', { so_date: '2026-09-23', venue: 'Showroom One Annex' }),
        so('HC-SO-000024', { so_date: '2026-09-24', venue: 'Showroom', company_id: 2 }),
      ],
    };
    const DB = {
      prepare: (sql: string) => ({
        bind: (..._vals: unknown[]) => ({
          all: async () => (/project_venue_former_names/.test(sql)
            ? { results: [{ companyid: 1, former: 'Showroom', current: 'Showroom One' }] }
            : /project_event_types st/.test(sql)
              ? { results: [{ id: 10, companyid: 1, venue: 'Showroom One', startdate: '2026-09-01', enddate: null }] }
              : { results: [] }),
        }),
      }),
    };
    const body = await (await harness(tables, DIRECTOR).request('/project-sales-orders/10', undefined, { DB } as unknown as Env)).json() as Body;
    expect(body.data.map((r) => r.doc_no)).toEqual(['HC-SO-000022', 'HC-SO-000021']);
    expect(body.totals.count).toBe(2);
  });
});

describe('projectSalesOrderTotals', () => {
  it('counts drafts separately and sums the three money columns', () => {
    const t = projectSalesOrderTotals([
      { doc_no: 'a', status: 'DRAFT', amount_sen: 100, paid_sen: 0, balance_sen: 100, service_sen: 0 },
      { doc_no: 'b', status: 'CONFIRMED', amount_sen: 250, paid_sen: 50, balance_sen: 200, service_sen: 30 },
    ].map((r) => ({
      ...r, so_date: null, ref: null, customer_name: null, customer_phone: null,
      salesperson_name: null, fair_match: null, linked_ac_docno: null, created_at: null, venue_differs: null,
      venue: null, branding: null, report_elsewhere: null,
    })));
    expect(t).toEqual({ count: 2, draft_count: 1, amount_sen: 350, paid_sen: 50, balance_sen: 300, service_sen: 30 });
  });
});
