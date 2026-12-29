import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
// @ts-expect-error -- plain .mjs helper, no types
import { pgrestShim } from '../scripts/lib/pgrest-shim.mjs';
import { insertCreditNote, postCreditNote } from '../src/acc/credit-notes';
import { postDepositInvoice } from '../src/acc/deposit-invoices';
import { applyDocNoCounterMigration, assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* The 55% the owner set for company 2's deposit invoices on 2026-12-29 (「你帮我设定它的 cost 在 55% 吧」), put on the ones
 * already posted the way the production runner does it: the script itself, plan then apply, on a real PostgreSQL holding
 * made-up invoices that stand alone, were taken back at once, in two parts, and in part.
 * Pinned: what the plan counts, a first run of one invoice, the ledger by month before and after, that an invoice that
 * breaks half way or reads back wrong leaves nothing behind, that a second run finds nothing, and that company 1 is not
 * touched.
 * SKIPPED, not failed, without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const backend = fileURLToPath(new URL('..', import.meta.url));

const ID = 'id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint NOT NULL';
const NOW = 'timestamptz NOT NULL DEFAULT now()';
const SCHEMA = `
  DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF; END $$;
  GRANT USAGE ON SCHEMA scm TO service_role;
  CREATE TABLE public.companies (id bigint PRIMARY KEY, code text NOT NULL, name text);
  CREATE TABLE scm.accounts (company_id bigint NOT NULL, account_code text NOT NULL, account_name text NOT NULL, account_type text NOT NULL, parent_code text, is_active boolean NOT NULL DEFAULT true, PRIMARY KEY (company_id, account_code));
  CREATE TABLE scm.acc_account_roles (company_id integer NOT NULL, role text NOT NULL, account_code text NOT NULL);
  CREATE TABLE scm.acc_company_settings (company_id bigint PRIMARY KEY, deposit_cost_pct numeric(5,2), updated_at timestamptz, updated_by text);
  CREATE TABLE scm.acc_deposit_invoices (${ID}, di_number text NOT NULL, payment_source text NOT NULL DEFAULT 'SOPAY', payment_id text NOT NULL, so_doc_no text NOT NULL, party_code text, party_name text,
    invoice_date date NOT NULL, amount_sen bigint NOT NULL CHECK (amount_sen > 0), cost_sen bigint, method text, status text NOT NULL DEFAULT 'ISSUED', je_no text, credit_note_id uuid, cancel_reason text,
    created_at ${NOW}, created_by text, cancelled_at timestamptz, cancelled_by text, UNIQUE (company_id, di_number));
  CREATE TABLE scm.acc_credit_notes (${ID}, note_number text NOT NULL, kind text NOT NULL, party_type text NOT NULL, party_code text, party_name text, supplier_id uuid, debtor_id uuid, so_doc_no text, sales_invoice_id uuid,
    ap_invoice_id uuid, purchase_invoice_id uuid, delivery_return_id uuid, source_doc_no text, note_date date NOT NULL, total_sen bigint NOT NULL DEFAULT 0, reason text, notes text, status text NOT NULL DEFAULT 'DRAFT',
    je_no text, created_at ${NOW}, created_by text, updated_at ${NOW}, posted_at timestamptz, posted_by text, cancelled_at timestamptz, cancelled_by text, refund_pv_id uuid, converted_payment_id uuid,
    opening boolean NOT NULL DEFAULT false, UNIQUE (company_id, note_number));
  CREATE TABLE scm.acc_credit_note_lines (${ID}, note_id uuid NOT NULL, line_no integer NOT NULL, description text, account_code text NOT NULL, amount_sen bigint NOT NULL CHECK (amount_sen > 0), project_id bigint,
    delivery_return_item_id uuid, qty integer);
  CREATE TABLE scm.journal_entries (${ID}, je_no text NOT NULL UNIQUE, entry_date date NOT NULL, source_type text NOT NULL, source_doc_no text, narration text, total_debit_sen bigint NOT NULL DEFAULT 0,
    total_credit_sen bigint NOT NULL DEFAULT 0, posted boolean NOT NULL DEFAULT false, posted_at timestamptz, posted_by uuid, reversed boolean NOT NULL DEFAULT false, reversed_by_je uuid, created_at ${NOW}, created_by uuid,
    opening boolean NOT NULL DEFAULT false);
  CREATE UNIQUE INDEX acc_je_one_active_source ON scm.journal_entries (company_id, source_type, source_doc_no) WHERE posted AND NOT reversed AND source_doc_no IS NOT NULL AND source_type NOT LIKE '%\\_REVERSAL';
  CREATE TABLE scm.journal_entry_lines (${ID}, journal_entry_id uuid NOT NULL REFERENCES scm.journal_entries(id), line_no integer NOT NULL, account_code text NOT NULL, debit_sen bigint NOT NULL DEFAULT 0,
    credit_sen bigint NOT NULL DEFAULT 0, party_type text, party_code text, party_name text, notes text, project_id bigint);
  CREATE FUNCTION scm.fn_check_je_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE dr bigint; cr bigint;
  BEGIN
    IF NEW.posted AND NOT OLD.posted THEN
      SELECT COALESCE(SUM(debit_sen), 0), COALESCE(SUM(credit_sen), 0) INTO dr, cr FROM scm.journal_entry_lines WHERE journal_entry_id = NEW.id;
      IF dr <> cr OR dr = 0 THEN RAISE EXCEPTION 'entry % does not balance: % / %', NEW.je_no, dr, cr; END IF;
    END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER trg_je_balanced BEFORE UPDATE ON scm.journal_entries FOR EACH ROW EXECUTE FUNCTION scm.fn_check_je_balanced();
  CREATE FUNCTION scm.fn_breaks() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'broken on purpose'; END $$;
  CREATE FUNCTION scm.fn_strays() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.project_id := 7; RETURN NEW; END $$;
  INSERT INTO public.companies VALUES (1, 'HOUZS', 'One'), (2, '2990', 'Two');
  INSERT INTO scm.acc_company_settings (company_id) VALUES (1), (2);
  ${[1, 2].map((co) => `INSERT INTO scm.accounts (company_id, account_code, account_name, account_type) VALUES
    (${co}, '300-0000', 'DEBTORS', 'ASSET'), (${co}, '410-0080', 'DEPOSIT COST ACCRUAL', 'LIABILITY'), (${co}, '509-0000', 'DEPOSITS', 'INCOME'), (${co}, '619-0000', 'COST BASED ON DEPOSIT (34%)', 'EXPENSE');`).join('')}`;

const DATE_AS_TEXT = { dateText: { to: 1082, from: [1082], serialize: (x: unknown) => x, parse: (x: unknown) => x } };
const PREFIX: Record<number, string> = { 1: 'HC-', 2: '2990-' };
let sql: Sql;

/** A deposit invoice posted as the app posts it, under the share its company books at that moment. */
async function deposit(companyId: number, diNumber: string, amountSen: number, invoiceDate: string): Promise<void> {
  const party = `cust-${diNumber.slice(-3)}`;
  const [row] = await sql`
    INSERT INTO scm.acc_deposit_invoices (company_id, di_number, payment_id, so_doc_no, party_code, party_name, invoice_date, amount_sen)
    VALUES (${companyId}, ${diNumber}, ${`pay-${diNumber}`}, ${`SO-${diNumber}`}, ${party}, 'Customer', ${invoiceDate}, ${amountSen}) RETURNING id::text AS id`;
  expect(await postDepositInvoice(pgrestShim(sql, 'scm'), {
    id: String(row!.id), companyId, diNumber, soDocNo: `SO-${diNumber}`, partyCode: party, partyName: 'Customer', amountSen, invoiceDate,
  })).toMatchObject({ ok: true, status: 'posted' });
}

/** A posted note that takes part or all of a deposit back. */
async function takenBack(companyId: number, diNumber: string, amountSen: number, noteDate: string, postedAt: string): Promise<string> {
  const sb = pgrestShim(sql, 'scm');
  const made = await insertCreditNote(sb, {
    companyId, docPrefix: PREFIX[companyId]!, kind: 'CN', party: { code: `cust-${diNumber.slice(-3)}`, name: 'Customer' }, soDocNo: `SO-${diNumber}`, sourceDocNo: diNumber,
    noteDate, reason: 'Taken back', lines: [{ description: 'Deposit', code: '509-0000', amountSen }], createdBy: null,
  });
  if (!made.ok) throw new Error(made.reason);
  expect(await postCreditNote(sb, { companyId, note: made.note, actor: null })).toMatchObject({ ok: true, status: 'posted' });
  await sql`UPDATE scm.acc_credit_notes SET posted_at = ${postedAt} WHERE id = ${made.note.id}`;
  return String(made.note.note_number);
}

type Ran = { code: number; out: string };
const run = (env: Record<string, string> = {}): Promise<Ran> => new Promise((done) => {
  execFile(`${backend}node_modules/.bin/tsx`, ['scripts/backfill-deposit-invoice-cost.mjs'], {
    cwd: backend, env: { ...process.env, GITHUB_ACTIONS: '', DATABASE_URL: url, MODE: 'plan', APPLY: '', CONFIRM: '', PLAN_ID: '', COMPANY_ID: '2', PCT: '55', ...env },
  }, (error, stdout, stderr) => done({ code: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}` }));
});
const PHRASE = 'BOOK DEPOSIT INVOICE COST';
const idOf = (out: string): string => /PLAN_ID ([0-9a-f]{12})/.exec(out)?.[1] ?? '';
const planned = async (env: Record<string, string> = {}): Promise<Ran> => run({ ...env, MODE: 'apply', CONFIRM: PHRASE, PLAN_ID: idOf((await run(env)).out) });

/** Each month's net per account, debits as plus, both sides of a reversed entry left out — as every report reads it. */
async function months(company: number): Promise<Record<string, Record<string, number>>> {
  const rows = await sql`
    SELECT to_char(e.entry_date, 'YYYY-MM') AS month, l.account_code, SUM(l.debit_sen - l.credit_sen)::int AS sen
      FROM scm.journal_entries e JOIN scm.journal_entry_lines l ON l.journal_entry_id = e.id
     WHERE e.company_id = ${company} AND e.posted AND NOT e.reversed AND e.reversed_by_je IS NULL
     GROUP BY 1, 2 HAVING SUM(l.debit_sen - l.credit_sen) <> 0 ORDER BY 1, 2`;
  const out: Record<string, Record<string, number>> = {};
  for (const r of rows) (out[String(r.month)] ??= {})[String(r.account_code)] = Number(r.sen);
  return out;
}

/** Everything a company has on file, row by row. */
const onFile = async (company: number): Promise<string> => {
  const parts = await Promise.all(['acc_company_settings', 'accounts', 'acc_deposit_invoices', 'acc_credit_notes', 'acc_credit_note_lines', 'journal_entries', 'journal_entry_lines']
    .map((t) => sql.unsafe(`SELECT COALESCE(json_agg(x ORDER BY x::text), '[]')::text AS rows FROM (SELECT * FROM scm.${t} WHERE company_id = ${company}) x`)));
  return parts.map((p) => String(p[0]!.rows)).join('\n');
};

/** An apply while a trigger spoils what each invoice writes: it ends in an error and leaves the company's papers as they were. */
async function spoiled(trigger: string): Promise<string> {
  const before = await onFile(2);
  await sql.unsafe(`CREATE TRIGGER spoils ${trigger}`);
  const on = /ON (scm\.\w+)/.exec(trigger)![1];
  try {
    const r = await planned();
    expect(r, r.out).toMatchObject({ code: 1 });
    expect(r.out).toContain('Posted again with the cost: 0 invoice(s), 0 note(s); no longer due: 0; refused or broken: 3; not started: 0;');
    expect(await onFile(2)).toBe(before);
    return r.out;
  } finally {
    await sql.unsafe(`DROP TRIGGER spoils ON ${on}`);
  }
}

let company1 = '';
let parts: string[] = [];

describePg('the deposit cost of the invoices already posted, put on by the script itself', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    sql = postgres(url, { max: 4, prepare: false, types: DATE_AS_TEXT, onnotice: () => {} }) as unknown as Sql;
    await sql.unsafe(`DROP SCHEMA IF EXISTS scm CASCADE; DROP TABLE IF EXISTS public.companies CASCADE; CREATE SCHEMA scm; ${SCHEMA}`);
    await applyDocNoCounterMigration(sql);

    await deposit(2, '2990-DI-2606-001', 100_000, '2026-06-12');
    await deposit(2, '2990-DI-2606-002', 200_000, '2026-06-20');
    await deposit(2, '2990-DI-2609-001', 100_000, '2026-09-05');
    await deposit(2, '2990-DI-2610-001', 40_000, '2026-10-08');
    await takenBack(2, '2990-DI-2606-002', 200_000, '2026-07-03', '2026-07-03T02:00:00Z');
    parts = [await takenBack(2, '2990-DI-2609-001', 10, '2026-10-03', '2026-10-06T02:00:00Z'), await takenBack(2, '2990-DI-2609-001', 99_990, '2026-10-05', '2026-10-05T02:00:00Z')];
    await takenBack(2, '2990-DI-2610-001', 10_000, '2026-11-02', '2026-11-02T02:00:00Z');

    await deposit(1, 'HC-DI-2609-001', 100_000, '2026-09-03');
    await takenBack(1, 'HC-DI-2609-001', 100_000, '2026-10-02', '2026-10-02T02:00:00Z');
    await sql`UPDATE scm.acc_company_settings SET deposit_cost_pct = 34 WHERE company_id = 1`;
    await deposit(1, 'HC-DI-2609-002', 50_000, '2026-09-04');

    await sql.unsafe(`
      UPDATE scm.acc_deposit_invoices SET cost_sen = NULL WHERE di_number = '2990-DI-2606-001';
      INSERT INTO scm.acc_deposit_invoices (company_id, di_number, payment_id, so_doc_no, invoice_date, amount_sen, status) VALUES (2, '2990-DI-2606-003', 'pay-x', 'SO-X', '2026-06-21', 70000, 'CANCELLED');
      INSERT INTO scm.acc_credit_notes (company_id, note_number, kind, party_type, source_doc_no, note_date, total_sen, status) VALUES (2, '2990-CN-2606-900', 'CN', 'CUSTOMER', '2990-DI-2606-001', '2026-06-13', 100000, 'CANCELLED');`);
    company1 = await onFile(1);
  }, 60_000);
  afterAll(async () => {
    await sql?.unsafe('DROP SCHEMA IF EXISTS scm CASCADE; DROP TABLE IF EXISTS public.companies CASCADE;');
    await sql?.end({ timeout: 5 });
  });

  test('the plan counts the papers month by month and writes nothing; a first run of one sets the share, the account and that one alone', async () => {
    const before = await onFile(2);
    const plan = await run();
    expect(plan, plan.out).toMatchObject({ code: 0 });
    expect(plan.out).toContain('books no deposit cost yet; to book 55%: 4 deposit invoice(s) to post again, and 4 credit note(s) against them.\n'
      + '  2026-06: 2 invoice(s), 0 note(s)\n  2026-07: 0 invoice(s), 1 note(s)\n  2026-09: 1 invoice(s), 0 note(s)\n  2026-10: 1 invoice(s), 2 note(s)\n  2026-11: 0 invoice(s), 1 note(s)\n'
      + '  account 619-0000: "COST BASED ON DEPOSIT (34%)" -> "COST BASED ON DEPOSIT (55%)"\n');
    expect(plan.out).toContain('PLAN only — nothing was written');
    expect(await run({ MODE: 'apply', CONFIRM: PHRASE, PLAN_ID: '0123456789ab' })).toMatchObject({ code: 2, out: expect.stringContaining('Nothing was written') });
    expect(await run({ LIMIT: 'one' })).toMatchObject({ code: 2 });
    expect(await onFile(2)).toBe(before);

    const first = await planned({ LIMIT: '1' });
    expect(first, first.out).toMatchObject({ code: 0 });
    expect(first.out).toContain('3 more wait: LIMIT 1.');
    expect(first.out).toContain('company 2 books 55%; 1 deposit invoice(s) and 0 note(s) each on one standing entry of its own day with the cost it books or releases; 3 invoice(s) still without a cost.');
    expect(await sql`SELECT deposit_cost_pct::int AS pct, updated_by FROM scm.acc_company_settings WHERE company_id = 2`).toEqual([{ pct: 55, updated_by: 'Claude, for the owner (2026-12-29)' }]);
    expect(await sql`SELECT account_name FROM scm.accounts WHERE account_code = '619-0000' ORDER BY company_id`).toEqual([{ account_name: 'COST BASED ON DEPOSIT (34%)' }, { account_name: 'COST BASED ON DEPOSIT (55%)' }]);
    expect(await sql`SELECT di_number, cost_sen::int AS cost_sen FROM scm.acc_deposit_invoices WHERE company_id = 2 AND cost_sen > 0`).toEqual([{ di_number: '2990-DI-2606-001', cost_sen: 55_000 }]);
  }, 90_000);

  test('an invoice whose note breaks half way, or whose note reads back wrong, stays as it was, its note with it', async () => {
    const broke = await spoiled('BEFORE UPDATE ON scm.acc_credit_notes FOR EACH ROW EXECUTE FUNCTION scm.fn_breaks()');
    for (const di of ['2990-DI-2606-002', '2990-DI-2609-001', '2990-DI-2610-001']) expect(broke).toMatch(new RegExp(`BROKEN ${di}: .*broken on purpose`));
    expect(broke).toContain('STOPPED: 3 went wrong.');
    const strayed = await spoiled(`BEFORE INSERT ON scm.journal_entry_lines FOR EACH ROW WHEN (NEW.account_code = '619-0000' AND NEW.credit_sen > 0) EXECUTE FUNCTION scm.fn_strays()`);
    expect(strayed).toMatch(/BROKEN 2990-DI-2606-002: it reads back wrong: .* with its share of the cost released/);
  }, 90_000);

  test('the rest: each on its own day, a deposit taken back in full keeps no cost, one taken back in part keeps its part, the sales stay', async () => {
    const before = await months(2);
    const r = await planned();
    expect(r, r.out).toMatchObject({ code: 0 });
    expect(r.out).toContain('3 deposit invoice(s) and 4 note(s) each on one standing entry of its own day with the cost it books or releases; 0 invoice(s) still without a cost.');
    const after = await months(2);
    expect(after).toEqual({
      '2026-06': { '300-0000': 300_000, '509-0000': -300_000, '619-0000': 165_000, '410-0080': -165_000 },
      '2026-07': { '300-0000': -200_000, '509-0000': 200_000, '619-0000': -110_000, '410-0080': 110_000 },
      '2026-09': { '300-0000': 100_000, '509-0000': -100_000, '619-0000': 55_000, '410-0080': -55_000 },
      '2026-10': { '300-0000': -60_000, '509-0000': 60_000, '619-0000': -33_000, '410-0080': 33_000 },
      '2026-11': { '300-0000': -10_000, '509-0000': 10_000, '619-0000': -5_500, '410-0080': 5_500 },
    });
    for (const m of Object.keys(after)) expect([after[m]!['300-0000'], after[m]!['509-0000']]).toEqual([before[m]!['300-0000'], before[m]!['509-0000']]);
    const released = await sql`
      SELECT n.note_number, l.credit_sen::int AS sen FROM scm.acc_credit_notes n JOIN scm.journal_entries e ON e.je_no = n.je_no JOIN scm.journal_entry_lines l ON l.journal_entry_id = e.id AND l.account_code = '619-0000'
       WHERE n.source_doc_no = '2990-DI-2609-001' ORDER BY n.note_number`;
    expect(released).toEqual([{ note_number: parts[0], sen: 5 }, { note_number: parts[1], sen: 54_995 }]);
    expect(await sql`
      SELECT c.je_no FROM scm.journal_entries c JOIN scm.journal_entries o ON o.id = c.reversed_by_je
       WHERE c.source_type LIKE '%\\_REVERSAL' AND (c.entry_date <> o.entry_date OR NOT c.posted OR NOT o.reversed)`).toEqual([]);
    const again = await run();
    expect(again).toMatchObject({ code: 0, out: expect.stringContaining('Nothing to do.') });
  }, 90_000);

  test('company 1 is as it was, another share is refused for it, and its own plan lists the one it has without a cost', async () => {
    expect(await onFile(1)).toBe(company1);
    expect(await run({ COMPANY_ID: '1' })).toMatchObject({ code: 1, out: expect.stringContaining('company 1 already books 34% — not 55%. Nothing was written.') });
    expect((await run({ COMPANY_ID: '1', PCT: '34' })).out).toContain('books 34%; to book 34%: 1 deposit invoice(s) to post again, and 1 credit note(s) against them.');
  }, 60_000);
});
