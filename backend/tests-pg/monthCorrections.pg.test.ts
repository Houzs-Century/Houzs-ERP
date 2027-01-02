import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
// @ts-expect-error -- plain .mjs helper, no types
import { pgrestShim } from '../scripts/lib/pgrest-shim.mjs';
// @ts-expect-error -- plain .mjs helper, no types
import { wholeOrNothing } from '../scripts/lib/whole-or-nothing.mjs';
import { creditMoneyThatLeft, takeFromDepositInvoices } from '../src/acc/deposit-refunds';
import { createSalesInvoiceFromDoLines } from '../src/scm/lib/si-from-do';
import { reverseSiRevenue } from '../src/scm/lib/post-si-revenue';
import { resyncPiAccounting } from '../src/scm/routes/accounting';
import { applyDocNoCounterMigration, assertDisposableTestDatabase } from './lib/doc-no-fixture';

/* The corrections the owner asked for on 2026-12-21 (「一起修」), run the way the production runner runs them: the
 * scripts themselves, plan then apply, on a real PostgreSQL holding made-up orders of every kind they correct.
 * Pinned: what each plan lists, what stands in the ledger by month before and after, that a second run finds nothing,
 * that an item that breaks half way leaves nothing behind, that an invoice without its entry is finished and never
 * doubled, and that company 2 is not touched.
 * SKIPPED, not failed, without TEST_DATABASE_URL. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const backend = fileURLToPath(new URL('..', import.meta.url));

const TYPES = `
  CREATE TYPE scm.currency_code AS ENUM ('MYR', 'RMB', 'CNY', 'USD', 'SGD');
  CREATE TYPE scm.do_status AS ENUM ('DRAFT', 'LOADED', 'DISPATCHED', 'IN_TRANSIT', 'SIGNED', 'DELIVERED', 'INVOICED', 'CANCELLED');
  CREATE TYPE scm.material_kind AS ENUM ('mfg_product', 'fabric', 'raw');
  CREATE TYPE scm.mfg_so_status AS ENUM ('DRAFT', 'CONFIRMED', 'IN_PRODUCTION', 'READY_TO_SHIP', 'SHIPPED', 'DELIVERED', 'INVOICED', 'CLOSED', 'ON_HOLD', 'CANCELLED');
  CREATE TYPE scm.purchase_invoice_status AS ENUM ('DRAFT', 'POSTED', 'PARTIALLY_PAID', 'PAID', 'CANCELLED', 'VOID', 'ON_HOLD');
  CREATE TYPE scm.sales_invoice_status AS ENUM ('DRAFT', 'SENT', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'CANCELLED', 'VOID');`;
const ID = 'id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint NOT NULL';
const NOW = 'timestamptz NOT NULL DEFAULT now()';
const SEN = 'integer NOT NULL DEFAULT 0';
const CUSTOMER = `agent text, email text, customer_type text, building_type text, branding text, venue text, venue_id uuid, ref text, customer_so_no text,
  po_doc_no text, sales_location text, customer_state text, customer_country text, customer_delivery_date date, note text, address1 text, address2 text, city text,
  state text, postcode text, phone text, emergency_contact_name text, emergency_contact_phone text, emergency_contact_relationship text, salesperson_id uuid`;
const LINE = `item_code text NOT NULL, description text, description2 text, item_group text, qty integer NOT NULL, unit_price_sen ${SEN}, unit_cost_sen ${SEN},
  discount_sen ${SEN}, uom text NOT NULL DEFAULT 'UNIT', gap_inches integer, divan_height_inches integer, divan_price_sen ${SEN}, leg_height_inches integer, leg_price_sen ${SEN},
  custom_specials jsonb, line_suffix text, special_order_price_sen ${SEN}, variants jsonb, line_no integer, line_delivery_date date, linked_ac_dtlkey bigint, created_at ${NOW}`;
const TABLES = `
  CREATE TABLE public.companies (id bigint PRIMARY KEY, code text NOT NULL, name text);
  CREATE TABLE scm.app_config (key text PRIMARY KEY, value text NOT NULL);
  CREATE TABLE scm.accounts (account_code text NOT NULL, account_name text NOT NULL, account_type text NOT NULL, parent_code text, is_active boolean NOT NULL DEFAULT true, company_id bigint NOT NULL, special_type text);
  CREATE TABLE scm.acc_account_roles (company_id integer NOT NULL, role text NOT NULL, account_code text NOT NULL);
  CREATE TABLE scm.acc_item_group_accounts (company_id integer NOT NULL, group_code text NOT NULL, purchase_account text NOT NULL, sales_account text NOT NULL);
  CREATE TABLE scm.acc_company_settings (company_id bigint PRIMARY KEY, deposit_invoice_enabled boolean NOT NULL DEFAULT false, deposit_invoice_from date, books_start_date date, opening_stock jsonb,
    opening_locked_at timestamptz, opening_locked_by text, deposit_cost_pct numeric(5,2), delivery_invoice_flow_enabled boolean NOT NULL DEFAULT false, delivery_invoice_flow_from date);
  CREATE TABLE scm.suppliers (${ID}, code text NOT NULL, name text NOT NULL);
  CREATE TABLE scm.mfg_products (company_id bigint NOT NULL, code text NOT NULL, category text);
  CREATE TABLE scm.payment_vouchers (${ID}, pv_number text NOT NULL, voucher_date date NOT NULL, status text NOT NULL DEFAULT 'POSTED');
  CREATE TABLE scm.customer_credits (${ID}, debtor_code text NOT NULL, debtor_name text, entry_date date NOT NULL DEFAULT CURRENT_DATE, amount_sen integer NOT NULL, source_type text NOT NULL,
    source_doc_no text, source_doc_id uuid, notes text, created_at ${NOW}, created_by uuid);
  CREATE TABLE scm.mfg_sales_orders (doc_no text PRIMARY KEY, company_id bigint NOT NULL, status scm.mfg_so_status NOT NULL, debtor_code text, debtor_name text NOT NULL, customer_id uuid,
    customer_state text, customer_country text, total_revenue_sen ${SEN}, local_total_sen ${SEN}, deposit_sen ${SEN}, linked_ac_docno text);
  CREATE TABLE scm.mfg_sales_order_items (${ID}, doc_no text NOT NULL REFERENCES scm.mfg_sales_orders(doc_no), total_sen ${SEN}, cancelled boolean NOT NULL DEFAULT false, ${LINE});
  CREATE TABLE scm.mfg_sales_order_payments (${ID}, so_doc_no text NOT NULL, paid_at date NOT NULL, method text NOT NULL, amount_sen integer NOT NULL, account_sheet text, note text,
    is_deposit boolean NOT NULL DEFAULT false, created_at ${NOW}, created_by uuid, converted_from_so_doc_no text, converted_to_so_doc_no text, mirror_of_payment_id uuid, refund_pv_id uuid);
  CREATE TABLE scm.delivery_orders (${ID}, do_number text NOT NULL, so_doc_no text, debtor_code text, debtor_name text NOT NULL, do_date date NOT NULL, driver_id uuid, delivered_at timestamptz, customer_delivered_date date,
    status scm.do_status NOT NULL, currency scm.currency_code NOT NULL DEFAULT 'MYR', local_total_sen ${SEN}, migrated_no_stock boolean NOT NULL DEFAULT false, ${CUSTOMER});
  CREATE TABLE scm.delivery_order_items (${ID}, delivery_order_id uuid NOT NULL REFERENCES scm.delivery_orders(id), so_item_id uuid, ${LINE});
  CREATE TABLE scm.delivery_return_items (${ID}, delivery_return_id uuid NOT NULL, do_item_id uuid, qty_returned integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
  CREATE TABLE scm.sales_invoices (${ID}, invoice_number text NOT NULL UNIQUE, so_doc_no text, delivery_order_id uuid, debtor_code text, debtor_name text NOT NULL, invoice_date date NOT NULL DEFAULT now(),
    due_date date, currency scm.currency_code NOT NULL DEFAULT 'MYR', subtotal_sen ${SEN}, discount_sen ${SEN}, tax_sen ${SEN}, total_sen ${SEN}, paid_sen ${SEN},
    status scm.sales_invoice_status NOT NULL DEFAULT 'SENT', sent_at timestamptz, confirmed_at timestamptz, created_at ${NOW}, created_by uuid NOT NULL, updated_at ${NOW},
    mattress_sofa_sen ${SEN}, bedframe_sen ${SEN}, accessories_sen ${SEN}, others_sen ${SEN}, service_sen ${SEN}, mattress_sofa_cost_sen ${SEN}, bedframe_cost_sen ${SEN}, accessories_cost_sen ${SEN},
    others_cost_sen ${SEN}, service_cost_sen ${SEN}, local_total_sen ${SEN}, total_cost_sen ${SEN}, total_margin_sen ${SEN}, margin_pct_basis ${SEN}, line_count ${SEN},
    linked_ac_docno text, migrated_no_stock boolean NOT NULL DEFAULT false, ${CUSTOMER});
  CREATE TABLE scm.sales_invoice_items (${ID}, sales_invoice_id uuid NOT NULL REFERENCES scm.sales_invoices(id), so_item_id uuid, do_item_id uuid, tax_sen ${SEN}, line_total_sen ${SEN}, line_cost_sen ${SEN},
    line_margin_sen ${SEN}, notes text, to_follow boolean NOT NULL DEFAULT false, ${LINE});
  CREATE TABLE scm.sales_invoice_payments (${ID}, sales_invoice_id uuid NOT NULL, method text NOT NULL, amount_sen integer NOT NULL);
  CREATE TABLE scm.purchase_invoices (${ID}, invoice_number text NOT NULL, supplier_id uuid NOT NULL REFERENCES scm.suppliers(id), invoice_date date NOT NULL, currency scm.currency_code NOT NULL DEFAULT 'MYR',
    total_sen ${SEN}, exchange_rate numeric(14,6) NOT NULL DEFAULT 1, status scm.purchase_invoice_status NOT NULL DEFAULT 'POSTED', migrated_no_stock boolean NOT NULL DEFAULT false);
  CREATE TABLE scm.purchase_invoice_items (${ID}, purchase_invoice_id uuid NOT NULL REFERENCES scm.purchase_invoices(id), grn_item_id uuid, material_kind scm.material_kind NOT NULL DEFAULT 'mfg_product',
    item_code text NOT NULL, item_group text, line_total_sen integer NOT NULL);
  CREATE TABLE scm.acc_deposit_invoices (${ID}, di_number text NOT NULL, payment_source text NOT NULL DEFAULT 'SOPAY', payment_id text NOT NULL, so_doc_no text NOT NULL, party_code text, party_name text,
    invoice_date date NOT NULL, amount_sen bigint NOT NULL CHECK (amount_sen > 0), cost_sen bigint, method text, status text NOT NULL DEFAULT 'ISSUED', je_no text, credit_note_id uuid, cancel_reason text,
    created_at ${NOW}, created_by text, cancelled_at timestamptz, cancelled_by text, UNIQUE (company_id, di_number));
  CREATE UNIQUE INDEX ON scm.acc_deposit_invoices (payment_source, payment_id) WHERE status <> 'CANCELLED';
  CREATE TABLE scm.acc_credit_notes (${ID}, note_number text NOT NULL, kind text NOT NULL, party_type text NOT NULL, party_code text, party_name text, supplier_id uuid, debtor_id uuid, so_doc_no text, sales_invoice_id uuid,
    ap_invoice_id uuid, purchase_invoice_id uuid, delivery_return_id uuid, source_doc_no text, note_date date NOT NULL, total_sen bigint NOT NULL DEFAULT 0, reason text, notes text, status text NOT NULL DEFAULT 'DRAFT',
    je_no text, created_at ${NOW}, created_by text, updated_at ${NOW}, posted_at timestamptz, posted_by text, cancelled_at timestamptz, cancelled_by text, refund_pv_id uuid, converted_payment_id uuid,
    opening boolean NOT NULL DEFAULT false, UNIQUE (company_id, note_number));
  CREATE TABLE scm.acc_credit_note_lines (${ID}, note_id uuid NOT NULL, line_no integer NOT NULL, description text, account_code text NOT NULL, amount_sen bigint NOT NULL CHECK (amount_sen > 0), project_id bigint,
    delivery_return_item_id uuid, qty integer);
  CREATE TABLE scm.acc_credit_note_allocations (${ID}, note_id uuid NOT NULL, purchase_invoice_id uuid, ap_invoice_id uuid, sales_invoice_id uuid, debtor_bill_id uuid, amount_sen bigint NOT NULL, applied_sen bigint NOT NULL DEFAULT 0);
  CREATE TABLE scm.journal_entries (${ID}, je_no text NOT NULL UNIQUE, entry_date date NOT NULL, source_type text NOT NULL, source_doc_no text, narration text, total_debit_sen ${SEN}, total_credit_sen ${SEN},
    posted boolean NOT NULL DEFAULT false, posted_at timestamptz, posted_by uuid, reversed boolean NOT NULL DEFAULT false, reversed_by_je uuid, created_at ${NOW}, created_by uuid, opening boolean NOT NULL DEFAULT false);
  CREATE UNIQUE INDEX ON scm.journal_entries (company_id, source_type, source_doc_no) WHERE posted AND NOT reversed AND source_doc_no IS NOT NULL AND source_type NOT LIKE '%\\_REVERSAL';
  CREATE TABLE scm.journal_entry_lines (${ID}, journal_entry_id uuid NOT NULL REFERENCES scm.journal_entries(id), line_no integer NOT NULL, account_code text NOT NULL, debit_sen ${SEN}, credit_sen ${SEN},
    party_type text, party_code text, party_name text, notes text, project_id bigint);
  CREATE TABLE scm.entity_audit_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint, entity_type text NOT NULL, entity_id text NOT NULL, entity_doc_no text, action text NOT NULL, actor_id uuid,
    actor_name_snapshot text, field_changes jsonb NOT NULL DEFAULT '[]', status_snapshot text, source text, note text, created_at ${NOW}, impersonator_name text, acting_staff_name text);`;
const BALANCED = `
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
  CREATE FUNCTION scm.fn_breaks() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'broken on purpose'; END $$;`;

const ROLE = `
  DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF; END $$;
  GRANT USAGE ON SCHEMA scm TO service_role;`;

const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SYSTEM = uid(1);
const PV = uid(900);

/** One delivery of an order: what it charges, and its day. */
const delivery = (n: number, co: number, so: string, day: string, item: string, sen: number): string => `
  INSERT INTO scm.delivery_orders (id, company_id, do_number, so_doc_no, debtor_code, debtor_name, do_date, customer_delivery_date, status, local_total_sen)
    VALUES ('${uid(n)}', ${co}, 'DO-${n}', '${so}', 'C-1', 'Customer', '${day}', '${day}', 'DELIVERED', ${sen});
  INSERT INTO scm.delivery_order_items (id, company_id, delivery_order_id, item_code, item_group, qty, unit_price_sen, unit_cost_sen, line_no)
    VALUES ('${uid(n + 1)}', ${co}, '${uid(n)}', '${item}', 'sofa', 1, ${sen}, 0, 1);`;
