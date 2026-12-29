/* The Chart of Accounts maintenance surface (roadmap A) — the owner's
 * selective sharing (2026-09-02: 可能类似recon setup 我tick 后选择这个公司要
 * 不要用). What is pinned:
 *
 *   · GET /chart unions every granted company's rows into one row per code,
 *     definition led by the lowest company id, with a per-company active map;
 *   · PUT /tick on=true INSTANTIATES the row from the master definition —
 *     parent included, the tree stays whole — and on=false cascades DOWN
 *     (untick a header, its children go too);
 *   · a company outside the caller's grants is refused by name;
 *   · POST /import upserts the accountant's rows into the target company and
 *     copies the rows marked shared into every other granted company,
 *     parents riding along; a row whose parent is not in the file is refused;
 *   · requireLeafAccount refuses a header with active children — 父户不记账
 *     at typing time (the GL gate already refuses it at posting).
 *
 * Same bare-Hono + fake-PostgREST harness as tests/pvVendorMemory.test.ts.
 */
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import {
  chartUnionHandler, chartTickHandler, chartImportHandler, requireLeafAccount,
  chartRenameHandler, chartUpdateHandler, chartDeleteHandler, chartCreateHandler,
  whyNotPostable,
} from '../src/scm/routes/accounting-chart';

type Row = Record<string, any>;

class FakeQuery {
  private preds: Array<(r: Row) => boolean> = [];
  private op: 'select' | 'update' | 'delete' | 'insert' = 'select';
  private patch: Row = {};
  private inserted: Row[] = [];
  private orderCol: string | null = null;
  private limitN: number | null = null;
  constructor(private rows: Row[], private table: string) {}
  select() { return this; }
  order(col: string) { this.orderCol = col; return this; }
  limit(n: number) { this.limitN = n; return this; }
  update(p: Row) { this.op = 'update'; this.patch = p; return this; }
  insert(p: Row | Row[]) { this.op = 'insert'; this.inserted = Array.isArray(p) ? p : [p]; return this; }
  upsert(p: Row | Row[], opts?: { onConflict?: string }) {
    const rows = Array.isArray(p) ? p : [p];
    const keys = (opts?.onConflict ?? 'id').split(',').map((s) => s.trim());
    for (const r of rows) {
      const hit = this.rows.find((ex) => keys.every((k) => String(ex[k]) === String(r[k])));
      if (hit) Object.assign(hit, r); else this.rows.push({ ...r });
    }
    this.preds.push(() => false);
    return this;
  }
  eq(col: string, val: unknown) { this.preds.push((r) => String(r[col]) === String(val)); return this; }
  in(col: string, vals: unknown[]) {
    const s = new Set((vals ?? []).map(String));
    this.preds.push((r) => s.has(String(r[col])));
    return this;
  }
  delete() { this.op = 'delete'; return this; }
  private run(): Row[] {
    if (this.op === 'insert') {
      const withIds = this.inserted.map((r, i) => ({ id: r.id ?? `${this.table}-${this.rows.length + i + 1}`, ...r }));
      this.rows.push(...withIds);
      return withIds;
    }
    let hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this.orderCol) hit = [...hit].sort((a, b) => Number(a[this.orderCol!]) - Number(b[this.orderCol!]));
    if (this.limitN != null) hit = hit.slice(0, this.limitN);
    if (this.op === 'update') for (const r of hit) Object.assign(r, this.patch);
    if (this.op === 'delete') {
      for (const r of hit) {
        const at = this.rows.indexOf(r);
        if (at >= 0) this.rows.splice(at, 1);
      }
    }
    return hit;
  }
  maybeSingle() { const h = this.run(); return Promise.resolve({ data: h[0] ?? null, error: null }); }
  then(res: (v: any) => any, rej?: (e: any) => any) {
    return Promise.resolve({ data: this.run(), error: null }).then(res, rej);
  }
}

function harness(
  tables: Record<string, Row[]>,
  opts?: { allowed?: number[]; rpcError?: string; rpcCalls?: Array<{ fn: string; args: Row }>; auditDown?: boolean },
) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, {
      from: (t: string) => new FakeQuery((tables[t] ||= []), t),
      schema(_s: string) { return this; },
      rpc(fn: string, args: Row) {
        if (fn === 'entity_audit_writable') return Promise.resolve({ data: opts?.auditDown !== true, error: null });
        opts?.rpcCalls?.push({ fn, args });
        return Promise.resolve(opts?.rpcError
          ? { data: null, error: { message: opts.rpcError } }
          : { data: { accounts: 2, journal_lines: 3 }, error: null });
      },
    } as never);
    c.set('companyId' as never, 1 as never);
    c.set('allowedCompanyIds' as never, (opts?.allowed ?? [1, 2]) as never);
    c.set('companies' as never, [
      { id: 1, code: 'HOUZS' }, { id: 2, code: '2990' }, { id: 3, code: 'GHOST' },
    ] as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  app.get('/chart', chartUnionHandler as never);
  app.put('/chart/tick', chartTickHandler as never);
  app.post('/chart/import', chartImportHandler as never);
  app.put('/chart/rename', chartRenameHandler as never);
  app.put('/chart/update', chartUpdateHandler as never);
  app.post('/chart/account', chartCreateHandler as never);
  app.delete('/chart/account', chartDeleteHandler as never);
  return app;
}

const acct = (company_id: number, code: string, over: Row = {}): Row => ({
  company_id, account_code: code, account_name: `Name ${code}`,
  account_type: 'ASSET', parent_code: null, is_active: true, acc_money: false, ...over,
});

/* The one postability rule every door asks (Conts #338): voucher lines and
   item-group bindings must not drift apart on what a header or a control is. */
describe('whyNotPostable — the one rule', () => {
  test('a header never books, whatever else it is', () => {
    expect(whyNotPostable({ hasChildren: true })).toEqual({ kind: 'header' });
    expect(whyNotPostable({ hasChildren: true, specialType: 'SBS', controlRole: 'AR' })).toEqual({ kind: 'header' });
  });
  test('a control account is refused by its role or by its special type', () => {
    expect(whyNotPostable({ hasChildren: false, controlRole: 'AR' })).toEqual({ kind: 'control', label: 'AR' });
    for (const s of ['SDC', 'SCC', 'SBS']) {
      expect(whyNotPostable({ hasChildren: false, specialType: s })).toEqual({ kind: 'control', label: s });
    }
  });
  test('an ordinary leaf, or a non-control special, is postable', () => {
    expect(whyNotPostable({ hasChildren: false })).toBeNull();
    expect(whyNotPostable({ hasChildren: false, specialType: 'CSH', controlRole: null })).toBeNull();
  });
});

