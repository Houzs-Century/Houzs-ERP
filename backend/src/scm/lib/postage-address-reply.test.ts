import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';

const h = vi.hoisted(() => ({ edit: vi.fn(async () => undefined), sweep: vi.fn(async () => undefined) }));
vi.mock('./autocount-outbox', async (orig) => ({ ...(await orig<Record<string, unknown>>()), enqueueEdit: h.edit }));
vi.mock('./stock-allocation-queue', async (orig) => ({ ...(await orig<Record<string, unknown>>()), enqueueStockAllocationRecompute: h.sweep }));

const { postageTapRecorder, parcelLines } = await import('./postage-address-reply');
const { parcelOwnColumns } = await import('./postage-parcel-address');
const { parsePostageReply, REPLY_WORDS_MAX } = await import('./postage-customer-reply');

const FORM = { recipient_name: 'Lim Ah Kow', recipient_phone: '012-345 6789', address: '88 Jalan Baru, Taman Dua', postcode: '40150', city: 'shah alam', state: 'selangor' };
let tables: Record<string, Row[]>;
const row = (docNo = 'SO-1') => tables.mfg_sales_orders!.find((r) => r.doc_no === docNo)!;
const so = (docNo: string, extra: Row = {}): Row => ({
  doc_no: docNo, company_id: 1, status: 'CONFIRMED', version: 4, on_hold: false, debtor_name: 'Tan Mei Ling', phone: '+60111111111',
  address1: '12 Jalan ABC', address2: 'Taman Satu', address3: 'Shah Alam', address4: '40000 Selangor', city: 'Shah Alam', postcode: '40000', customer_state: 'Selangor', customer_country: 'Malaysia',
  processing_date: null, postage_converted_at: null, postage_address: null, postage_address_status: null, postage_customer_reply: null, ...extra,
});
const sent = (docNo: string, address: string, extra: Row = {}): Row => ({
  id: `m-${tables.wa_message_log!.length}`, doc_no: docNo, company_id: 2, success: true, source: 'delivery-planning', created_at: '2026-12-29T01:00:00Z',
  payload: JSON.stringify({ automation: 'Postage Confirm', attributes: { delivery_address: address } }), ...extra,
});
const parcel = (docNo: string, status: string, extra: Row = {}) => {
  tables.mfg_sales_order_items!.push({ id: `i-${docNo}`, doc_no: docNo, company_id: 1 });
  tables.delivery_orders!.push({ id: `d-${docNo}`, do_number: `DO-${docNo}`, company_id: 1, so_doc_no: docNo, delivery_type: 'POSTAGE', status, ...extra });
  tables.delivery_order_items!.push({ id: `l-${docNo}`, so_item_id: `i-${docNo}`, delivery_order_id: `d-${docNo}`, company_id: 1 });
};
async function tap(event: 'postage_confirm' | 'postage_amend', body: Row = {}, over: Row = {}) {
  const input = { companyId: 1, docNo: 'SO-1', customerRef: 'SO-1', callbackId: 'cb-1', event, phone: '60111111111', requestedDate: null, reason: null, property: null, note: null, ...over };
  const record = postageTapRecorder(parsePostageReply(event, body, '2026-12-30T02:00:00.000Z'), 1, [1, 2]);
  return (await record(fakeSb(tables) as unknown as Parameters<typeof record>[0], input as Parameters<typeof record>[1])).so_request;
}
const OLD = '12 Jalan ABC, Taman Satu, Shah Alam, 40000 Selangor';

beforeEach(() => {
  h.edit.mockClear();
  h.sweep.mockClear();
  tables = {
    mfg_sales_orders: [so('SO-1')], wa_message_log: [], mfg_so_audit_log: [], mfg_sales_order_items: [], delivery_orders: [], delivery_order_items: [], sales_invoices: [],
    purchase_order_items: [], purchase_orders: [], so_amendments: [], my_localities: [{ postcode: '40150', city: 'Shah Alam', state: 'Selangor' }, { postcode: '81300', city: 'Skudai', state: 'Johor' }],
  };
});

