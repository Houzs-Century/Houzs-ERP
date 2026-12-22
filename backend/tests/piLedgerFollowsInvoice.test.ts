// The books follow a live purchase invoice: amount, date, product group and
// supplier. Pinned from the holes a production check found: a changed date left
// the entry in the old month, an added line left the old amount, and a line with
// no product group kept the whole invoice out of the books.
import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';

vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));
vi.mock('../src/scm/lib/recost', async (orig) => ({
  ...(await orig<typeof import('../src/scm/lib/recost')>()),
  recostForPi: async () => undefined,
  recostFromGrn: async () => undefined,
}));

const { postPiAccounting, resyncPiAccounting } = await import('../src/scm/routes/accounting');
const { purchaseInvoices } = await import('../src/scm/routes/purchase-invoices');

const CO = 2;
const NO = '2990-PI-9999-001';
const SOFA = '601-0003';
const BED = '601-0001';
const AP = '400-0000';

const SUPPLIERS: Row[] = [{ id: 'sup1', code: 'S-001', name: 'ONE' }, { id: 'sup2', code: 'S-002', name: 'TWO' }];

const bind = (group: string, account: string): Row => ({
  company_id: CO, group_code: group, purchase_account: account, sales_account: '501-0000',
  sales_return_account: '510-0000', purchase_return_account: '612-0000',
});

const line = (id: string, group: string | null, sen: number, over: Row = {}): Row => ({
  id, purchase_invoice_id: 'pi1', company_id: CO, material_kind: 'mfg_product', item_code: id.toUpperCase(),
  material_name: id, item_group: group, qty: 1, unit_price_sen: sen, discount_sen: 0, line_total_sen: sen,
  grn_item_id: null, variants: null, ...over,
});

function world(over: Record<string, Row[]> = {}, pi: Row = {}) {
  return fakeSb({
    accounts: [SOFA, BED, AP].map((code) => ({
      account_code: code, account_name: code, account_type: code === AP ? 'LIABILITY' : 'EXPENSE',
      parent_code: null, is_active: true, company_id: CO,
    })),
    acc_account_roles: [],
    acc_item_group_accounts: [bind('SOFA', SOFA), bind('MATTRESS', BED), bind('ACCESSORY', BED)],
    companies: [{ id: CO, code: '2990' }],
    suppliers: SUPPLIERS,
    mfg_products: [
      { code: 'PILLOW', category: 'ACCESSORY', company_id: CO },
      { code: 'PILLOW', category: 'SOFA', company_id: 1 },
    ],
    purchase_invoices: [{
      id: 'pi1', invoice_number: NO, invoice_date: '2026-11-05', supplier_id: 'sup1', subtotal_sen: 1000, tax_sen: 0,
      total_sen: 1000, paid_sen: 0, currency: 'MYR', exchange_rate: 1, company_id: CO, status: 'POSTED',
      migrated_no_stock: false, grn_id: null, get suppliers() { return SUPPLIERS.find((s) => s.id === this.supplier_id); }, ...pi,
    }],
    purchase_invoice_items: [line('a', 'sofa', 1000)],
    journal_entries: [],
    journal_entry_lines: [],
    ...over,
  });
}
type World = ReturnType<typeof world>;

const invoice = (sb: World): Row => sb.tables.purchase_invoices[0]!;
const entries = (sb: World, type: string): Row[] => sb.tables.journal_entries.filter((e) => e.source_type === type);
const standing = (sb: World): Row[] => entries(sb, 'PI').filter((e) => !e.reversed);
const debits = (sb: World, entry: Row): Array<[string, number]> =>
  sb.tables.journal_entry_lines.filter((l) => l.journal_entry_id === entry.id && Number(l.debit_sen) > 0)
    .map((l) => [String(l.account_code), Number(l.debit_sen)]);

const payableTo = (sb: World): unknown =>
  sb.tables.journal_entry_lines.find((l) => l.journal_entry_id === standing(sb)[0]!.id && Number(l.credit_sen) > 0)!.party_code;

const booked = async (over: Record<string, Row[]> = {}, pi: Row = {}): Promise<World> => {
  const sb = world(over, pi);
  expect(await postPiAccounting(sb, NO)).toMatchObject({ ok: true, status: 'posted' });
  return sb;
};