describe('GET /chart — the union', () => {
  test('one row per code, lowest company leads the definition, per-company active map', async () => {
    const tables = { accounts: [
      acct(1, '310-0000', { account_name: 'CASH AT BANK' }),
      acct(1, '310-0010', { account_name: 'CASH AT BANK - MAYBANK', parent_code: '310-0000', acc_money: true }),
      acct(2, '310-0010', { account_name: 'stale 2990 name', parent_code: '310-0000', acc_money: true, is_active: false }),
      acct(2, '900-X001', { account_name: '2990-only expense', account_type: 'EXPENSE' }),
    ] };
    const app = harness(tables);
    const res = await app.request('/chart');
    expect(res.status).toBe(200);
    const body = await res.json() as { companies: Array<Row>; accounts: Array<Row> };
    /* GHOST (id 3) is not granted — it is not a column. */
    expect(body.companies.map((c) => c.id)).toEqual([1, 2]);
    const mbb = body.accounts.find((a) => a.code === '310-0010')!;
    expect(mbb.name).toBe('CASH AT BANK - MAYBANK'); // company 1 leads
    expect(mbb.perCompany).toEqual({ 1: { active: true }, 2: { active: false } });
    const only2990 = body.accounts.find((a) => a.code === '900-X001')!;
    expect(only2990.perCompany).toEqual({ 2: { active: true } });
  });
});