describe('the customer confirms', () => {
  it('marks the SO confirmed, sends it to "Address confirmed" and leaves its address', async () => {
    tables.wa_message_log!.push(sent('SO-1', '12 jalan abc taman satu; shah alam, 40000 selangor, 40000 SHAH ALAM, Selangor'));
    const before = row().address1;
    expect(await tap('postage_confirm')).toEqual({ written: true });
    expect(row()).toMatchObject({ postage_address_status: 'CONFIRMED', postage_converted_at: '2026-12-30T02:00:00.000Z', address1: before, version: 5 });
    expect(h.sweep).toHaveBeenCalledTimes(1);
    expect(h.edit).not.toHaveBeenCalled();
    expect(tables.mfg_so_audit_log!.at(-1)).toMatchObject({ actor_name_snapshot: 'Customer (WhatsApp)' });
  });

  it('goes to staff when the message showed another address than the parcel would use', async () => {
    tables.wa_message_log!.push(sent('SO-1', '1 Other Road, Ipoh, 30000 Perak'));
    expect(await tap('postage_confirm')).toEqual({ written: true, reason: 'address_to_update' });
    expect(row()).toMatchObject({ postage_address_status: 'TO_UPDATE', postage_converted_at: null });
    expect(row().postage_customer_reply.problem).toContain('1 Other Road');
  });
});

