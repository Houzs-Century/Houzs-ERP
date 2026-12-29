/* Editing a credit or debit note after it is posted (owner 2026-12-29:
   「可以做了」 — the way a posted supplier bill is edited). Pinned:
     • the old entry gets its contra dated as the note was, a fresh entry books
       what is saved dated as the note now is, the note names the fresh one,
       and ONE entry stands for the note however often it is edited;
     • the number, the party and the knock-off stay; the event of a knocked-off
       bill rides the new account;
     • the total cannot fall below what is knocked off, the ticks are not taken
       here, a note that answers a deposit, an opening one and a cancelled one
       are left alone;
     • it is one transaction: refused part-way, nothing changed;
     • one row in the change history says what changed. */

import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeDeferScmAfterCommit, fakeRunScmPgCommand } from './lib/fake-scm-command';

let meanwhile: (() => void) | null = null;
/* The edit commits inside one PG transaction; here on the fake, with its rollback. */
vi.mock('../src/scm/lib/pg-supabase-transaction', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runScmPgCommand: (...args: Parameters<typeof fakeRunScmPgCommand>) => {
    meanwhile?.();
    return fakeRunScmPgCommand(...args);
  },
  deferScmAfterCommit: fakeDeferScmAfterCommit,
}));
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { creditNotes } from '../src/scm/routes/credit-notes';

const CO = 1;
const KEYS = ['scm.payment_voucher.create', 'scm.payment_voucher.write', 'scm.payment_voucher.post', 'scm.payment_voucher.cancel'];
const FAIR = 501;

const acct = (code: string, name: string, type: string, over: Row = {}): Row => ({
  company_id: CO, account_code: code, account_name: name, account_type: type, parent_code: null, is_active: true, special_type: null, ...over,
});

function harness(perms: readonly string[] = KEYS) {
  const sb = fakeSb({
    accounts: [
      acct('300-0000', 'ACCOUNT RECEIVABLE', 'ASSET', { special_type: 'SDC' }),
      acct('305-0000', 'OTHER DEBTORS', 'ASSET', { special_type: 'SDC' }),
      acct('400-0000', 'ACCOUNT PAYABLE', 'LIABILITY', { special_type: 'SCC' }),
      acct('405-0000', 'OTHER CREDITORS', 'LIABILITY', { special_type: 'SCC' }),
      acct('510-0000', 'RETURN INWARDS', 'INCOME'),
      acct('520-0000', 'DISCOUNT ALLOWED', 'INCOME'),
      acct('612-0000', 'PURCHASES RETURN', 'EXPENSE'),
      acct('900-R032', 'RENTAL ( EVENT )', 'EXPENSE'),
    ],
    suppliers: [{ id: 'sup-1', company_id: CO, code: '405-X001', name: 'EXAMPLE HALLS SDN BHD', status: 'ACTIVE' }],
    mfg_sales_orders: [{ doc_no: 'HC-SO-000001', company_id: CO, debtor_code: 'C-1', debtor_name: 'Ali Example', customer_id: 'cust-1', status: 'DELIVERED' }],
    sales_invoices: [],
    ap_invoices: [{ id: 'api-1', company_id: CO, invoice_number: 'HC-API-2610-001', supplier_id: 'sup-1', invoice_date: '2026-10-01', total_sen: 1_000_000, paid_sen: 0, status: 'POSTED' }],
    ap_invoice_lines: [{ id: 'apl-1', company_id: CO, invoice_id: 'api-1', line_no: 1, debit_account_code: '900-R032', amount_sen: 1_000_000, project_id: FAIR }],
    purchase_invoices: [],
    acc_deposit_invoices: [{ id: 'di-1', company_id: CO, di_number: 'HC-DI-2610-001', credit_note_id: null, status: 'ISSUED', amount_sen: 50_000, cost_sen: 0 }],
    acc_account_roles: [],
    acc_credit_notes: [], acc_credit_note_lines: [], acc_credit_note_allocations: [],
    journal_entries: [], journal_entry_lines: [],
  }, {}, [], ['journal_entry_lines']);
  sb.rpcHandlers.settle_api_paid_sen = (args: Record<string, unknown>) => {
    const row = (sb.tables.ap_invoices as Row[]).find((r) => r.id === args.p_id)!;
    row.paid_sen = Number(row.paid_sen) + Number(args.p_delta ?? 0);
    row.status = 'PARTIALLY_PAID';
    return [{ applied_sen: Number(args.p_delta ?? 0), new_paid_sen: row.paid_sen, new_status: row.status }];
  };
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID } as never);
    c.set('houzsUser' as never, { name: 'Tester', permissions_set: perms } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    c.set('companies' as never, [{ id: CO, code: 'HOUZS' }] as never);
    c.set('companyCode' as never, 'HOUZS' as never);
    await next();
  });
  app.route('/credit-notes', creditNotes);
  const env = {
    DB: { prepare: (q: string) => ({ bind: (...ids: unknown[]) => ({ all: async () => ({ results: /FROM projects p/.test(q) && ids.includes(FAIR) ? [{ id: FAIR, name: 'Example fair', company_id: CO }] : [] }) }) }) },
  };
  const req = async (path: string, method: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as Row };
  };
  const entries = () => (sb.tables.journal_entries as Row[]).map((j) => ({
    no: j.je_no, type: j.source_type, date: j.entry_date, live: j.source_type === 'CN' || j.source_type === 'SCN' || j.source_type === 'DN' ? !j.reversed : false,
    legs: (sb.tables.journal_entry_lines as Row[]).filter((l) => l.journal_entry_id === j.id)
      .map((l) => [l.account_code, Number(l.debit_sen) - Number(l.credit_sen), l.project_id ?? null]),
  }));
  const note = (id: string) => (sb.tables.acc_credit_notes as Row[]).find((n) => n.id === id)!;
  return { req, sb, entries, note };
}
type H = ReturnType<typeof harness>;

