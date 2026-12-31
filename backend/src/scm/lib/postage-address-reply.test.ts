import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';

const h = vi.hoisted(() => ({ edit: vi.fn(async () => undefined), sweep: vi.fn(async () => undefined), notice: vi.fn(async () => undefined) }));
vi.mock('./autocount-outbox', async (orig) => ({ ...(await orig<Record<string, unknown>>()), enqueueEdit: h.edit }));
vi.mock('./stock-allocation-queue', async (orig) => ({ ...(await orig<Record<string, unknown>>()), enqueueStockAllocationRecompute: h.sweep }));

vi.mock('../../services/amendmentNotify', () => ({ notifySoAmendmentRaised: h.notice }));

const { postageTapRecorder, parcelLines } = await import('./postage-address-reply');
const { confirmApprovedReply, REPLY_SO_FIELDS } = await import('./postage-reply-amendment');
const { soAmendableHeaderFields } = await import('../shared/so-field-policy');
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
const ENV = {} as Parameters<typeof postageTapRecorder>[0];
const client = () => {
  const sb = fakeSb(tables);
  sb.rpcHandlers.upsert_customer_by_name_phone = (a) => `customer of ${a.p_name} ${a.p_phone} in ${a.p_company_id}`;
  return sb;
};
async function tap(event: 'postage_confirm' | 'postage_amend', body: Row = {}, over: Row = {}, sb: unknown = client()) {
  const input = { companyId: 1, docNo: 'SO-1', customerRef: 'SO-1', callbackId: 'cb-1', event, phone: '60111111111', requestedDate: null, reason: null, property: null, note: null, ...over };
  const record = postageTapRecorder(ENV, parsePostageReply(event, body, '2026-12-30T02:00:00.000Z'), 1, [1, 2], true);
  return (await record(sb as Parameters<typeof record>[0], input as Parameters<typeof record>[1])).so_request;
}
const SHOWN = '12 jalan abc taman satu; shah alam, 40000 selangor, 40000 SHAH ALAM, Selangor';
const amendments = () => tables.so_amendments!;

beforeEach(() => {
  for (const f of Object.values(h)) f.mockClear();
  tables = {
    mfg_sales_orders: [so('SO-1')], wa_message_log: [], mfg_so_audit_log: [], mfg_sales_order_items: [], delivery_orders: [], delivery_order_items: [], sales_invoices: [],
    purchase_order_items: [], purchase_orders: [], so_amendments: [], pwp_codes: [], staff: [], my_localities: [{ postcode: '40150', city: 'Shah Alam', state: 'Selangor' }, { postcode: '81300', city: 'Skudai', state: 'Johor' }],
  };
});

