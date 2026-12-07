/* The bill reader learns the supplier (owner 2026-12-07: 越学越会认).
 *
 *   • pickSupplierForRead: the supplier Finance picked for this printed name
 *     before, else the only supplier holding the printed registration number,
 *     else the printed name;
 *   • an AP invoice saved from a read teaches the printed name: its vendor
 *     memory row carries the supplier picked.
 *
 * The reader's side (POST /extract) and the voucher's side are pinned in
 * tests/pvVendorMemory.test.ts.
 */
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { apInvoices } from '../src/scm/routes/ap-invoices';
import { pickSupplierForRead, regNoParts } from '../src/acc/bill-extract';

describe('regNoParts: each number of a registration number on its own', () => {
  test('new and old numbers printed together split; punctuation goes; words are not numbers', () => {
    expect(regNoParts('202201031135 (1476832-W)')).toEqual(['202201031135', '1476832W']);
    expect(regNoParts('(202101031417 (1431717V)')).toEqual(['202101031417', '1431717V']);
    expect(regNoParts('ca0321519-h')).toEqual(['CA0321519H']);
    expect(regNoParts('SDN BHD')).toEqual([]);
    expect(regNoParts('AB-12')).toEqual([]);
    expect(regNoParts(null)).toEqual([]);
  });
});

describe('pickSupplierForRead', () => {
  const S = (id: string, name: string, regNos: string[] = []) => ({ id, code: null, name, regNos });
  const SABAH = S('sabah', 'BRIGHTSUN LOGISTICS AND WAREHOUSING SDN BHD (SABAH)');
  const SARAWAK = S('sarawak', 'BRIGHTSUN WAREHOUSING LOGISTIC (SARAWAK) SDN BHD', ['202501015851']);
  const HAO = S('hao', 'HAO HUA SYARIKAT', ['000262938624']);
  const TWIN_A = S('twin-a', 'HOUZS CENTURY SDN BHD');
  const TWIN_B = S('twin-b', 'HOUZS CENTURY SDN BHD', ['202201031135', '1476832W']);
  const LIST = [SABAH, SARAWAK, HAO, TWIN_A, TWIN_B];

  test('the learned pick wins over the printed name and the registration number', () => {
    const read = { vendorName: 'BRIGHTSUN WAREHOUSING LOGISTIC SDN. BHD.', vendorRegNo: '202501015851' };
    expect(pickSupplierForRead(read, LIST, null)).toMatchObject({ supplier: { id: 'sarawak' }, confidence: 'reg_no' });
    expect(pickSupplierForRead(read, LIST, 'sabah')).toMatchObject({ supplier: { id: 'sabah' }, confidence: 'learned' });
  });

  test('a learned supplier no longer on the list (inactive) is skipped', () => {
    const read = { vendorName: 'HAO HUA', vendorRegNo: null };
    expect(pickSupplierForRead(read, LIST, 'gone')).toMatchObject({ supplier: { id: 'hao' }, confidence: 'contains' });
  });

  test('a printed name that matches nobody is found by its registration number', () => {
    const read = { vendorName: 'SYARIKAT PERNIAGAAN PERABOT HAO HUA', vendorRegNo: '000262938624' };
    expect(pickSupplierForRead({ ...read, vendorRegNo: null }, LIST, null)).toBeNull();
    expect(pickSupplierForRead(read, LIST, null)).toMatchObject({ supplier: { id: 'hao' }, confidence: 'reg_no' });
  });

  test('two suppliers sharing a name: the registration number tells them apart, either printed number will do', () => {
    expect(pickSupplierForRead({ vendorName: 'Houzs Century Sdn Bhd', vendorRegNo: null }, LIST, null)).toBeNull();
    expect(pickSupplierForRead({ vendorName: 'Houzs Century Sdn Bhd', vendorRegNo: '202201031135 (1476832-W)' }, LIST, null))
      .toMatchObject({ supplier: { id: 'twin-b' }, confidence: 'reg_no' });
    expect(pickSupplierForRead({ vendorName: null, vendorRegNo: '1476832-W' }, LIST, null))
      .toMatchObject({ supplier: { id: 'twin-b' }, confidence: 'reg_no' });
  });

  test('a registration number two suppliers hold names neither; a misread one names nobody', () => {
    const shared = [S('a', 'ALPHA', ['CA0321519H']), S('b', 'BETA', ['CA0321519H'])];
    expect(pickSupplierForRead({ vendorName: null, vendorRegNo: 'CA0321519-H' }, shared, null)).toBeNull();
    expect(pickSupplierForRead({ vendorName: null, vendorRegNo: 'CV6321519-H' }, [S('m', 'MSJ', ['CA0321519H'])], null)).toBeNull();
  });
});