const postNote = async (h: H, body: Row): Promise<string> => {
  const raised = await h.req('/credit-notes', 'POST', body);
  expect(raised.status, JSON.stringify(raised.body)).toBe(201);
  const id = String((raised.body.note as Row).id);
  const posted = await h.req(`/credit-notes/${id}/post`, 'POST');
  expect(posted.status, JSON.stringify(posted.body)).toBe(200);
  return id;
};
const RENT_CREDIT = {
  kind: 'SCN', supplierId: 'sup-1', noteDate: '2026-10-20', reason: 'Hall smaller than booked', allocations: [{ kind: 'API', id: 'api-1', amountSen: 200_000 }],
  lines: [{ description: 'Rental credit', accountCode: '612-0000', amountSen: 200_000 }],
};
const RETURN = { kind: 'CN', soDocNo: 'HC-SO-000001', noteDate: '2026-10-05', reason: 'Scratched leg', lines: [{ description: 'Goodwill', amountSen: 15_000 }] };

beforeEach(() => { meanwhile = null; });

describe('a posted note is edited as a posted bill is', () => {
  test('its account: the contra on the old date, a fresh entry with the knocked-off bill\'s event, the note naming it, the knock-off as it was', async () => {
    const h = harness();
    const id = await postNote(h, RENT_CREDIT);
    const first = h.note(id).je_no;
    const res = await h.req(`/credit-notes/${id}`, 'PATCH', { lines: [{ description: 'Rental credit', accountCode: '900-R032', amountSen: 200_000 }] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ ok: true, reposted: true, note: { status: 'POSTED', note_number: 'HC-SCN-2610-001', total_sen: 200_000 } });

    const all = h.entries();
    expect(all.map((e) => [e.type, e.date, e.live])).toEqual([['SCN', '2026-10-20', false], ['SCN_REVERSAL', '2026-10-20', false], ['SCN', '2026-10-20', true]]);
    expect(all[1]!.legs).toEqual([['405-0000', -200_000, null], ['612-0000', 200_000, FAIR]]);
    expect(all[2]!.legs).toEqual([['405-0000', 200_000, null], ['900-R032', -200_000, FAIR]]);
    expect(res.body.jeNo).toBe(all[2]!.no);
    expect(h.note(id).je_no).toBe(all[2]!.no);
    expect(all[2]!.no).not.toBe(first);

    expect((h.sb.tables.ap_invoices as Row[])[0]).toMatchObject({ paid_sen: 200_000 });
    expect((h.sb.tables.acc_credit_note_allocations as Row[]).map((a) => Number(a.applied_sen))).toEqual([200_000]);
    expect((h.sb.tables.entity_audit_log as Row[]).filter((r) => r.action === 'UPDATE').map((r) => [r.entity_id, r.actor_name_snapshot, r.field_changes])).toEqual([[id, 'Tester', [
      { field: 'lines', from: '612-0000 RM 2,000.00', to: '900-R032 RM 2,000.00' },
      { field: 'jeNo', from: first, to: all[2]!.no },
    ]]]);
  });

  test('its date and its amount, twice: each contra on the date its entry had, one entry standing', async () => {
    const h = harness();
    const id = await postNote(h, RETURN);
    expect((await h.req(`/credit-notes/${id}`, 'PATCH', { noteDate: '2026-10-08', reason: 'Two legs', lines: [{ amountSen: 30_000 }] })).status).toBe(200);
    expect((await h.req(`/credit-notes/${id}`, 'PATCH', { noteDate: '2026-11-02' })).status).toBe(200);
    const all = h.entries();
    expect(all.map((e) => [e.type, e.date, e.live])).toEqual([
      ['CN', '2026-10-05', false], ['CN_REVERSAL', '2026-10-05', false],
      ['CN', '2026-10-08', false], ['CN_REVERSAL', '2026-10-08', false],
      ['CN', '2026-11-02', true],
    ]);
    expect(all[4]!.legs).toEqual([['510-0000', 30_000, null], ['300-0000', -30_000, null]]);
    expect(h.note(id)).toMatchObject({ note_number: 'HC-CN-2610-001', note_date: '2026-11-02', total_sen: 30_000, reason: 'Two legs', status: 'POSTED', je_no: all[4]!.no });
  });

  test('a debit note the same', async () => {
    const h = harness();
    const id = await postNote(h, { kind: 'DN', soDocNo: 'HC-SO-000001', noteDate: '2026-10-05', lines: [{ accountCode: '520-0000', amountSen: 2_000 }] });
    expect((await h.req(`/credit-notes/${id}`, 'PATCH', { lines: [{ accountCode: '510-0000', amountSen: 2_500 }] })).status).toBe(200);
    expect(h.entries().filter((e) => e.live).map((e) => e.legs)).toEqual([[['300-0000', 2_500, null], ['510-0000', -2_500, null]]]);
  });
});