const order = (so: string, co: number, status: string, sen: number): string => `
  INSERT INTO scm.mfg_sales_orders (doc_no, company_id, status, debtor_code, debtor_name, customer_id, total_revenue_sen, local_total_sen, linked_ac_docno)
    VALUES ('${so}', ${co}, '${status}', 'C-1', 'Customer', '${uid(800)}', ${sen}, ${sen}, 'AC-${so}');`;
const payment = (n: number, co: number, so: string, method: string, sen: number, day: string, more: Record<string, string> = {}): string => {
  const row = { id: `'${uid(n)}'`, company_id: String(co), so_doc_no: `'${so}'`, method: `'${method}'`, amount_sen: String(sen), paid_at: `'${day}'`, ...more };
  return `INSERT INTO scm.mfg_sales_order_payments (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).join(', ')});`;
};
const bill = (n: number, no: string, day: string, sen: number, group: string | null): string => `
  INSERT INTO scm.purchase_invoices (id, company_id, invoice_number, supplier_id, invoice_date, total_sen) VALUES ('${uid(n)}', 1, '${no}', '${uid(700)}', '${day}', ${sen});
  INSERT INTO scm.purchase_invoice_items (company_id, purchase_invoice_id, item_code, item_group, line_total_sen) VALUES (1, '${uid(n)}', 'SOFA-1', ${group ? `'${group}'` : 'NULL'}, ${sen});`;