describe('PUT /chart/tick', () => {
  test('ticking on instantiates the row AND its parent from the master definition', async () => {
    const tables = { accounts: [
      acct(1, '310-0000', { account_name: 'CASH AT BANK' }),
      acct(1, '310-0010', { account_name: 'CASH AT BANK - MAYBANK', parent_code: '310-0000', acc_money: true }),
    ] };
    const app = harness(tables);
    const res = await app.request('/chart/tick', {
      method: 'PUT', body: JSON.stringify({ companyId: 2, code: '310-0010', active: true }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    const co2 = tables.accounts.filter((r) => r.company_id === 2).map((r) => r.account_code).sort();
    expect(co2).toEqual(['310-0000', '310-0010']); // the parent rode along
    const child = tables.accounts.find((r) => r.company_id === 2 && r.account_code === '310-0010')!;
    expect(child).toMatchObject({ acc_money: true, is_active: true, parent_code: '310-0000' });
  });

  test('unticking a header cascades down — 子 follows 父, per the owner', async () => {
    const tables = { accounts: [
      acct(2, '310-0000', { account_name: 'CASH AT BANK' }),
      acct(2, '310-0010', { parent_code: '310-0000' }),
      acct(2, '310-0020', { parent_code: '310-0000' }),
      acct(2, '900-X001'),
    ] };
    const app = harness(tables);
    const res = await app.request('/chart/tick', {
      method: 'PUT', body: JSON.stringify({ companyId: 2, code: '310-0000', active: false }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    const off = tables.accounts.filter((r) => !r.is_active).map((r) => r.account_code).sort();
    expect(off).toEqual(['310-0000', '310-0010', '310-0020']);
    expect(tables.accounts.find((r) => r.account_code === '900-X001')!.is_active).toBe(true);
  });

  test('a company outside the grants is refused by name', async () => {
    const app = harness({ accounts: [acct(1, '310-0000')] }, { allowed: [1] });
    const res = await app.request('/chart/tick', {
      method: 'PUT', body: JSON.stringify({ companyId: 2, code: '310-0000', active: true }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(403);
    expect((await res.json() as { error: string }).error).toBe('company_not_yours');
  });
});

describe('POST /chart/import', () => {
  const rows = [
    { code: '201-0000', name: 'FURNITURE & FITTINGS', accountType: 'ASSET', parentCode: null, accMoney: false, shared: true },
    { code: '201-1000', name: 'F&F (OFFICE)', accountType: 'ASSET', parentCode: '201-0000', accMoney: false, shared: true },
    { code: '310-0010', name: 'CASH AT BANK - MAYBANK', accountType: 'ASSET', parentCode: null, accMoney: true, shared: false },
  ];

  test('upserts the target company and copies ONLY shared rows (parents riding along) to the others', async () => {
    const tables: Record<string, Row[]> = { accounts: [] };
    const app = harness(tables);
    const res = await app.request('/chart/import', {
      method: 'POST', body: JSON.stringify({ companyId: 1, rows }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ imported: 3, shared: 2, sharedTo: [2] });
    const co1 = tables.accounts.filter((r) => r.company_id === 1).map((r) => r.account_code).sort();
    expect(co1).toEqual(['201-0000', '201-1000', '310-0010']);
    const co2 = tables.accounts.filter((r) => r.company_id === 2).map((r) => r.account_code).sort();
    expect(co2).toEqual(['201-0000', '201-1000']); // the HOUZS bank stayed home
  });

  test('a row naming a parent not in the file is refused with its code', async () => {
    const app = harness({ accounts: [] });
    const res = await app.request('/chart/import', {
      method: 'POST',
      body: JSON.stringify({ companyId: 1, rows: [{ code: '201-1000', name: 'X', accountType: 'ASSET', parentCode: '201-0000' }] }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(400);
    expect((await res.json() as { message: string }).message).toMatch(/201-1000 names parent 201-0000/);
  });
});

describe('POST /chart/account — one door, definition lands per tick', () => {
  test('creates in the chosen companies with the parent chain riding along', async () => {
    const tables = { accounts: [
      acct(1, '305-0000', { account_name: 'OTHER DEBTOR', special_type: 'SDC' }),
    ] };
    const app = harness(tables);
    const res = await app.request('/chart/account', {
      method: 'POST',
      body: JSON.stringify({ code: '305-0010', name: 'AHMAD BIN ALI', accountType: 'asset', parentCode: '305-0000', companyIds: [1, 2] }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, code: '305-0010', companies: [1, 2] });
    for (const co of [1, 2]) {
      const child = tables.accounts.find((r) => r.company_id === co && r.account_code === '305-0010');
      expect(child, `child in company ${co}`).toMatchObject({ account_type: 'ASSET', parent_code: '305-0000', is_active: true });
      const parent = tables.accounts.find((r) => r.company_id === co && r.account_code === '305-0000');
      expect(parent, `parent in company ${co}`).toMatchObject({ special_type: 'SDC', is_active: true });
    }
  });

  test('an SFA brings its SAD twin in the same call — same parent, same companies; SBK forces money', async () => {
    const tables = { accounts: [acct(1, '201-0000', { account_name: 'FURNITURE & FITTINGS' })] };
    const app = harness(tables);
    const res = await app.request('/chart/account', {
      method: 'POST',
      body: JSON.stringify({
        code: '201-3000', name: 'F&F (HOSTEL)', accountType: 'ASSET', parentCode: '201-0000',
        specialType: 'SFA', depreciation: { code: '201-3005', name: 'ACCUM. DEPRN. - F&F (HOSTEL)' },
        companyIds: [1, 2],
      }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, depreciationCode: '201-3005' });
    for (const co of [1, 2]) {
      expect(tables.accounts.find((r) => r.company_id === co && r.account_code === '201-3000'))
        .toMatchObject({ special_type: 'SFA', parent_code: '201-0000' });
      expect(tables.accounts.find((r) => r.company_id === co && r.account_code === '201-3005'))
        .toMatchObject({ special_type: 'SAD', parent_code: '201-0000', account_type: 'ASSET' });
    }

    const bank = await app.request('/chart/account', {
      method: 'POST',
      body: JSON.stringify({ code: '310-0110', name: 'CASH AT BANK - RHB', accountType: 'ASSET', specialType: 'SBK', accMoney: false, companyIds: [1] }),
      headers: { 'content-type': 'application/json' },
    });
    expect(bank.status).toBe(200);
    expect(tables.accounts.find((r) => r.account_code === '310-0110'))
      .toMatchObject({ acc_money: true, special_type: 'SBK' });
  });

  test('a depreciation twin without SFA refuses; a twin whose code lives already refuses whole', async () => {
    const tables = { accounts: [acct(1, '201-3005')] };
    const app = harness(tables);
    const notSfa = await app.request('/chart/account', {
      method: 'POST',
      body: JSON.stringify({ code: '906-0000', name: 'X', accountType: 'EXPENSE', depreciation: { code: '906-0005', name: 'Y' } }),
      headers: { 'content-type': 'application/json' },
    });
    expect(notSfa.status).toBe(400);
    expect((await notSfa.json() as { error: string }).error).toBe('bad_depreciation');

    const taken = await app.request('/chart/account', {
      method: 'POST',
      body: JSON.stringify({ code: '201-3000', name: 'X', accountType: 'ASSET', specialType: 'SFA', depreciation: { code: '201-3005', name: 'Y' } }),
      headers: { 'content-type': 'application/json' },
    });
    expect(taken.status).toBe(409);
    expect(tables.accounts.some((r) => r.account_code === '201-3000'), 'nothing half-created').toBe(false);
  });

  test('an existing code is refused toward the tick column; bad shapes and foreign companies refuse too', async () => {
    const tables = { accounts: [acct(1, '905-0000')] };
    const app = harness(tables);
    const dup = await app.request('/chart/account', {
      method: 'POST', body: JSON.stringify({ code: '905-0000', name: 'X', accountType: 'EXPENSE' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(dup.status).toBe(409);
    expect((await dup.json() as { error: string }).error).toBe('code_exists');
    const bad = await app.request('/chart/account', {
      method: 'POST', body: JSON.stringify({ code: 'nope', name: 'X', accountType: 'EXPENSE' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(bad.status).toBe(400);
    const foreign = await app.request('/chart/account', {
      method: 'POST', body: JSON.stringify({ code: '906-0000', name: 'X', accountType: 'EXPENSE', companyIds: [3] }),
      headers: { 'content-type': 'application/json' },
    });
    expect(foreign.status).toBe(403);
    const orphan = await app.request('/chart/account', {
      method: 'POST', body: JSON.stringify({ code: '906-0000', name: 'X', accountType: 'EXPENSE', parentCode: '999-0000' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(orphan.status).toBe(400);
    expect((await orphan.json() as { error: string }).error).toBe('parent_unknown');
  });

  const create = (app: ReturnType<typeof harness>, body: Row) => app.request('/chart/account', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  });

  /* 2026-12-03: a sub-account opened under a bank account that had postings
     turned it into a header, and the posting gate refused every payment from it. */
  test('a sub-account under an account in use refuses, and nothing lands in any company', async () => {
    const tables: Record<string, Row[]> = {
      accounts: [acct(1, '310-0000'), acct(1, '310-0100', { parent_code: '310-0000', special_type: 'SBK' })],
      journal_entry_lines: [{ company_id: 1, account_code: '310-0100' }],
      payment_vouchers: [{ company_id: 1, credit_account_code: '310-0100' }],
    };
    const app = harness(tables);
    const res = await create(app, { code: '310-0061', name: 'X', accountType: 'ASSET', parentCode: '310-0100', companyIds: [1, 2] });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'parent_has_postings', used: ['GL journal lines', 'payment vouchers (credit side)'] });
    expect(tables.accounts.map((r) => `${r.company_id}:${r.account_code}`)).toEqual(['1:310-0000', '1:310-0100']);
  });

  test('judged per company: in use in one company refuses there only; a header already passes', async () => {
    const tables: Record<string, Row[]> = {
      accounts: [
        acct(1, '310-0100'), acct(2, '310-0100'),
        acct(1, '305-0000'), acct(1, '305-0010', { parent_code: '305-0000' }),
      ],
      journal_entry_lines: [{ company_id: 1, account_code: '310-0100' }, { company_id: 1, account_code: '305-0000' }],
    };
    const app = harness(tables);
    const elsewhere = await create(app, { code: '310-0101', name: 'X', accountType: 'ASSET', parentCode: '310-0100', companyIds: [2] });
    expect(elsewhere.status, 'no postings on it in company 2').toBe(200);
    const here = await create(app, { code: '310-0102', name: 'Y', accountType: 'ASSET', parentCode: '310-0100', companyIds: [1] });
    expect(here.status, "company 2's new sub-account does not make it a header in company 1").toBe(409);
    expect(tables.accounts.some((r) => r.account_code === '310-0102')).toBe(false);
    const header = await create(app, { code: '305-0020', name: 'Z', accountType: 'ASSET', parentCode: '305-0000', companyIds: [1] });
    expect(header.status, 'an active sub-account already makes it a header').toBe(200);
  });
});

describe('PUT /chart/rename — 改码全账跟 through one RPC', () => {
  test('a clean rename calls the database function with both codes and reports its counts', async () => {
    const rpcCalls: Array<{ fn: string; args: Row }> = [];
    const app = harness({ accounts: [] }, { rpcCalls });
    const res = await app.request('/chart/rename', {
      method: 'PUT', body: JSON.stringify({ oldCode: '310-0010', newCode: '311-0010' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, oldCode: '310-0010', newCode: '311-0010', moved: { accounts: 2 } });
    expect(rpcCalls).toEqual([{ fn: 'acc_rename_account', args: { p_old: '310-0010', p_new: '311-0010' } }]);
  });

  test("the function's own refusals come back as 400 with the database sentence", async () => {
    const app = harness({ accounts: [] }, { rpcError: 'account 311-0010 already exists — renaming onto a live code would merge two books; refused' });
    const res = await app.request('/chart/rename', {
      method: 'PUT', body: JSON.stringify({ oldCode: '310-0010', newCode: '311-0010' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toBe('rename_refused');
  });

  test('a malformed new code never reaches the database', async () => {
    const rpcCalls: Array<{ fn: string; args: Row }> = [];
    const app = harness({ accounts: [] }, { rpcCalls });
    const res = await app.request('/chart/rename', {
      method: 'PUT', body: JSON.stringify({ oldCode: '310-0010', newCode: 'nope' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(400);
    expect(rpcCalls).toHaveLength(0);
  });
});

describe('PUT /chart/update — one definition, every company', () => {
  test('name and type change on the code in BOTH companies at once', async () => {
    const tables = { accounts: [
      acct(1, '905-0000', { account_name: 'Rent', account_type: 'EXPENSE' }),
      acct(2, '905-0000', { account_name: 'Rent', account_type: 'EXPENSE' }),
      acct(1, '910-0000', { account_name: 'Utilities' }),
    ] };
    const app = harness(tables);
    const res = await app.request('/chart/update', {
      method: 'PUT', body: JSON.stringify({ code: '905-0000', name: 'RENTAL', accountType: 'expense' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, companies: 2 });
    for (const co of [1, 2]) {
      expect(tables.accounts.find((r) => r.company_id === co && r.account_code === '905-0000'))
        .toMatchObject({ account_name: 'RENTAL', account_type: 'EXPENSE' });
    }
    expect(tables.accounts.find((r) => r.account_code === '910-0000')!.account_name).toBe('Utilities');
  });

  /* 需要 Event and the PMS row (owner 2026-10-01, payment-request item 4):
     Finance's call per account, a definition field like the name. */
  test('需要 Event and the PMS row ride the union and change on the code in every company', async () => {
    const tables = { accounts: [
      acct(1, '900-R032', { account_name: 'RENTAL - EXHIBITION', account_type: 'EXPENSE', needs_event: true, pms_row: 'rental' }),
      acct(2, '900-R032', { account_name: 'RENTAL - EXHIBITION', account_type: 'EXPENSE', needs_event: true, pms_row: 'rental' }),
      acct(1, '900-E001', { account_name: 'ENTERTAINMENT', account_type: 'EXPENSE' }),
    ] };
    const app = harness(tables);
    const union = await (await app.request('/chart')).json() as { pmsRows: Array<{ row: string; label: string }>; accounts: Row[] };
    expect(union.pmsRows.map((r) => r.row)).toEqual(['rental', 'setup', 'transport_setup_dismantle', 'transport_fee', 'commission', 'others']);
    expect(union.pmsRows.find((r) => r.row === 'others')!.label).toBe('Others Costing');
    expect(union.accounts.find((a) => a.code === '900-R032')).toMatchObject({ needsEvent: true, pmsRow: 'rental' });
    expect(union.accounts.find((a) => a.code === '900-E001')).toMatchObject({ needsEvent: false, pmsRow: null });
    const put = (body: Row) => app.request('/chart/update', { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    expect((await put({ code: '900-R032', needsEvent: false, pmsRow: 'others' })).status).toBe(200);
    for (const co of [1, 2]) {
      expect(tables.accounts.find((r) => r.company_id === co && r.account_code === '900-R032')).toMatchObject({ needs_event: false, pms_row: 'others' });
    }
    const bad = await put({ code: '900-R032', pmsRow: 'booth' });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as Row).error).toBe('bad_pms_row');
    expect((await put({ code: '900-R032', pmsRow: '' })).status).toBe(200);
    expect(tables.accounts.find((r) => r.company_id === 1 && r.account_code === '900-R032')!.pms_row).toBeNull();
  });

  /* The Logistics P&L's row (owner 2026-10-29: the own-lorry tick list moved to
     the chart —「就不能在coa 那边tick？」): one per account, of the type it reads. */
  test('the Logistics row rides the union, changes in every company, and only on an account of its type', async () => {
    const tables = { accounts: [
      acct(1, '900-P015', { account_name: 'PETROL, TOL AND PARKING - LORI VRH 9058', account_type: 'EXPENSE', logistics_row: 'petrol' }),
      acct(2, '900-P015', { account_name: 'PETROL, TOL AND PARKING - LORI VRH 9058', account_type: 'EXPENSE', logistics_row: 'petrol' }),
      acct(1, '450-H002', { account_name: 'HP CREDITOR- VNB 9058', account_type: 'LIABILITY' }),
    ] };
    const app = harness(tables);
    const union = await (await app.request('/chart')).json() as { logisticsRows: Array<{ row: string; label: string; type: string }>; accounts: Row[] };
    expect(union.logisticsRows.find((r) => r.row === 'outsource_em')).toEqual({ row: 'outsource_em', label: 'Outsource – SBH & SWK', type: 'EXPENSE' });
    expect(union.logisticsRows.find((r) => r.row === 'instalment')).toEqual({ row: 'instalment', label: 'Lorry Installment', type: 'LIABILITY' });
    expect(union.accounts.find((a) => a.code === '900-P015')).toMatchObject({ logisticsRow: 'petrol' });
    expect(union.accounts.find((a) => a.code === '450-H002')).toMatchObject({ logisticsRow: null });
    const put = (body: Row) => app.request('/chart/update', { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    expect((await put({ code: '900-P015', logisticsRow: 'upkeep' })).status).toBe(200);
    for (const co of [1, 2]) {
      expect(tables.accounts.find((r) => r.company_id === co && r.account_code === '900-P015')!.logistics_row).toBe('upkeep');
    }
    const wrongType = await put({ code: '450-H002', logisticsRow: 'petrol' });
    expect(wrongType.status).toBe(400);
    expect(((await wrongType.json()) as Row).message).toBe('450-H002 is LIABILITY — Petrol reads EXPENSE accounts.');
    expect((await put({ code: '450-H002', logisticsRow: 'instalment' })).status).toBe(200);
    const bad = await put({ code: '900-P015', logisticsRow: 'manpower' });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as Row).error).toBe('bad_logistics_row');
    expect((await put({ code: '900-P015', logisticsRow: null })).status).toBe(200);
    expect(tables.accounts.find((r) => r.company_id === 2 && r.account_code === '900-P015')!.logistics_row).toBeNull();
  });

  /* The Department P&L's department (owner 2026-11-19): G&A, or an Operation row in a
     region — on an expense account, never beside a Logistics expense row; a plain
     department on an income account (owner 2026-12-10: SPONSORSHIP to the selling one). */
  test('the Department rides the union, changes in every company, on an expense account no Logistics row claims or an income account', async () => {
    const tables = { accounts: [
      acct(1, '900-R004', { account_name: 'WAREHOUSE - (PENANG)', account_type: 'EXPENSE', department_row: 'op_rental_pg' }),
      acct(2, '900-R004', { account_name: 'WAREHOUSE - (PENANG)', account_type: 'EXPENSE', department_row: 'op_rental_pg' }),
      acct(1, '900-P001', { account_name: 'PRINTING & STATIONERY', account_type: 'EXPENSE' }),
      acct(1, '900-P015', { account_name: 'PETROL, TOL AND PARKING - LORI VRH 9058', account_type: 'EXPENSE', logistics_row: 'petrol' }),
      acct(1, '599-0000', { account_name: 'ADDITIONAL INCOME', account_type: 'INCOME' }),
      acct(2, '599-0000', { account_name: 'ADDITIONAL INCOME', account_type: 'INCOME' }),
      acct(1, '310-0010', { account_name: 'CASH AT BANK', account_type: 'ASSET' }),
    ] };
    const app = harness(tables);
    const union = await (await app.request('/chart')).json() as { departmentRows: Array<{ row: string; label: string; income: boolean }>; accounts: Row[] };
    expect(union.departmentRows[0]).toEqual({ row: 'ga', label: 'G&A', income: true });
    expect(union.departmentRows.find((r) => r.row === 'op_utilities_em')).toEqual({ row: 'op_utilities_em', label: 'Operation – SBH & SWK – Water & Electricity', income: false });
    expect(union.departmentRows.filter((r) => r.income).map((r) => r.row)).toEqual(['ga', 'exhibition', 'showroom', 'logistics', 'operation', 'sales']);
    expect(union.accounts.find((a) => a.code === '900-R004')).toMatchObject({ departmentRow: 'op_rental_pg' });
    expect(union.accounts.find((a) => a.code === '900-P001')).toMatchObject({ departmentRow: null });
    const put = (body: Row) => app.request('/chart/update', { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    expect((await put({ code: '900-R004', departmentRow: 'op_rental_kl' })).status).toBe(200);
    for (const co of [1, 2]) {
      expect(tables.accounts.find((r) => r.company_id === co && r.account_code === '900-R004')!.department_row).toBe('op_rental_kl');
    }
    expect((await put({ code: '900-P001', departmentRow: 'ga' })).status).toBe(200);
    const bad = await put({ code: '900-P001', departmentRow: 'marketing' });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as Row).error).toBe('bad_department_row');
    expect((await put({ code: '599-0000', departmentRow: 'sales' })).status).toBe(200);
    for (const co of [1, 2]) {
      expect(tables.accounts.find((r) => r.company_id === co && r.account_code === '599-0000')!.department_row).toBe('sales');
    }
    const incomeRow = await put({ code: '599-0000', departmentRow: 'op_rental_pg' });
    expect(incomeRow.status).toBe(400);
    expect(((await incomeRow.json()) as Row).message).toBe(
      '599-0000 is an income account — give it a department (G&A, Exhibition, Showroom, Logistics, Operation or Sales), not Operation – Penang – Rental Warehouse.',
    );
    expect((await put({ code: '599-0000', departmentRow: 'hire' })).status).toBe(400);
    expect(tables.accounts.find((r) => r.company_id === 1 && r.account_code === '599-0000')!.department_row).toBe('sales');
    const asset = await put({ code: '310-0010', departmentRow: 'ga' });
    expect(asset.status).toBe(400);
    expect(((await asset.json()) as Row).message).toBe('310-0010 is ASSET — a department reads expense and income accounts.');
    const lorry = await put({ code: '900-P015', departmentRow: 'ga' });
    expect(lorry.status).toBe(400);
    expect(((await lorry.json()) as Row).message).toBe('900-P015 feeds the Logistics P&L (Petrol) — clear its Logistics row before giving it a department.');
    const backwards = await put({ code: '900-P001', logisticsRow: 'petrol' });
    expect(backwards.status).toBe(400);
    expect(((await backwards.json()) as Row).message).toBe('900-P001 belongs to a department (G&A) — clear its Department before giving it a Logistics row.');
    expect((await put({ code: '900-R004', departmentRow: '' })).status).toBe(200);
    expect(tables.accounts.find((r) => r.company_id === 2 && r.account_code === '900-R004')!.department_row).toBeNull();
  });

  test('ticking a code on copies its per-account flags with the definition', async () => {
    const tables = { accounts: [
      acct(1, '900-U006', { account_name: 'UPKEEP OF LORI', account_type: 'EXPENSE' }),
      acct(1, '900-U010', { account_name: 'UPKEEP OF LORI - VPC 9058', account_type: 'EXPENSE', parent_code: '900-U006', needs_event: true, pms_row: 'others', logistics_row: 'upkeep' }),
    ] };
    const app = harness(tables);
    const res = await app.request('/chart/tick', {
      method: 'PUT', body: JSON.stringify({ companyId: 2, code: '900-U010', active: true }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    expect(tables.accounts.find((r) => r.company_id === 2 && r.account_code === '900-U010'))
      .toMatchObject({ needs_event: true, pms_row: 'others', logistics_row: 'upkeep' });
  });

  test('an unknown code is a 404, an empty patch a 400', async () => {
    const app = harness({ accounts: [acct(1, '905-0000')] });
    const miss = await app.request('/chart/update', {
      method: 'PUT', body: JSON.stringify({ code: '888-0000', name: 'X' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(miss.status).toBe(404);
    const empty = await app.request('/chart/update', {
      method: 'PUT', body: JSON.stringify({ code: '905-0000' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(empty.status).toBe(400);
  });
});

describe('PUT /chart/update parentCode — 拖动改父户, the target carries the rule', () => {
  const put = (app: ReturnType<typeof harness>, body: Row) => app.request('/chart/update', {
    method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  });

  test('re-parents in every company and instantiates the header where missing', async () => {
    const tables: Record<string, Row[]> = { accounts: [
      acct(1, '360-0000', { account_name: 'PREPAYMENT & ADVANCE' }),
      acct(1, '370-0000', { account_name: 'ACCRUAL - GIK' }),
      acct(2, '370-0000', { account_name: 'ACCRUAL - GIK' }),
    ] };
    const app = harness(tables);
    const res = await put(app, { code: '370-0000', parentCode: '360-0000' });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    for (const co of [1, 2]) {
      expect(tables.accounts.find((r) => r.company_id === co && r.account_code === '370-0000'))
        .toMatchObject({ parent_code: '360-0000' });
    }
    /* Company 2 had no 360-0000 — the header was instantiated for it. */
    expect(tables.accounts.find((r) => r.company_id === 2 && r.account_code === '360-0000'))
      .toMatchObject({ is_active: true });
  });

  test('an empty parent moves the account back to the root', async () => {
    const tables = { accounts: [acct(1, '360-0010', { parent_code: '360-0000' }), acct(1, '360-0000')] };
    const app = harness(tables);
    const res = await put(app, { code: '360-0010', parentCode: null });
    expect(res.status).toBe(200);
    expect(tables.accounts.find((r) => r.account_code === '360-0010')!.parent_code).toBeNull();
  });

  test('cycles, cross-type parents and self-parenting refuse', async () => {
    const tables = { accounts: [
      acct(1, '360-0000'),
      acct(1, '360-0010', { parent_code: '360-0000' }),
      acct(1, '905-0000', { account_type: 'EXPENSE' }),
    ] };
    const app = harness(tables);
    expect((await put(app, { code: '360-0000', parentCode: '360-0010' })).status).toBe(400); // loop
    expect((await put(app, { code: '360-0000', parentCode: '905-0000' })).status).toBe(400); // type
    expect((await put(app, { code: '360-0000', parentCode: '360-0000' })).status).toBe(400); // self
  });

  test('a target with postings refuses (父户不记账); a target already a header passes as-is', async () => {
    const tables: Record<string, Row[]> = {
      accounts: [
        acct(1, '360-0050'),
        acct(1, '370-0000'),
        acct(1, '380-0000'),
        acct(1, '380-0010', { parent_code: '380-0000' }),
      ],
      journal_entry_lines: [{ company_id: 1, account_code: '360-0050' }],
    };
    const app = harness(tables);
    const refused = await put(app, { code: '370-0000', parentCode: '360-0050' });
    expect(refused.status).toBe(409);
    expect((await refused.json() as { error: string }).error).toBe('parent_has_postings');

    const header = await put(app, { code: '370-0000', parentCode: '380-0000' });
    expect(header.status).toBe(200);
  });
});

describe('DELETE /chart/account — only a never-used code dies', () => {
  test('one journal line anywhere blocks the delete and names the holdout', async () => {
    const tables: Record<string, Row[]> = {
      accounts: [acct(1, '905-0000'), acct(2, '905-0000')],
      journal_entry_lines: [{ company_id: 2, account_code: '905-0000' }],
    };
    const app = harness(tables);
    const res = await app.request('/chart/account?code=905-0000', { method: 'DELETE' });
    expect(res.status).toBe(409);
    const body = await res.json() as { error: string; used: string[] };
    expect(body.error).toBe('account_in_use');
    expect(body.used).toEqual(['GL journal lines']);
    expect(tables.accounts).toHaveLength(2); // nothing died
  });

  test('a child under it blocks too — the tree never loses a floor', async () => {
    const tables: Record<string, Row[]> = {
      accounts: [acct(1, '310-0000'), acct(1, '310-0010', { parent_code: '310-0000' })],
    };
    const app = harness(tables);
    const res = await app.request('/chart/account?code=310-0000', { method: 'DELETE' });
    expect(res.status).toBe(409);
    expect((await res.json() as { used: string[] }).used).toEqual(['sub-accounts under it']);
  });

  test('a clean code disappears from EVERY company; an unknown one is a 404', async () => {
    const tables: Record<string, Row[]> = {
      accounts: [acct(1, '2990-4100'), acct(2, '2990-4100'), acct(1, '905-0000')],
    };
    const app = harness(tables);
    const res = await app.request('/chart/account?code=2990-4100', { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, companies: 2 });
    expect(tables.accounts.map((r) => r.account_code)).toEqual(['905-0000']);
    const miss = await app.request('/chart/account?code=2990-4100', { method: 'DELETE' });
    expect(miss.status).toBe(404);
  });
});

describe('requireLeafAccount — 父户不记账 at typing time', () => {
  const ctx = (tables: Record<string, Row[]>) => ({
    get: (k: string) => (k === 'supabase' ? { from: (t: string) => new FakeQuery((tables[t] ||= []), t) } : undefined),
    json: (body: unknown, status?: number) => new Response(JSON.stringify(body), { status: status ?? 200 }),
  });

  test('a header with an ACTIVE child refuses with the owner sentence; a leaf passes', async () => {
    const tables = { accounts: [
      acct(1, '310-0000'),
      acct(1, '310-0010', { parent_code: '310-0000' }),
      acct(1, '900-X001'),
    ] };
    const refusal = await requireLeafAccount(ctx(tables), 1, '310-0000');
    expect(refusal).not.toBeNull();
    expect((await refusal!.json() as { error: string }).error).toBe('not_a_leaf_account');
    expect(await requireLeafAccount(ctx(tables), 1, '900-X001')).toBeNull();
  });

  /* docs/bugs/0693 — 900-R006 RENTAL- SHOWROOM kept three retired showrooms
     under it: still a header to the owner, and to the GL gate that refused it
     at approve. A retired child does not turn its parent back into a leaf. */
  test('a header whose children are all RETIRED stays a header — the GL gate counts every child, so this door does too', async () => {
    const tables = { accounts: [
      acct(1, '310-0000'),
      acct(1, '310-0010', { parent_code: '310-0000', is_active: false }),
    ] };
    const refusal = await requireLeafAccount(ctx(tables), 1, '310-0000');
    expect(refusal).not.toBeNull();
    expect((await refusal!.json() as { error: string }).error).toBe('not_a_leaf_account');
  });

  test('a control account (SDC/SCC/SBS) refuses even as a leaf — 由模块自动过账; SBK books on', async () => {
    const tables = { accounts: [
      acct(1, '300-0000', { special_type: 'SDC' }),
      acct(1, '400-0000', { account_type: 'LIABILITY', special_type: 'SCC' }),
      acct(1, '330-0000', { special_type: 'SBS' }),
      acct(1, '310-0010', { acc_money: true, special_type: 'SBK' }),
    ] };
    for (const code of ['300-0000', '400-0000', '330-0000']) {
      const refusal = await requireLeafAccount(ctx(tables), 1, code);
      expect(refusal, `${code} should refuse`).not.toBeNull();
      expect((await refusal!.json() as { error: string }).error).toBe('control_account_locked');
    }
    expect(await requireLeafAccount(ctx(tables), 1, '310-0010')).toBeNull();
  });
});

/* The AutoCount sections (owner 2026-09-06: 你先帮我分类,然后我自己还能调动 —
   用拖拉式). The section is part of the DEFINITION: it decides the type, it
   rides every copy, and a move carries the subtree in every company. */
describe('sections — the AutoCount account-type tree', () => {
  test('the union carries the vocabulary in render order and each row its section', async () => {
    const tables = { accounts: [
      acct(1, '310-0000', { section: 'CURRENT ASSETS' }),
      acct(1, '601-0001', { account_type: 'EXPENSE', section: 'COST OF GOODS SOLD' }),
    ] };
    const res = await harness(tables).request('/chart');
    const body = await res.json() as { sections: Array<{ section: string; type: string }>; accounts: Array<Row> };
    expect(body.sections[0]).toEqual({ section: 'CAPITAL', type: 'EQUITY' });
    expect(body.sections.map((s) => s.section)).toContain('COST OF GOODS SOLD');
    expect(body.accounts.find((a) => a.code === '601-0001')!.section).toBe('COST OF GOODS SOLD');
  });

  test('a section move re-types the account and carries its subtree in EVERY company', async () => {
    const tables = { accounts: [
      acct(1, '590-0000', { account_type: 'INCOME', section: 'SALES' }),
      acct(1, '590-0001', { account_type: 'INCOME', section: 'SALES', parent_code: '590-0000' }),
      acct(2, '590-0000', { account_type: 'INCOME', section: 'SALES' }),
      acct(1, '500-0000', { account_type: 'INCOME', section: 'SALES' }),
    ] };
    const app = harness(tables);
    const res = await app.request('/chart/update', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '590-0000', section: 'other incomes' }),
    });
    expect(res.status).toBe(200);
    for (const r of tables.accounts.filter((a) => a.account_code.startsWith('590'))) {
      expect(r.section, `${r.company_id}:${r.account_code}`).toBe('OTHER INCOMES');
    }
    /* Across a type boundary the type follows the section — CAPITAL is EQUITY. */
    const cap = await app.request('/chart/update', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '500-0000', section: 'CAPITAL' }),
    });
    expect(cap.status).toBe(200);
    expect(tables.accounts.find((a) => a.account_code === '500-0000')).toMatchObject({ section: 'CAPITAL', account_type: 'EQUITY' });
  });

  test("a line the P&L's layout has in another block than its new section comes off the layout; one whose section stays keeps its place", async () => {
    const line = (code: string) => ({ kind: 'account', code });
    const tables = {
      accounts: [
        acct(1, '900-A000', { account_type: 'EXPENSE', section: 'EXPENSES' }),
        acct(1, '900-A001', { account_type: 'EXPENSE', section: 'EXPENSES', parent_code: '900-A000' }),
        acct(1, '900-B001', { account_type: 'EXPENSE', section: 'EXPENSES' }),
      ],
      acc_report_layouts: [{ report: 'pnl', updated_at: '2026-12-01T00:00:00Z', updated_by: 'Someone', tree: { version: 1, blocks: {
        tradingIncome: [], costOfSales: [{ kind: 'category', id: 'cat:sell', label: 'Selling', children: [line('900-B001')] }], otherIncome: [], taxation: [],
        expenses: [{ kind: 'category', id: 'acc:900-A000', label: 'Admin', code: '900-A000', children: [line('900-A001')] }],
      } } }],
    };
    const app = harness(tables);
    const move = (code: string, section: string) => app.request('/chart/update', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, section }),
    });
    const blocks = () => tables.acc_report_layouts[0]!.tree.blocks;
    expect((await move('900-B001', 'EXPENSES')).status).toBe(200);
    expect(blocks().costOfSales[0]!.children).toEqual([line('900-B001')]);
    expect(tables.acc_report_layouts[0]!.updated_by).toBe('Someone');
    expect((await move('900-A000', 'COST OF GOODS SOLD')).status).toBe(200);
    expect(blocks().expenses).toEqual([{ kind: 'category', id: 'acc:900-A000', label: 'Admin', children: [] }]);
    expect(blocks().costOfSales[0]!.children).toEqual([line('900-B001')]);
    expect(tables.acc_report_layouts[0]!.updated_at).not.toBe('2026-12-01T00:00:00Z');
    expect((await move('900-B001', 'COST OF GOODS SOLD')).status).toBe(200);
    expect(blocks().costOfSales[0]!.children).toEqual([line('900-B001')]);
    expect((await move('900-B001', 'CURRENT ASSETS')).status).toBe(200);
    expect(blocks().costOfSales[0]!.children).toEqual([line('900-B001')]);
  });

  test('a CHILD does not change section on its own (子户跟着 header 走); an unknown section is named', async () => {
    const tables = { accounts: [
      acct(1, '310-0000', { section: 'CURRENT ASSETS' }),
      acct(1, '310-0010', { section: 'CURRENT ASSETS', parent_code: '310-0000' }),
    ] };
    const app = harness(tables);
    const child = await app.request('/chart/update', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '310-0010', section: 'FIXED ASSETS' }),
    });
    expect(child.status).toBe(400);
    expect((await child.json() as { error: string }).error).toBe('section_child');
    const bad = await app.request('/chart/update', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '310-0000', section: 'MYSTERY' }),
    });
    expect(bad.status).toBe(400);
    expect((await bad.json() as { message: string }).message).toContain('CURRENT ASSETS');
  });

  test('create takes the section and derives the type; no section = the default shelf; a child under another section refuses', async () => {
    const tables = { accounts: [
      acct(1, '460-0000', { account_type: 'LIABILITY', section: 'LONG TERM LIABILITIES' }),
    ] };
    const app = harness(tables);
    const bySection = await app.request('/chart/account', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '950-0001', name: 'TAX', section: 'TAXATION', companyIds: [1] }),
    });
    expect(bySection.status).toBe(200);
    expect(tables.accounts.find((a) => a.account_code === '950-0001')).toMatchObject({ section: 'TAXATION', account_type: 'EXPENSE' });
    const byType = await app.request('/chart/account', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '601-0009', name: 'PURCHASE X', accountType: 'EXPENSE', companyIds: [1] }),
    });
    expect(byType.status).toBe(200);
    expect(tables.accounts.find((a) => a.account_code === '601-0009')!.section).toBe('COST OF GOODS SOLD');
    const split = await app.request('/chart/account', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '460-0009', name: 'LOAN', section: 'CURRENT LIABILITIES', parentCode: '460-0000', companyIds: [1] }),
    });
    expect(split.status).toBe(400);
    expect((await split.json() as { error: string }).error).toBe('section_mismatch');
  });

  test('import stores the heading it was given and shelves an unknown one by type; tick-ON copies the section', async () => {
    const tables = { accounts: [] as Row[] };
    const app = harness(tables);
    const imp = await app.request('/chart/import', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyId: 1, rows: [
        { code: '201-0000', name: 'FURNITURE', accountType: 'ASSET', section: 'FIXED ASSETS', parentCode: null, accMoney: false, shared: false },
        { code: '999-0001', name: 'ODD', accountType: 'EXPENSE', section: null, parentCode: null, accMoney: false, shared: false },
      ] }),
    });
    expect(imp.status).toBe(200);
    expect(tables.accounts.find((a) => a.account_code === '201-0000')!.section).toBe('FIXED ASSETS');
    expect(tables.accounts.find((a) => a.account_code === '999-0001')!.section).toBe('EXPENSES');
    const tick = await app.request('/chart/tick', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyId: 2, code: '201-0000', active: true }),
    });
    expect(tick.status).toBe(200);
    expect(tables.accounts.find((a) => a.company_id === 2 && a.account_code === '201-0000')!.section).toBe('FIXED ASSETS');
  });
});

/* The audit rule on the chart (sister-ERP gap review BE6, 2026-11-10): every
   chart edit leaves who / when / from -> to in scm.entity_audit_log, one row per
   company touched, and a sink that cannot take the row refuses the edit BEFORE
   anything changes. Before this, none of these handlers wrote a history row. */
describe('chart edits write the audit trail', () => {
  const audit = (tables: Record<string, Row[]>) => tables.entity_audit_log ?? [];

  test('PUT /update records each company\'s before and after', async () => {
    const tables: Record<string, Row[]> = { accounts: [acct(1, '310-0010', { account_name: 'Old' }), acct(2, '310-0010', { account_name: 'Old' })] };
    const res = await harness(tables).request('/chart/update', { method: 'PUT', body: JSON.stringify({ code: '310-0010', name: 'New' }) });
    expect(res.status).toBe(200);
    const rows = audit(tables);
    expect(rows.map((r) => [r.entity_type, r.entity_id, r.company_id, r.action, r.actor_name_snapshot])).toEqual([
      ['GL_ACCOUNT', '310-0010', 1, 'UPDATE', 'Tester'],
      ['GL_ACCOUNT', '310-0010', 2, 'UPDATE', 'Tester'],
    ]);
    expect(rows[0]!.field_changes).toEqual([{ field: 'account_name', from: 'Old', to: 'New' }]);
  });

  test('DELETE records what the account was', async () => {
    const tables: Record<string, Row[]> = { accounts: [acct(1, '999-0001', { account_name: 'Gone' })] };
    const res = await harness(tables).request('/chart/account?code=999-0001', { method: 'DELETE' });
    expect(res.status).toBe(200);
    const [row] = audit(tables);
    expect(row).toMatchObject({ entity_type: 'GL_ACCOUNT', entity_id: '999-0001', company_id: 1, action: 'DELETE' });
    expect(row!.field_changes).toContainEqual({ field: 'account_name', from: 'Gone', to: null });
  });

  test('PUT /tick off records only the rows it really turned off', async () => {
    const tables: Record<string, Row[]> = { accounts: [acct(1, '300-0000'), acct(1, '300-0001', { parent_code: '300-0000' }), acct(1, '300-0002', { parent_code: '300-0000', is_active: false })] };
    const res = await harness(tables).request('/chart/tick', { method: 'PUT', body: JSON.stringify({ companyId: 1, code: '300-0000', active: false }) });
    expect(res.status).toBe(200);
    expect(audit(tables).map((r) => [r.entity_id, r.field_changes])).toEqual([
      ['300-0000', [{ field: 'is_active', from: true, to: false }]],
      ['300-0001', [{ field: 'is_active', from: true, to: false }]],
    ]);
  });

  test('PUT /rename records old code -> new code', async () => {
    const tables: Record<string, Row[]> = { accounts: [] };
    const res = await harness(tables).request('/chart/rename', { method: 'PUT', body: JSON.stringify({ oldCode: '310-0010', newCode: '310-0011' }) });
    expect(res.status).toBe(200);
    expect(audit(tables)[0]).toMatchObject({ entity_id: '310-0011', action: 'UPDATE', field_changes: [{ field: 'account_code', from: '310-0010', to: '310-0011' }] });
  });

  test('an audit sink that cannot take the row refuses the edit and changes nothing', async () => {
    const tables: Record<string, Row[]> = { accounts: [acct(1, '310-0010', { account_name: 'Old' })] };
    const res = await harness(tables, { auditDown: true }).request('/chart/update', { method: 'PUT', body: JSON.stringify({ code: '310-0010', name: 'New' }) });
    expect(res.status).toBe(409);
    expect(tables.accounts[0]!.account_name).toBe('Old');
    expect(audit(tables)).toEqual([]);
  });
});