describe('the customer confirms', () => {
  it('marks the SO confirmed, sends it to "Address confirmed" and leaves its address', async () => {
    tables.wa_message_log!.push(sent('SO-1', SHOWN));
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

  it('goes to staff when no message is on record, because the address it showed is not known', async () => {
    expect(await tap('postage_confirm')).toEqual({ written: true, reason: 'address_to_update' });
    expect(row()).toMatchObject({ postage_address_status: 'TO_UPDATE', postage_converted_at: null });
    expect(row().postage_customer_reply.problem).toMatch(/no record/);
  });

  it('goes to staff while a new address waits for approval', async () => {
    tables.wa_message_log!.push(sent('SO-1', SHOWN));
    amendments().push({ id: 'a', so_doc_no: 'SO-1', company_id: 1, status: 'REQUESTED', lane: 'DELIVERY', header_changes: { postcode: '40150' } });
    expect(await tap('postage_confirm')).toEqual({ written: true, reason: 'address_to_update' });
    expect(row().postage_customer_reply.problem).toMatch(/waits for approval/);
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

  it('links the SO and its PWP codes to the customer of the new name and phone, as an edit by staff does', async () => {
    Object.assign(row(), { customer_id: 'old' });
    tables.pwp_codes = [{ id: 'p1', source_doc_no: 'SO-1', company_id: 1, customer_id: 'old' }, { id: 'p2', source_doc_no: 'SO-2', company_id: 1, customer_id: 'old' }];
    await tap('postage_amend', FORM);
    const now = 'customer of Lim Ah Kow +60123456789 in 1';
    expect(row().customer_id).toBe(now);
    expect(tables.pwp_codes.map((p) => p.customer_id)).toEqual([now, 'old']);
    Object.assign(row(), { customer_id: 'kept' });
    await tap('postage_amend', { ...FORM, address: '9 Jalan Lain' }, { callbackId: 'cb-2' });
    expect(row()).toMatchObject({ customer_id: 'kept', address1: '9 Jalan Lain' });
  });

  it('goes to staff when a postage DO is made while the reply is saved', async () => {
    const sb = client();
    const from = sb.from;
    let reads = 0;
    sb.from = (t: string) => { if (t === 'mfg_sales_order_items' && ++reads === 4) parcel('SO-1', 'DRAFT'); return from(t); };
    expect(await tap('postage_amend', FORM, {}, sb)).toEqual({ written: true, reason: 'address_to_update' });
    expect(row()).toMatchObject({ address1: '88 Jalan Baru, Taman Dua', postage_address_status: 'TO_UPDATE' });
    expect(row().postage_customer_reply.problem).toContain('DO-SO-1');
  });

  it.each<[string, () => void]>([
    ['a DO', () => { tables.delivery_orders!.push({ id: 'd', do_number: 'DO-1', company_id: 1, so_doc_no: 'SO-1', status: 'DELIVERED', delivery_type: 'LORRY' }); }],
    ['an invoice', () => { tables.sales_invoices!.push({ id: 's', invoice_number: 'SI-1', company_id: 1, so_doc_no: 'SO-1', status: 'SENT' }); }],
    ['its own parcel address', () => { Object.assign(row(), { postage_address: { address1: 'x', address2: null, city: 'y', postcode: '1', state: 'z', country: 'Malaysia' } }); }],
  ])('keeps it for the parcel only when the SO has %s', async (_name, build) => {
    build();
    expect(await tap('postage_amend', FORM)).toEqual({ written: true });
    expect(row()).toMatchObject({
      address1: '12 Jalan ABC', address4: '40000 Selangor', debtor_name: 'Tan Mei Ling', postage_address_status: 'CONFIRMED',
      postage_address: { name: 'Lim Ah Kow', phone: '+60123456789', address1: '88 Jalan Baru, Taman Dua', address2: null, city: 'Shah Alam', postcode: '40150', state: 'Selangor', country: 'Malaysia' },
    });
    expect(h.edit).not.toHaveBeenCalled();
    expect(amendments()).toEqual([]);
  });

  it.each<[string, Row, RegExp]>([
    ['one free text', { address: 'please send to 88 Jalan Baru near the shop' }, /one text/],
    ['nothing', {}, /no text/],
    ['a missing field', { ...FORM, city: '' }, /no city/],
    ['a template that was not filled in', { ...FORM, city: '{city}' }, /no city/],
    ['a name of 5,000 letters', { ...FORM, recipient_name: 'x'.repeat(5000) }, /name is over 200/],
    ['a town of 5,000 letters', { ...FORM, city: 'x'.repeat(5000) }, /city is over 100/],
    ['a postcode of 4 digits', { ...FORM, postcode: '4015' }, /not 5 digits/],
    ['an unknown postcode', { ...FORM, postcode: '99999' }, /not in the postcode list/],
    ['a postcode of another state', { ...FORM, postcode: '81300' }, /not in Selangor/],
    ['another state', { ...FORM, postcode: '81300', city: 'Skudai', state: 'Johor' }, /Johor/],
  ])('saves no address for %s, and keeps the words for staff', async (_name, body, why) => {
    expect(await tap('postage_amend', body)).toEqual({ written: true, reason: 'address_to_update' });
    expect(row()).toMatchObject({ address1: '12 Jalan ABC', city: 'Shah Alam', postcode: '40000', debtor_name: 'Tan Mei Ling', postage_address: null, postage_converted_at: null, postage_address_status: 'TO_UPDATE' });
    expect(row().postage_customer_reply.problem).toMatch(why);
    expect(JSON.stringify(row().postage_customer_reply).length).toBeLessThan(1000);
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

describe('the customer sends another address for a locked SO (owner 2026-12-30)', () => {
  const lock = () => Object.assign(row(), { processing_date: '2026-01-01' });
  const approve = (id: string) => confirmApprovedReply(client() as unknown as Parameters<typeof confirmApprovedReply>[0], 1, 'SO-1', [id], '2026-12-30T05:00:00.000Z');

  it.each<[string, () => void]>([
    ['its Processing Date', lock],
    ['a PO', () => {
      tables.mfg_sales_order_items!.push({ id: 'i-1', doc_no: 'SO-1', company_id: 1, so: row() });
      tables.purchase_orders!.push({ id: 'po', po_number: 'PO-1', status: 'SUBMITTED', company_id: 1 });
      tables.purchase_order_items!.push({ id: 'pl', so_item_id: 'i-1', purchase_order_id: 'po', company_id: 1, po: { id: 'po', po_number: 'PO-1', status: 'SUBMITTED', company_id: 1 }, purchase_order: { id: 'po', po_number: 'PO-1', status: 'SUBMITTED' } });
    }],
  ])('opens an SO Amendment for Logistic when it is locked by %s, and does not confirm the SO', async (_name, build) => {
    build();
    amendments().push({ id: 'old', so_doc_no: 'SO-1', amendment_no: 'SO-1/A1', company_id: 1, status: 'SO_APPROVED', lane: 'DELIVERY', header_changes: {} });
    expect(await tap('postage_amend', FORM)).toEqual({ written: true, reason: 'address_to_update' });
    expect(row()).toMatchObject({ address1: '12 Jalan ABC', debtor_name: 'Tan Mei Ling', postage_address: null, postage_converted_at: null, postage_address_status: 'TO_UPDATE' });
    expect(amendments()).toHaveLength(2);
    expect(amendments()[1]).toMatchObject({
      so_doc_no: 'SO-1', amendment_no: 'SO-1/A2', company_id: 1, status: 'REQUESTED', lane: 'DELIVERY', requested_by: null, reason: expect.stringContaining('WhatsApp'),
      header_changes: { debtorName: 'Lim Ah Kow', phone: '+60123456789', address1: '88 Jalan Baru, Taman Dua', postcode: '40150' },
      old_header_snapshot: { debtorName: 'Tan Mei Ling', address1: '12 Jalan ABC', address4: '40000 Selangor' },
    });
    expect(amendments()[1]!.header_changes).not.toHaveProperty('city');
    expect(row().postage_customer_reply).toMatchObject({ words: expect.stringContaining('88 Jalan Baru'), problem: expect.stringContaining('SO-1/A2'), amendmentId: amendments()[1]!.id });
    expect(h.notice).toHaveBeenCalledWith(ENV, expect.objectContaining({ amendmentNo: 'SO-1/A2', lane: 'DELIVERY', companyId: 1 }));
    expect(h.edit).not.toHaveBeenCalled();
  });

  it('is confirmed when that amendment is approved, and by no other approval', async () => {
    lock();
    await tap('postage_amend', FORM);
    expect(await approve('another')).toBe(true);
    expect(row()).toMatchObject({ postage_address_status: 'TO_UPDATE', postage_converted_at: null });
    expect(await approve(amendments()[0]!.id)).toBe(true);
    expect(row()).toMatchObject({ postage_address_status: 'CONFIRMED', postage_converted_at: '2026-12-30T05:00:00.000Z', postage_customer_reply: { problem: null } });
  });

  it('opens no second amendment when the customer sends the same address again, and is still confirmed by the approval', async () => {
    lock();
    await tap('postage_amend', FORM);
    expect(await tap('postage_amend', FORM, { callbackId: 'cb-2' })).toEqual({ written: true, reason: 'address_to_update' });
    expect(amendments()).toHaveLength(1);
    expect(await approve(amendments()[0]!.id)).toBe(true);
    expect(row()).toMatchObject({ postage_address_status: 'CONFIRMED' });
  });

  it('opens no second amendment for another address, which staff must handle', async () => {
    lock();
    await tap('postage_amend', FORM);
    await tap('postage_amend', { ...FORM, address: '9 Jalan Lain' }, { callbackId: 'cb-2' });
    expect(amendments()).toHaveLength(1);
    expect(await approve(amendments()[0]!.id)).toBe(true);
    expect(row()).toMatchObject({ postage_address_status: 'TO_UPDATE' });
  });

  it('is not confirmed by that approval when the customer replied again after it', async () => {
    lock();
    await tap('postage_amend', FORM);
    await tap('postage_amend', { address: 'no, send to my shop' }, { callbackId: 'cb-2' });
    expect(await approve(amendments()[0]!.id)).toBe(true);
    expect(row()).toMatchObject({ postage_address_status: 'TO_UPDATE', postage_customer_reply: { words: 'no, send to my shop' } });
  });

  it('is confirmed at once when the reply is what the SO has', async () => {
    lock();
    Object.assign(row(), { address3: null, address4: null, address2: null });
    expect(await tap('postage_amend', { recipient_name: 'tan mei ling', recipient_phone: '0111111111', address: '12, jalan abc', postcode: '40150', city: 'Shah Alam', state: 'Selangor' })).toMatchObject({ reason: 'address_to_update' });
    expect(amendments()[0]!.header_changes).toMatchObject({ postcode: '40150' });
    amendments().length = 0;
    Object.assign(row(), { postcode: '40150' });
    expect(await tap('postage_amend', { recipient_name: 'tan mei ling', recipient_phone: '0111111111', address: '12, jalan abc', postcode: '40150', city: 'Shah Alam', state: 'Selangor' }, { callbackId: 'cb-2' })).toEqual({ written: true });
    expect(amendments()).toEqual([]);
    expect(row()).toMatchObject({ address1: '12 Jalan ABC', postage_address_status: 'CONFIRMED' });
  });

  it.each<[string, () => unknown, RegExp]>([
    ['another amendment is open at the Logistic desk', () => { amendments().push({ id: 'a', so_doc_no: 'SO-1', amendment_no: 'SO-1/A1', company_id: 1, status: 'REQUESTED', lane: 'DELIVERY', header_changes: { customerDeliveryDate: '2027-01-05' } }); return client(); }, /SO-1\/A1 is still open/],
    ['the amendment cannot be saved', () => {
      const sb = client();
      const from = sb.from;
      sb.from = (t: string) => { const q = from(t); if (t === 'so_amendments') q.insert = async () => ({ error: { message: 'down' } }); return q; };
      return sb;
    }, /could not be sent to Logistic/],
  ])('goes to staff when %s', async (_name, build, why) => {
    lock();
    const sb = build();
    const before = amendments().length;
    expect(await tap('postage_amend', FORM, {}, sb)).toEqual({ written: true, reason: 'address_to_update' });
    expect(amendments()).toHaveLength(before);
    expect(row()).toMatchObject({ postage_address_status: 'TO_UPDATE', postage_customer_reply: { problem: expect.stringMatching(why), amendmentId: null } });
  });

  it('uses only names an SO amendment knows', () => {
    for (const [col, field] of Object.entries(REPLY_SO_FIELDS)) expect(soAmendableHeaderFields()[field]).toBe(col);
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
    tables.wa_message_log!.push(sent('SO-1', SHOWN), { id: 'other', source: 'chat-callback', doc_no: 'SO-1', company_id: 1, payload: JSON.stringify({ callback_id: 'cbx1' }) });
    const record = postageTapRecorder(ENV, parsePostageReply('postage_confirm', {}, 'x'), 1, [1, 2], true);
    const real = client() as unknown as { from: (t: string) => unknown };
    const broken = { from: (t: string) => { if (t === 'mfg_sales_orders') throw new Error('down'); return real.from(t); } };
    const input = { companyId: 1, docNo: 'SO-1', customerRef: 'SO-1', callbackId: 'cb-1', event: 'postage_confirm', phone: null, requestedDate: null, reason: null, property: null, note: null };
    await expect(record(broken as unknown as Parameters<typeof record>[0], input as Parameters<typeof record>[1])).rejects.toThrow();
    expect(tables.wa_message_log!.map((r) => r.id)).toEqual(['m-0', 'other']);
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