const ACCOUNTS: Array<[string, string]> = [
  ['300-0000', 'ASSET'], ['400-0000', 'LIABILITY'], ['410-0080', 'LIABILITY'], ['500-0003', 'INCOME'], ['509-0000', 'INCOME'], ['511-0000', 'INCOME'], ['601-0003', 'EXPENSE'], ['619-0000', 'EXPENSE'],
];
const WORLD = `
  INSERT INTO public.companies VALUES (1, 'HOUZS', 'One'), (2, '2990', 'Two');
  INSERT INTO scm.acc_company_settings (company_id, deposit_invoice_enabled, deposit_invoice_from, books_start_date, opening_stock, deposit_cost_pct)
    VALUES (1, true, '2026-09-01', '2026-09-01', '{}', 34), (2, true, '2026-06-01', NULL, NULL, NULL);
  ${[1, 2].map((co) => `
  INSERT INTO scm.accounts (company_id, account_code, account_name, account_type) VALUES ${ACCOUNTS.map(([code, type]) => `(${co}, '${code}', '${code}', '${type}')`).join(', ')};
  INSERT INTO scm.acc_item_group_accounts VALUES (${co}, 'SOFA', '601-0003', '500-0003');`).join('')}
  INSERT INTO scm.suppliers VALUES ('${uid(700)}', 1, '400-S001', 'Supplier');
  INSERT INTO scm.mfg_products VALUES (1, 'SOFA-1', 'SOFA');
  INSERT INTO scm.payment_vouchers VALUES ('${PV}', 1, 'HC-PV-1', '2026-11-07');
  ${order('SO-GIFT', 1, 'DELIVERED', 200_000)} ${delivery(100, 1, 'SO-GIFT', '2026-11-10', 'SOFA-1', 200_000)} ${delivery(110, 1, 'SO-GIFT', '2026-12-03', 'GIFT-1', 0)}
  ${payment(120, 1, 'SO-GIFT', 'cash', 50_000, '2026-11-02')} ${payment(121, 1, 'SO-GIFT', 'imported', 30_000, '2026-08-02')}
  ${order('SO-LATE', 1, 'DELIVERED', 300_000)} ${delivery(200, 1, 'SO-LATE', '2026-11-20', 'SOFA-1', 300_000)} ${delivery(210, 1, 'SO-LATE', '2026-12-10', 'GIFT-1', 0)}
  ${payment(220, 1, 'SO-LATE', 'cash', 70_000, '2026-11-04')} ${payment(221, 1, 'SO-LATE', 'imported', 20_000, '2026-08-05')}
  ${order('SO-FROM', 1, 'CONFIRMED', 100_000)} ${order('SO-TO', 1, 'CONFIRMED', 90_000)}
  ${payment(299, 1, 'SO-FROM', 'cash', 15_000, '2026-11-02')} ${payment(300, 1, 'SO-FROM', 'cash', 85_000, '2026-11-03')}
  ${payment(301, 1, 'SO-TO', 'converted', 40_000, '2026-11-03', { converted_from_so_doc_no: "'SO-FROM'", created_at: "'2026-11-05T03:00:00Z'" })}
  ${payment(302, 1, 'SO-FROM', 'converted', -40_000, '2026-11-05', { converted_to_so_doc_no: "'SO-TO'", mirror_of_payment_id: `'${uid(301)}'`, created_at: "'2026-11-05T03:00:00Z'" })}
  ${payment(303, 1, 'SO-FROM', 'converted', -10_000, '2026-11-07', { refund_pv_id: `'${PV}'` })}
  ${order('SO-PRICE', 1, 'DELIVERED', 0)} ${delivery(350, 1, 'SO-PRICE', '2026-11-18', 'SOFA-1', 25_000)}
  ${order('SO-TWO', 2, 'SHIPPED', 90_000)} ${delivery(400, 2, 'SO-TWO', '2026-11-15', 'SOFA-1', 90_000)} ${payment(420, 2, 'SO-TWO', 'cash', 10_000, '2026-11-01')}
  INSERT INTO scm.mfg_sales_order_items (id, company_id, doc_no, item_code, item_group, qty, total_sen)
    VALUES ('${uid(430)}', 2, 'SO-TWO', 'SOFA-1', 'sofa', 1, 90000), ('${uid(431)}', 2, 'SO-TWO', 'PROTECTOR-1', 'accessory', 1, 0);
  UPDATE scm.delivery_order_items SET so_item_id = '${uid(430)}' WHERE id = '${uid(401)}';
  ${bill(500, 'PI-NONE', '2026-11-08', 70_000, null)} ${bill(510, 'PI-MONTH', '2026-12-02', 80_000, 'sofa')} ${bill(520, 'PI-AMOUNT', '2026-11-12', 60_000, 'sofa')} ${bill(530, 'PI-RIGHT', '2026-11-13', 55_000, 'sofa')}`;