describe('resyncPiAccounting', () => {
  test('a moved date moves the entry, and the old month nets to nothing inside itself', async () => {
    const sb = await booked();
    invoice(sb).invoice_date = '2026-10-28';
    expect(await resyncPiAccounting(sb, NO)).toMatchObject({ ok: true, status: 'resynced' });
    expect(standing(sb).map((e) => e.entry_date)).toEqual(['2026-10-28']);
    expect(entries(sb, 'PI_REVERSAL').map((e) => e.entry_date)).toEqual(['2026-11-05']);
    expect(String(entries(sb, 'PI_REVERSAL')[0]!.narration)).not.toContain('cancelled');
  });

  test('a product group changed at the same price moves the money to that group\'s account', async () => {
    const sb = await booked();
    sb.tables.purchase_invoice_items[0]!.item_group = 'mattress';
    expect(await resyncPiAccounting(sb, NO)).toMatchObject({ ok: true, status: 'resynced' });
    expect(debits(sb, standing(sb)[0]!)).toEqual([[BED, 1000]]);
  });

  test('a changed supplier moves the payable to that supplier', async () => {
    const sb = await booked();
    expect(payableTo(sb)).toBe('S-001');
    invoice(sb).supplier_id = 'sup2';
    expect(await resyncPiAccounting(sb, NO)).toMatchObject({ ok: true, status: 'resynced' });
    expect(payableTo(sb)).toBe('S-002');
  });

  test('nothing the books read has changed: nothing is written', async () => {
    const sb = await booked();
    const before = sb.tables.journal_entries.length;
    expect(await resyncPiAccounting(sb, NO)).toEqual({ ok: true, status: 'unchanged' });
    expect(sb.tables.journal_entries).toHaveLength(before);
  });

  test('a change that cannot be booked leaves the old entry standing and says why', async () => {
    const sb = await booked();
    sb.tables.purchase_invoice_items.push(line('b', null, 500));
    invoice(sb).total_sen = 1500;
    expect(await resyncPiAccounting(sb, NO)).toMatchObject({ ok: false, status: 'line_ungrouped', stale: true });
    expect(debits(sb, standing(sb)[0]!)).toEqual([[SOFA, 1000]]);
    expect(entries(sb, 'PI_REVERSAL')).toHaveLength(0);
  });

  test('an account switched off after the first post keeps the old entry too', async () => {
    const sb = await booked();
    sb.tables.purchase_invoice_items[0]!.item_group = 'mattress';
    sb.tables.accounts.find((a) => a.account_code === BED)!.is_active = false;
    expect(await resyncPiAccounting(sb, NO)).toMatchObject({ ok: false, status: 'account_invalid', stale: true });
    expect(standing(sb)).toHaveLength(1);
    expect(entries(sb, 'PI_REVERSAL')).toHaveLength(0);
  });

  test('an invoice confirmed at zero is booked once it has a price', async () => {
    const sb = world({ purchase_invoice_items: [line('a', 'sofa', 0)] }, { total_sen: 0 });
    expect(await postPiAccounting(sb, NO)).toMatchObject({ ok: false, status: 'zero_total' });
    expect(await resyncPiAccounting(sb, NO)).toEqual({ ok: true, status: 'unchanged' });
    sb.tables.purchase_invoice_items[0]!.line_total_sen = 700;
    invoice(sb).total_sen = 700;
    expect(await resyncPiAccounting(sb, NO)).toMatchObject({ ok: true, status: 'resynced' });
    expect(debits(sb, standing(sb)[0]!)).toEqual([[SOFA, 700]]);
  });

  test('every line removed takes the entry out, and a line put back books it again', async () => {
    const sb = await booked();
    sb.tables.purchase_invoice_items = [];
    invoice(sb).total_sen = 0;
    expect(await resyncPiAccounting(sb, NO)).toEqual({ ok: true, status: 'reversed_to_zero' });
    expect(standing(sb)).toHaveLength(0);
    sb.tables.purchase_invoice_items = [line('c', 'sofa', 900)];
    invoice(sb).total_sen = 900;
    expect(await resyncPiAccounting(sb, NO)).toMatchObject({ ok: true, status: 'resynced' });
    expect(debits(sb, standing(sb)[0]!)).toEqual([[SOFA, 900]]);
  });

  test.each(['DRAFT', 'CANCELLED'])('a %s invoice is not in the books and is not put there', async (status) => {
    const sb = world({}, { status });
    expect(await resyncPiAccounting(sb, NO)).toEqual({ ok: true, status: 'not_live' });
    expect(sb.tables.journal_entries).toHaveLength(0);
  });

  test('AutoCount owns a migrated invoice\'s money, changed or not', async () => {
    const sb = world({}, { migrated_no_stock: true });
    expect(await resyncPiAccounting(sb, NO)).toEqual({ ok: true, status: 'unchanged' });
    expect(sb.tables.journal_entries).toHaveLength(0);
  });

  test('another company\'s entry with the same number is neither read nor reversed', async () => {
    const other: Row = { id: 'other', je_no: 'X-1', entry_date: '2026-01-01', source_type: 'PI', source_doc_no: NO, company_id: 1, reversed: false, posted: true, total_debit_sen: 5, total_credit_sen: 5 };
    const sb = world({ journal_entries: [other] });
    expect(await resyncPiAccounting(sb, NO)).toMatchObject({ ok: true, status: 'resynced' });
    expect(sb.tables.journal_entries.find((e) => e.id === 'other')!.reversed).toBe(false);
    expect(standing(sb).filter((e) => e.company_id === CO)).toHaveLength(1);
  });
});