describe('the customer sends another address', () => {
  it('saves six good fields on the SO and clears the old town in lines 3 and 4', async () => {
    expect(await tap('postage_amend', FORM)).toEqual({ written: true });
    expect(row()).toMatchObject({
      debtor_name: 'Lim Ah Kow', phone: '+60123456789', city: 'Shah Alam', postcode: '40150', customer_state: 'Selangor', postage_address: null,
      postage_address_status: 'CONFIRMED', postage_converted_at: '2026-12-30T02:00:00.000Z',
    });
    const lines = [row().address1, row().address2, row().address3, row().address4].filter(Boolean).join(' ');
    expect(lines).toContain('88 Jalan Baru, Taman Dua');
    expect(lines).not.toContain('40000');
    expect(h.edit).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => void]>([
    ['a DO', () => { tables.delivery_orders!.push({ id: 'd', do_number: 'DO-1', company_id: 1, so_doc_no: 'SO-1', status: 'DELIVERED', delivery_type: 'LORRY' }); }],
    ['an invoice', () => { tables.sales_invoices!.push({ id: 's', invoice_number: 'SI-1', company_id: 1, so_doc_no: 'SO-1', status: 'SENT' }); }],
    ['its Processing Date passed', () => { Object.assign(row(), { processing_date: '2026-01-01' }); }],
    ['its own parcel address', () => { Object.assign(row(), { postage_address: { address1: 'x', address2: null, city: 'y', postcode: '1', state: 'z', country: 'Malaysia' } }); }],
  ])('keeps it for the parcel only when the SO has %s', async (_name, build) => {
    build();
    expect(await tap('postage_amend', FORM)).toEqual({ written: true });
    expect(row()).toMatchObject({
      address1: '12 Jalan ABC', address4: '40000 Selangor', debtor_name: 'Tan Mei Ling', postage_address_status: 'CONFIRMED',
      postage_address: { name: 'Lim Ah Kow', phone: '+60123456789', address1: '88 Jalan Baru, Taman Dua', address2: null, city: 'Shah Alam', postcode: '40150', state: 'Selangor', country: 'Malaysia' },
    });
    expect(h.edit).not.toHaveBeenCalled();
  });

  it.each<[string, Row, RegExp]>([
    ['one free text', { address: 'please send to 88 Jalan Baru near the shop' }, /one text/],
    ['nothing', {}, /no text/],
    ['a missing field', { ...FORM, city: '' }, /no city/],
    ['a template that was not filled in', { ...FORM, city: '{city}' }, /no city/],
    ['a postcode of 4 digits', { ...FORM, postcode: '4015' }, /not 5 digits/],
    ['an unknown postcode', { ...FORM, postcode: '99999' }, /not in the postcode list/],
    ['a postcode of another state', { ...FORM, postcode: '81300' }, /not in Selangor/],
    ['another state', { ...FORM, postcode: '81300', city: 'Skudai', state: 'Johor' }, /Johor/],
  ])('saves no address for %s, and keeps the words for staff', async (_name, body, why) => {
    expect(await tap('postage_amend', body)).toEqual({ written: true, reason: 'address_to_update' });
    expect(row()).toMatchObject({ address1: '12 Jalan ABC', city: 'Shah Alam', postcode: '40000', debtor_name: 'Tan Mei Ling', postage_address: null, postage_converted_at: null, postage_address_status: 'TO_UPDATE' });
    expect(row().postage_customer_reply.problem).toMatch(why);
    if (body.address) expect(row().postage_customer_reply.words).toContain(body.address);
  });

  it('never changes the address after a postage DO was made, also when the DO names another SO', async () => {
    parcel('SO-1', 'LOADED', { so_doc_no: 'SO-7' });
    expect(await tap('postage_amend', FORM)).toEqual({ written: true, reason: 'address_to_update' });
    expect(row()).toMatchObject({ address1: '12 Jalan ABC', postage_address: null, postage_address_status: 'TO_UPDATE' });
    expect(row().postage_customer_reply.problem).toContain('DO-SO-1');
  });

  it('keeps a long reply whole up to the limit and says when it was cut', () => {
    const words = 'a'.repeat(1500);
    expect(parsePostageReply('postage_amend', { address: words }, 'x').words).toBe(words);
    expect(parsePostageReply('postage_amend', { address: 'a'.repeat(3000) }, 'x').words).toBe(`${'a'.repeat(REPLY_WORDS_MAX)} [cut at ${REPLY_WORDS_MAX} characters]`);
  });
});

describe('what is recorded and not applied', () => {
  it('the same callback twice', async () => {
    await tap('postage_amend', FORM);
    const after = structuredClone(row());
    expect(await tap('postage_amend', { ...FORM, address: 'elsewhere' })).toEqual({ written: false, reason: 'duplicate' });
    expect(row()).toEqual(after);
    expect(tables.wa_message_log).toHaveLength(1);
  });

  it.each(['CANCELLED', 'DELIVERED', 'INVOICED', 'CLOSED'])('a reply for a %s SO', async (status) => {
    Object.assign(row(), { status });
    const before = structuredClone(row());
    expect(await tap('postage_amend', FORM)).toEqual({ written: false, reason: 'order_finished' });
    expect(row()).toEqual(before);
    expect(tables.wa_message_log).toHaveLength(1);
    expect(tables.mfg_so_audit_log!.at(-1)!.note).toContain(status);
  });

  it('an SO of another company, and the SO of the same number elsewhere stays', async () => {
    tables.mfg_sales_orders = [so('SO-1', { company_id: 2 })];
    const before = structuredClone(row());
    expect(await tap('postage_confirm', {}, { companyId: 2 })).toMatchObject({ written: false });
    expect(await tap('postage_confirm', {}, { callbackId: 'cb-2' })).toMatchObject({ written: false, reason: 'not_found' });
    expect(row()).toEqual(before);
  });
});

describe('the SO cannot be saved', () => {
  it('while someone edits it: the reply is kept for staff', async () => {
    Object.assign(row(), { edit_lease_token: 't', edit_lease_expires_at: '2099-01-01T00:00:00Z' });
    expect(await tap('postage_amend', FORM)).toEqual({ written: true, reason: 'address_to_update' });
    expect(row()).toMatchObject({ address1: '12 Jalan ABC', version: 4, postage_address_status: 'TO_UPDATE' });
    expect(row().postage_customer_reply.problem).toMatch(/being edited/);
  });

  it('at all: the callback fails and a second try is not read as a repeat', async () => {
    const record = postageTapRecorder(parsePostageReply('postage_confirm', {}, 'x'), 1, [1, 2]);
    const real = fakeSb(tables) as unknown as { from: (t: string) => unknown };
    const broken = { from: (t: string) => { if (t === 'mfg_sales_orders') throw new Error('down'); return real.from(t); } };
    const input = { companyId: 1, docNo: 'SO-1', customerRef: 'SO-1', callbackId: 'cb-1', event: 'postage_confirm', phone: null, requestedDate: null, reason: null, property: null, note: null };
    await expect(record(broken as unknown as Parameters<typeof record>[0], input as Parameters<typeof record>[1])).rejects.toThrow();
    expect(tables.wa_message_log).toHaveLength(0);
    expect(await tap('postage_confirm')).toEqual({ written: true });
  });
});

it('an SO edit leaves on the postage DO what the parcel has of its own', () => {
  const own = { name: 'Lim', phone: null, address1: 'x', address2: null, city: 'y', postcode: '1', state: 'z', country: null };
  expect([...parcelOwnColumns(own)]).toEqual(['address1', 'address2', 'city', 'postcode', 'state', 'debtor_name']);
  expect(parcelOwnColumns(null).size).toBe(0);
});

it('a long address is cut between words, and one that does not fit is refused', () => {
  const word = 'Jalan '.repeat(40).trim();
  const two = parcelLines(word)!;
  expect(two.address1.length).toBeLessThanOrEqual(150);
  expect(`${two.address1} ${two.address2}`).toBe(word);
  expect(parcelLines('x'.repeat(200))).toBeNull();
});