const DATE_AS_TEXT = { dateText: { to: 1082, from: [1082], serialize: (x: unknown) => x, parse: (x: unknown) => x } };
let sql: Sql;

type Ran = { code: number; out: string };
const script = (name: string, env: Record<string, string>): Promise<Ran> => new Promise((done) => {
  execFile(`${backend}node_modules/.bin/tsx`, [`scripts/${name}`], { cwd: backend, env: { ...process.env, GITHUB_ACTIONS: '', DATABASE_URL: url, MODE: 'plan', APPLY: '', CONFIRM: '', PLAN_ID: '', ...env } },
    (error, stdout, stderr) => done({ code: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}` }));
});
const correct = (step: string, env: Record<string, string> = {}) => script('correct-sales-and-purchase-months.mjs', { STEP: step, COMPANY_ID: '1', ...env });
const lists = (out: string, mark: string): string[] => out.split('\n').filter((l) => l.startsWith(`  ${mark} `)).map((l) => l.slice(mark.length + 3));
const idOf = (out: string): string => /PLAN_ID ([0-9a-f]{12})/.exec(out)?.[1] ?? '';
const PHRASE = 'PUT SALES AND PURCHASES IN THEIR MONTH';

/** Plan, apply that plan, read back, plan again: what the plan listed, and that the next one lists nothing. */
async function corrected(step: string, env: Record<string, string> = {}): Promise<string[]> {
  const plan = await correct(step, env);
  expect(plan, plan.out).toMatchObject({ code: 0 });
  expect(plan.out).toContain('PLAN only — nothing was written');
  const run = await correct(step, { ...env, MODE: 'apply', CONFIRM: PHRASE, PLAN_ID: idOf(plan.out) });
  expect(run, run.out).toMatchObject({ code: 0 });
  expect(run.out).toContain('Verified on a fresh connection');
  const again = await correct(step, env);
  expect(again.out).toContain('Nothing to do.');
  return lists(plan.out, 'TAKE');
}

/** What the P&L reads: each month's net per account, both sides of a reversed entry left out. In sen, income as a credit. */
async function months(company: number): Promise<Record<string, Record<string, number>>> {
  const rows = await sql`
    SELECT to_char(e.entry_date, 'YYYY-MM') AS month, l.account_code, SUM(l.credit_sen - l.debit_sen)::int AS sen
      FROM scm.journal_entries e JOIN scm.journal_entry_lines l ON l.journal_entry_id = e.id JOIN scm.accounts a ON a.company_id = e.company_id AND a.account_code = l.account_code
     WHERE e.company_id = ${company} AND e.posted AND NOT e.reversed AND e.source_type NOT LIKE '%\_REVERSAL' AND a.account_type IN ('INCOME', 'EXPENSE')
     GROUP BY 1, 2 HAVING SUM(l.credit_sen - l.debit_sen) <> 0 ORDER BY 1, 2`;
  const out: Record<string, Record<string, number>> = {};
  for (const r of rows) (out[String(r.month)] ??= {})[String(r.account_code)] = Number(r.sen);
  return out;
}

/** How many rows each table holds that a correction writes to. */
const written = async (): Promise<number[]> => {
  const [r] = await sql`SELECT (SELECT count(*) FROM scm.sales_invoices)::int AS a, (SELECT count(*) FROM scm.sales_invoice_items)::int AS b, (SELECT count(*) FROM scm.acc_deposit_invoices)::int AS c,
    (SELECT count(*) FROM scm.acc_credit_notes)::int AS d, (SELECT count(*) FROM scm.journal_entries)::int AS e, (SELECT count(*) FROM scm.journal_entry_lines)::int AS f, (SELECT count(*) FROM scm.entity_audit_log)::int AS g`;
  return Object.values(r as Record<string, number>);
};

/** An apply while a write half way through each item fails: it ends in an error, names what broke, and nothing at all is left of it. */
async function leavesNothing(event: string, on: string, apply: () => Promise<Ran>): Promise<string> {
  const before = await written();
  await sql.unsafe(`CREATE TRIGGER breaks BEFORE ${event} ON scm.${on} FOR EACH ROW EXECUTE FUNCTION scm.fn_breaks();`);
  try {
    const run = await apply();
    expect(run, run.out).toMatchObject({ code: 1 });
    expect(run.out).toContain('Done: 0;');
    expect(await written()).toEqual(before);
    return run.out;
  } finally {
    await sql.unsafe(`DROP TRIGGER breaks ON scm.${on};`);
  }
}

describePg('the corrections of sales and purchases, run by their own scripts', () => {
  beforeAll(async () => {
    assertDisposableTestDatabase(url);
    sql = postgres(url, { max: 2, prepare: false, types: DATE_AS_TEXT, onnotice: () => {} }) as unknown as Sql;
    await sql.unsafe(`DROP SCHEMA IF EXISTS scm CASCADE; DROP TABLE IF EXISTS public.companies CASCADE; CREATE SCHEMA scm; ${ROLE} ${TYPES} ${TABLES} ${BALANCED} ${WORLD}`);
    await applyDocNoCounterMigration(sql);
    const sb = pgrestShim(sql, 'scm');
    for (const no of ['PI-MONTH', 'PI-AMOUNT', 'PI-RIGHT']) expect(await resyncPiAccounting(sb, no)).toMatchObject({ ok: true, status: 'resynced' });
    await sql.unsafe(`
      UPDATE scm.purchase_invoices SET invoice_date = '2026-11-09' WHERE invoice_number = 'PI-MONTH';
      UPDATE scm.purchase_invoices SET total_sen = 65000 WHERE invoice_number = 'PI-AMOUNT';
      UPDATE scm.purchase_invoice_items SET line_total_sen = 65000 WHERE purchase_invoice_id = '${uid(520)}';`);
  }, 60_000);
  afterAll(async () => {
    await sql?.unsafe('DROP SCHEMA IF EXISTS scm CASCADE; DROP TABLE IF EXISTS public.companies CASCADE;');
    await sql?.end({ timeout: 5 });
  });

  test('the payments that never got a deposit invoice get theirs, each with its cost, moved money on the day it moved', async () => {
    const env = { COMPANY_ID: '1' };
    const plan = await script('issue-missing-deposit-invoices.mjs', env);
    expect(plan, plan.out).toMatchObject({ code: 0 });
    const apply = () => script('issue-missing-deposit-invoices.mjs', { ...env, MODE: 'apply', CONFIRM: 'ISSUE MISSING DEPOSIT INVOICES', PLAN_ID: idOf(plan.out) });
    const broke = lists(await leavesNothing('UPDATE', 'acc_deposit_invoices', apply), 'BROKEN');
    expect(broke).toHaveLength(3);
    expect(broke.join('\n')).toContain('broken on purpose');
    const run = await apply();
    expect(run, run.out).toMatchObject({ code: 0 });
    const di = await sql`SELECT so_doc_no, invoice_date, amount_sen::int AS amount_sen, cost_sen::int AS cost_sen FROM scm.acc_deposit_invoices ORDER BY so_doc_no, invoice_date`;
    expect(di.map((d) => [d.so_doc_no, d.invoice_date, d.amount_sen, d.cost_sen])).toEqual([
      ['SO-FROM', '2026-11-02', 15_000, 5_100], ['SO-FROM', '2026-11-03', 85_000, 28_900], ['SO-GIFT', '2026-11-02', 50_000, 17_000], ['SO-LATE', '2026-11-04', 70_000, 23_800], ['SO-TO', '2026-11-05', 40_000, 13_600],
    ]);
  }, 90_000);

  test('money that left an order, part of the move already noted: a note for the rest and one for the refund, on their days, and the sale counts once', async () => {
    expect((await months(1))['2026-11']).toMatchObject({ '509-0000': 260_000, '619-0000': -88_400 });
    const onTime = await takeFromDepositInvoices(pgrestShim(sql, 'scm'), {
      companyId: 1, noteDate: '2026-11-05', soDocNo: 'SO-FROM', amountSen: 15_000, actor: null, taker: { kind: 'convert', paymentId: uid(301), toDocNo: 'SO-TO' },
    });
    expect(onTime).toMatchObject({ ok: true, uncoveredSen: 0 });
    const before = await written();
    let theApps: unknown[] = [];
    await wholeOrNothing(sql)(async (sb: unknown, tx: Sql) => {
      expect(await creditMoneyThatLeft(sb, { companyId: 1, soDocNo: 'SO-FROM' })).toMatchObject({ ok: true });
      theApps = [...await tx`SELECT note_date, total_sen::int AS total_sen, status FROM scm.acc_credit_notes ORDER BY note_date, total_sen`];
      return { left: 'only looked at' };
    });
    expect(await written()).toEqual(before);
    const plan = await correct('moved-money');
    const broke = await leavesNothing('UPDATE', 'acc_credit_notes', () => correct('moved-money', { MODE: 'apply', CONFIRM: PHRASE, PLAN_ID: idOf(plan.out) }));
    expect(lists(broke, 'BROKEN')).toEqual([expect.stringContaining('broken on purpose'), expect.stringContaining('broken on purpose')]);
    expect(await corrected('moved-money')).toEqual(['SO-FROM -> SO-TO, dated 2026-11-05', 'SO-FROM -> HC-PV-1, dated 2026-11-07']);
    const theTools = await sql`SELECT note_date, total_sen::int AS total_sen, status FROM scm.acc_credit_notes ORDER BY note_date, total_sen`;
    expect(theApps).toEqual([...theTools]);
    expect(theApps).toEqual([
      { note_date: '2026-11-05', total_sen: 15_000, status: 'POSTED' }, { note_date: '2026-11-05', total_sen: 25_000, status: 'POSTED' }, { note_date: '2026-11-07', total_sen: 10_000, status: 'POSTED' },
    ]);
    expect((await months(1))['2026-11']).toMatchObject({ '509-0000': 210_000, '619-0000': -71_400 });
    expect(await sql`SELECT amount_sen::int AS amount_sen, credit_note_id IS NOT NULL AS closed FROM scm.acc_deposit_invoices WHERE so_doc_no = 'SO-FROM' ORDER BY invoice_date`)
      .toEqual([{ amount_sen: 15_000, closed: true }, { amount_sen: 85_000, closed: false }]);
  }, 90_000);

  test('a delivered order gets its invoice on the day of the goods it charges for; one a person cancelled, or priced unlike its delivery, does not', async () => {
    await sql.unsafe(`WITH si AS (INSERT INTO scm.sales_invoices (company_id, invoice_number, so_doc_no, debtor_name, invoice_date, status, total_sen, created_by)
        VALUES (1, 'HC-SI-OLD', 'SO-LATE', 'Customer', '2026-11-20', 'CANCELLED', 300000, '${SYSTEM}') RETURNING id)
      INSERT INTO scm.sales_invoice_items (company_id, sales_invoice_id, do_item_id, item_code, item_group, qty, unit_price_sen, line_total_sen)
        SELECT 1, id, '${uid(201)}', 'SOFA-1', 'sofa', 1, 300000, 300000 FROM si`);
    const plan = await correct('sales-invoices');
    expect(lists(plan.out, 'LEFT')).toEqual(['SO-PRICE: its deliveries charge another amount than the order', 'SO-LATE: a person cancelled its invoice']);
    const wrong = await correct('sales-invoices', { MODE: 'apply', CONFIRM: PHRASE, PLAN_ID: '0123456789ab' });
    expect(wrong).toMatchObject({ code: 2, out: expect.stringContaining('Nothing was written') });
    expect((await correct('sales-invoices', { SKIP: 'SO-GIFT' })).out).toContain('Nothing to do.');
    const apply = () => correct('sales-invoices', { MODE: 'apply', CONFIRM: PHRASE, PLAN_ID: idOf(plan.out) });
    expect(lists(await leavesNothing('INSERT', 'acc_credit_notes', apply), 'BROKEN')).toEqual([expect.stringMatching(/^SO-GIFT: .*broken on purpose/)]);
    const before = await written();
    await sql.unsafe("UPDATE scm.accounts SET account_code = 'OFF' WHERE company_id = 1 AND account_code = '410-0080';");
    const refused = await apply();
    await sql.unsafe("UPDATE scm.accounts SET account_code = '410-0080' WHERE company_id = 1 AND account_code = 'OFF';");
    expect(refused, refused.out).toMatchObject({ code: 1, out: expect.stringMatching(/BROKEN SO-GIFT: it reads back wrong/) });
    expect(await written()).toEqual(before);
    expect(await corrected('sales-invoices')).toEqual(['SO-GIFT, delivered 2026-11-10']);
    const [si] = await sql`SELECT invoice_number, invoice_date, total_sen, status::text AS status, created_by::text AS created_by FROM scm.sales_invoices WHERE so_doc_no = 'SO-GIFT'`;
    expect(si).toMatchObject({ invoice_date: '2026-11-10', total_sen: 200_000, created_by: SYSTEM });
    expect((await months(1))['2026-11']).toMatchObject({ '500-0003': 200_000, '509-0000': 160_000, '511-0000': -30_000, '619-0000': -71_400 + 17_000 + 10_200 });
  }, 150_000);

  test('an invoice a free gift moved into December goes back to November with its deposits, under the same number', async () => {
    const lines = await sql`SELECT id::text AS id FROM scm.delivery_order_items WHERE delivery_order_id IN (${uid(200)}, ${uid(210)}) ORDER BY id`;
    const sb = pgrestShim(sql, 'scm');
    const made = await createSalesInvoiceFromDoLines(sb, {
      companyId: 1, docPrefix: 'HC-', picks: lines.map((l) => ({ doItemId: String(l.id), qty: 1 })), toFollow: [], asDraft: false, createdBy: SYSTEM, actor: null,
      auditNote: 'Auto: final invoice at delivery of SO-LATE (deposit-invoice flow)', invoiceDate: '2026-12-10',
    });
    expect(made).toMatchObject({ ok: true });
    const no = made.ok ? made.body.invoiceNumber : '';
    const before = await months(1);
    expect(before['2026-12']).toMatchObject({ '500-0003': 300_000, '509-0000': -70_000, '511-0000': -20_000 });

    const move = await correct('invoice-dates');
    await leavesNothing('UPDATE', 'sales_invoices', () => correct('invoice-dates', { MODE: 'apply', CONFIRM: PHRASE, PLAN_ID: idOf(move.out) }));
    expect(await months(1)).toEqual(before);
    expect(await corrected('invoice-dates')).toEqual([`${no} 2026-12-10 -> 2026-11-20`]);
    const after = await months(1);
    expect(after['2026-12']).toEqual({ '601-0003': -80_000 });
    expect(after['2026-11']).toMatchObject({ '500-0003': 500_000, '509-0000': 90_000, '511-0000': -50_000 });
    expect(await sql`SELECT invoice_number, invoice_date, status::text AS status FROM scm.sales_invoices WHERE so_doc_no = 'SO-LATE' AND status <> 'CANCELLED'`)
      .toEqual([expect.objectContaining({ invoice_number: no, invoice_date: '2026-11-20' })]);
    expect(await sql`SELECT action, actor_name_snapshot, field_changes FROM scm.entity_audit_log WHERE entity_doc_no = ${no} AND note LIKE 'correct-sales-and-purchase-months:%'`)
      .toEqual([{ action: 'UPDATE', actor_name_snapshot: 'Claude, for the owner (2026-12-21)', field_changes: [{ field: 'invoiceDate', from: '2026-12-10', to: '2026-11-20' }] }]);
  }, 90_000);

  test('an invoice that stands without its entry is finished, not raised again', async () => {
    const before = await months(1);
    const [{ no }] = await sql`SELECT invoice_number AS no FROM scm.sales_invoices WHERE so_doc_no = 'SO-GIFT'` as unknown as Array<{ no: string }>;
    expect(await reverseSiRevenue(pgrestShim(sql, 'scm'), no)).toMatchObject({ ok: true });
    expect(await months(1)).not.toEqual(before);
    expect(await corrected('sales-invoices')).toEqual([`${no} (half done by an earlier run)`]);
    expect(await months(1)).toEqual(before);
  }, 90_000);

  test('the ledger follows each purchase invoice: the missing one posted, the other month moved, the amount put right, the right one left', async () => {
    expect((await months(1))['2026-11']!['601-0003']).toBe(-115_000);
    const plan = await correct('purchase-invoices');
    const broke = await leavesNothing('INSERT', 'journal_entry_lines', () => correct('purchase-invoices', { MODE: 'apply', CONFIRM: PHRASE, PLAN_ID: idOf(plan.out) }));
    expect(lists(broke, 'BROKEN')).toHaveLength(3);
    expect(await sql`SELECT item_group FROM scm.purchase_invoice_items WHERE purchase_invoice_id = ${uid(500)}`).toEqual([{ item_group: null }]);
    expect(await corrected('purchase-invoices', { SKIP: 'PI-ELSEWHERE' })).toEqual(['PI-NONE (not in the ledger)', 'PI-MONTH (in 2026-12)', 'PI-AMOUNT (another amount)']);
    const after = await months(1);
    expect(after['2026-11']!['601-0003']).toBe(-(70_000 + 80_000 + 65_000 + 55_000));
    expect(after['2026-12']).toBeUndefined();
    expect(await sql`SELECT item_group FROM scm.purchase_invoice_items WHERE purchase_invoice_id = ${uid(500)}`).toEqual([{ item_group: 'sofa' }]);
  }, 90_000);

  test("company 2's papers were not touched, and its own plan lists them, a free protector still owed or not", async () => {
    expect(await sql`SELECT 1 FROM scm.journal_entries WHERE company_id = 2`).toHaveLength(0);
    expect(lists((await correct('sales-invoices', { COMPANY_ID: '2' })).out, 'TAKE')).toEqual(['SO-TWO, delivered 2026-11-15']);
  }, 60_000);
});