describe('what a posted note refuses', () => {
  const refused = async (h: H, id: string, body: Row, status: number, error: string) => {
    const before = JSON.stringify([h.sb.tables.acc_credit_notes, h.sb.tables.acc_credit_note_lines, h.sb.tables.journal_entries]);
    const res = await h.req(`/credit-notes/${id}`, 'PATCH', body);
    expect([res.status, res.body.error], JSON.stringify(res.body)).toEqual([status, error]);
    expect(JSON.stringify([h.sb.tables.acc_credit_notes, h.sb.tables.acc_credit_note_lines, h.sb.tables.journal_entries])).toBe(before);
    return String(res.body.message);
  };

  test('a total below what it has knocked off, and ticks sent with the edit', async () => {
    const h = harness();
    const id = await postNote(h, RENT_CREDIT);
    expect(await refused(h, id, { lines: [{ accountCode: '900-R032', amountSen: 199_999 }] }, 409, 'total_below_applied'))
      .toBe('HC-SCN-2610-001 has already knocked off RM 2,000.00 — its total cannot fall below that. Take some back under Knock off first.');
    await refused(h, id, { allocations: [] }, 409, 'knock_off_on_note');
  });

  test('a note that answers a deposit, and a reference that would make it answer one', async () => {
    const h = harness();
    const id = await postNote(h, RETURN);
    expect(await refused(h, id, { sourceDocNo: 'HC-DI-2610-001' }, 409, 'deposit_reference')).toContain('HC-DI-2610-001 is a deposit\'s reference');
    (h.sb.tables.acc_deposit_invoices as Row[])[0]!.credit_note_id = id;
    expect(await refused(h, id, { reason: 'x' }, 409, 'deposit_note'))
      .toBe('HC-CN-2610-001 closes deposit invoice HC-DI-2610-001 at the final invoice — its date and amount are the deposit\'s, so it is not edited.');
  });

  test('a cancelled note, an opening one, and a user without the key', async () => {
    const h = harness();
    const id = await postNote(h, RETURN);
    h.note(id).opening = true;
    await refused(h, id, { reason: 'x' }, 409, 'opening_document');
    h.note(id).opening = false;
    expect((await h.req(`/credit-notes/${id}/cancel`, 'POST')).status).toBe(200);
    await refused(h, id, { reason: 'x' }, 409, 'cancelled');
    expect((await harness(['scm.access']).req('/credit-notes/any', 'PATCH', { reason: 'x' })).status).toBe(403);
  });

  test('cancelled by someone else in the meantime, or an entry the books refuse: nothing is changed', async () => {
    const h = harness();
    const id = await postNote(h, RETURN);
    meanwhile = () => { h.note(id).status = 'CANCELLED'; };
    const late = await h.req(`/credit-notes/${id}`, 'PATCH', { lines: [{ amountSen: 1 }] });
    expect([late.status, late.body.error]).toEqual([409, 'changed']);
    expect((h.sb.tables.acc_credit_note_lines as Row[]).map((l) => Number(l.amount_sen))).toEqual([15_000]);

    h.note(id).status = 'POSTED';
    meanwhile = () => { h.sb.tables.accounts!.splice(h.sb.tables.accounts!.findIndex((a) => a.account_code === '510-0000'), 1); };
    const failed = await h.req(`/credit-notes/${id}`, 'PATCH', { noteDate: '2026-11-02', lines: [{ amountSen: 1 }] });
    expect(failed.status).toBe(500);
    expect(h.note(id)).toMatchObject({ note_date: '2026-10-05', total_sen: 15_000 });
    expect(h.entries().map((e) => [e.type, e.live])).toEqual([['CN', true]]);
  });
});