const CO = 2;
const acct = (code: string, name: string, type: string, over: Row = {}): Row => ({
  company_id: CO, account_code: code, account_name: name, account_type: type, parent_code: null, is_active: true, special_type: null, ...over,
});

function harness(memory: Row[]) {
  const sb = fakeSb({
    accounts: [acct('900-0000', 'Operating Expense', 'EXPENSE'), acct('900-A001', 'RENTAL', 'EXPENSE', { parent_code: '900-0000' })],
    suppliers: [{ id: 'sup-h', company_id: CO, code: '405-H004', name: 'HAO HUA SYARIKAT' }],
    companies: [{ id: CO, code: '2990' }],
    acc_account_roles: [],
    ap_invoices: [],
    ap_invoice_lines: [],
    journal_entries: [],
    journal_entry_lines: [],
    purchase_invoices: [],
    acc_vendor_memory: memory,
  });
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID } as never);
    c.set('houzsUser' as never, { name: 'Tester', permissions_set: ['scm.payment_voucher.create'] } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    c.set('companies' as never, [{ id: CO, code: '2990' }] as never);
    c.set('companyCode' as never, '2990' as never);
    await next();
  });
  app.route('/ap-invoices', apInvoices);
  return { app, sb };
}

const BILL = {
  supplierId: 'sup-h', supplierInvoiceRef: 'HH-0912', invoiceDate: '2026-09-01',
  lines: [{ description: 'Dining chairs', debitAccountCode: '900-A001', amountSen: 50_000 }],
};
const post = (app: Hono, body: unknown) =>
  app.request('/ap-invoices', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('an AP invoice saved from a read teaches the printed name', () => {
  test('the printed name gets its own memory row naming the supplier picked; the supplier row names it too', async () => {
    const { app, sb } = harness([]);
    expect((await post(app, { ...BILL, printedName: 'Syarikat Perniagaan Perabot Hao Hua' })).status).toBe(201);
    const rows = sb.tables.acc_vendor_memory!;
    expect(rows.map((r) => r.vendor_key).sort()).toEqual(['HAO HUA SYARIKAT', 'SYARIKAT PERNIAGAAN PERABOT HAO HUA']);
    for (const r of rows) {
      expect(r).toMatchObject({ company_id: CO, supplier_id: 'sup-h', payee_name: 'HAO HUA SYARIKAT', debit_account_code: '900-A001', times_seen: 1 });
    }
  });

  test('a printed name equal to the supplier name is one row; a save typed by hand teaches only the supplier row', async () => {
    const { app, sb } = harness([]);
    expect((await post(app, { ...BILL, printedName: 'Hao Hua Syarikat Sdn. Bhd.' })).status).toBe(201);
    expect(sb.tables.acc_vendor_memory).toHaveLength(1);
    expect((await post(app, { ...BILL, supplierInvoiceRef: 'HH-1012' })).status).toBe(201);
    expect(sb.tables.acc_vendor_memory).toHaveLength(1);
    expect(sb.tables.acc_vendor_memory![0]).toMatchObject({ vendor_key: 'HAO HUA SYARIKAT', supplier_id: 'sup-h', times_seen: 2 });
  });

  test('a new pick for the same printed name replaces the old one, last saved wins', async () => {
    const { app, sb } = harness([
      { company_id: CO, vendor_key: 'SYARIKAT PERNIAGAAN PERABOT HAO HUA', payee_name: 'OLD PICK', debit_account_code: '900-A001', purpose: 'SUPPLIER_PAYMENT', supplier_id: 'sup-old', times_seen: 4 },
    ]);
    expect((await post(app, { ...BILL, printedName: 'SYARIKAT PERNIAGAAN PERABOT HAO HUA' })).status).toBe(201);
    const printed = sb.tables.acc_vendor_memory!.find((r) => r.vendor_key === 'SYARIKAT PERNIAGAAN PERABOT HAO HUA');
    expect(printed).toMatchObject({ supplier_id: 'sup-h', payee_name: 'HAO HUA SYARIKAT', times_seen: 5 });
  });
});