/** A row read before an update must not change with it, so a single read is handed back as a copy. */
const snapshots = (sb: World) => ({
  ...sb,
  from: (t: string) => {
    const q = sb.from(t);
    const read = q.maybeSingle;
    q.maybeSingle = async () => { const r = await read(); return { ...r, data: r.data ? { ...r.data } : r.data }; };
    return q;
  },
});

function app(sb: World) {
  const a = new Hono();
  a.use('*', async (c, next) => {
    c.set('supabase' as never, snapshots(sb) as never);
    c.set('companyId' as never, CO as never);
    c.set('companyCode' as never, '2990' as never);
    c.set('user' as never, { id: 'u1' } as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  a.route('/purchase-invoices', purchaseInvoices as never);
  return a;
}

async function send(sb: World, method: string, path: string, body?: unknown) {
  const res = await app(sb).request(`/purchase-invoices/pi1${path}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
  return { status: res.status, body: (await res.json()) as { ledger?: { posted: boolean; status: string; stale?: boolean; reason: string | null } } & Record<string, unknown> };
}

const ADD = { itemCode: 'PILLOW', materialName: 'Pillow', qty: 2, unitPriceSen: 250 };

describe('the bill\'s own saves', () => {
  let sb: World;
  beforeEach(async () => { sb = await booked(); });

  test('adding a line brings its amount into the books, under the product\'s own group', async () => {
    const r = await send(sb, 'POST', '/items', ADD);
    expect(r.status).toBe(201);
    expect(r.body.ledger).toBeUndefined();
    expect(sb.tables.purchase_invoice_items.find((l) => l.item_code === 'PILLOW')!.item_group).toBe('accessory');
    expect(debits(sb, standing(sb)[0]!)).toEqual([[SOFA, 1000], [BED, 500]]);
  });

  test('a product nobody can place still saves, and the answer says the ledger is behind', async () => {
    const r = await send(sb, 'POST', '/items', { ...ADD, itemCode: 'NO-SUCH-PRODUCT' });
    expect(r.status).toBe(201);
    expect(r.body.ledger).toMatchObject({ posted: false, status: 'line_ungrouped', stale: true });
    expect(debits(sb, standing(sb)[0]!)).toEqual([[SOFA, 1000]]);
  });

  test('a moved date moves the entry; a note does not write a new one', async () => {
    const note = await send(sb, 'PATCH', '', { notes: 'called the supplier' });
    expect(note.status).toBe(200);
    expect(entries(sb, 'PI')).toHaveLength(1);
    const moved = await send(sb, 'PATCH', '', { invoiceDate: '2026-10-30' });
    expect(moved.status).toBe(200);
    expect(moved.body.ledger).toBeUndefined();
    expect(standing(sb).map((e) => e.entry_date)).toEqual(['2026-10-30']);
  });

  test('another supplier on the header moves the payable', async () => {
    expect((await send(sb, 'PATCH', '', { supplierId: 'sup2' })).status).toBe(200);
    expect(payableTo(sb)).toBe('S-002');
  });

  test('saving a line with no group gives it the product\'s, and a group it has is kept', async () => {
    sb.tables.purchase_invoice_items.push(line('gift', null, 0, { item_code: 'PILLOW' }));
    const r = await send(sb, 'PATCH', '/items/gift', { qty: 3 });
    expect(r.body.ledger).toBeUndefined();
    expect(sb.tables.purchase_invoice_items.find((l) => l.id === 'gift')!.item_group).toBe('accessory');
    await send(sb, 'PATCH', '/items/a', { itemCode: 'PILLOW', itemGroup: null, unitPriceSen: 1000 });
    expect(sb.tables.purchase_invoice_items.find((l) => l.id === 'a')!.item_group).toBe('sofa');
  });

  test('removing a line takes its amount out, and the answer can carry a ledger message', async () => {
    sb.tables.purchase_invoice_items.push(line('b', 'mattress', 400));
    invoice(sb).total_sen = 1400;
    const r = await send(sb, 'DELETE', '/items/b');
    expect(r).toMatchObject({ status: 200, body: { ok: true } });
    expect(debits(sb, standing(sb)[0]!)).toEqual([[SOFA, 1000]]);
  });
});

describe('confirming a draft', () => {
  const draft = (code: string) => world({
    purchase_invoice_items: [line('a', 'sofa', 1000), line('gift', null, 0, { item_code: code })],
  }, { status: 'DRAFT' });

  test('a line with no group gets the product\'s, so the invoice reaches the books', async () => {
    const sb = draft('PILLOW');
    const r = await send(sb, 'PATCH', '/post');
    expect(r.body.ledger).toMatchObject({ posted: true });
    expect(sb.tables.purchase_invoice_items.find((l) => l.id === 'gift')!.item_group).toBe('accessory');
    expect(debits(sb, standing(sb)[0]!)).toEqual([[SOFA, 1000]]);
  });

  test('a product nobody can place is still refused by the books, by name', async () => {
    const r = await send(draft('NO-SUCH-PRODUCT'), 'PATCH', '/post');
    expect(r.body.ledger).toMatchObject({ posted: false, status: 'line_ungrouped' });
  });

  test('an invoice already posted is not changed by pressing confirm again', async () => {
    const sb = draft('PILLOW');
    invoice(sb).status = 'POSTED';
    const r = await send(sb, 'PATCH', '/post');
    expect(r.body.ledger).toMatchObject({ posted: false, status: 'line_ungrouped' });
    expect(sb.tables.purchase_invoice_items.find((l) => l.id === 'gift')!.item_group).toBeNull();
    expect(sb.tables.journal_entries).toHaveLength(0);
  });
});

describe('an invoice saved as Posted straight from a goods receipt', () => {
  const receipt = (group: string | null) => {
    const grn = { id: 'g1', grn_number: '2990-GRN-9999-001', company_id: CO, status: 'POSTED', supplier_id: 'sup1', purchase_order_id: null, currency: 'MYR', exchange_rate: 1, migrated_no_stock: false };
    return world({
      purchase_invoices: [], purchase_invoice_items: [], grns: [grn],
      grn_items: [{
        id: 'gi1', grn_id: 'g1', grn, company_id: CO, material_kind: 'mfg_product', item_code: 'A', material_name: 'a', item_group: group,
        qty_accepted: 1, invoiced_qty: 0, returned_qty: 0, unit_price_sen: 1000, line_total_sen: 1000, discount_sen: 0, purchase_order_item_id: null,
      }],
    });
  };

  test.each([
    ['/from-grn', { grnId: 'g1' }],
    ['/from-grn-items', { picks: [{ grnItemId: 'gi1', qty: 1 }] }],
  ])('POST %s books it, and says so when the ledger refuses', async (path, body) => {
    const create = (sb: World) => app(sb).request(`/purchase-invoices${path}`, {
      method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
    });
    const sb = receipt('sofa');
    const res = await create(sb);
    expect([res.status, await res.text()]).toEqual([201, expect.not.stringContaining('"ledger"')]);
    expect(invoice(sb).status).toBe('POSTED');
    expect(standing(sb).map((e) => e.source_doc_no)).toEqual([invoice(sb).invoice_number]);

    const refused = receipt(null);
    const answer = await create(refused);
    expect([answer.status, await answer.text()]).toEqual([201, expect.stringContaining('line_ungrouped')]);
    expect(standing(refused)).toHaveLength(0);
  });
});
