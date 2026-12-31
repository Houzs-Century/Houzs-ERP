import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, POSTAGE_ON, type Row } from '../src/scm/lib/fake-postgrest';

let tables: Record<string, Row[]>;
vi.mock('../src/db/supabase', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isSupabaseConfigured: () => true, getSupabaseService: () => { const sb = fakeSb(tables); sb.rpcHandlers.upsert_customer_by_name_phone = () => 'cust-1'; return sb; } }));
vi.mock('../src/scm/lib/autocount-outbox', async (orig) => ({ ...(await orig<Record<string, unknown>>()), enqueueEdit: async () => undefined }));
vi.mock('../src/scm/lib/stock-allocation-queue', async (orig) => ({ ...(await orig<Record<string, unknown>>()), enqueueStockAllocationRecompute: async () => undefined }));

const { default: app } = await import('../src/routes/chatCallback');

const KEY = 'test-only-key';
let unreadable: string | null;
const DB = { prepare: () => ({ bind: (code: string) => ({ first: async () => { if (code === unreadable) throw new Error('down'); return { id: code === 'HOUZS' ? 1 : 2 }; } }) }) };
const so = (docNo: string, extra: Row = {}): Row => ({
  doc_no: docNo, linked_ac_docno: null, company_id: 1, status: 'CONFIRMED', version: 1, debtor_name: 'Tan', phone: '+60111111111', address1: '12 Jalan ABC', address2: null, address3: null, address4: null,
  city: 'Shah Alam', postcode: '40000', customer_state: 'Selangor', processing_date: null, postage_converted_at: null, postage_address: null, postage_address_status: null, postage_customer_reply: null, ...extra,
});
const row = (docNo: string) => tables.mfg_sales_orders!.find((r) => r.doc_no === docNo)!;
async function tap(body: Row) {
  const res = await app.request('/', { method: 'POST', headers: { 'X-Chat-Key': KEY, 'content-type': 'application/json' }, body: JSON.stringify({ callback_id: 'run-1', phone: '60111111111', ref: 'SO-1', ...body }) }, { CHAT_CALLBACK_KEY: KEY, DB } as never);
  return { status: res.status, json: (await res.json()) as Row };
}

const SHOWN = JSON.stringify({ automation: 'Postage Confirm', attributes: { delivery_address: '12 Jalan ABC, 40000 Shah Alam, Selangor' } });

beforeEach(() => {
  unreadable = null;
  tables = {
    app_config: [POSTAGE_ON],
    mfg_sales_orders: [so('SO-1'), so('SO-2'), so('SO-3', { company_id: 2 }), so('SO-4', { company_id: 3 })], wa_message_log: ['SO-1', 'SO-2'].map((doc_no) => ({ id: `sent-${doc_no}`, doc_no, company_id: 1, success: true, source: 'delivery-planning', payload: SHOWN })), mfg_so_audit_log: [], mfg_sales_order_items: [], delivery_orders: [], delivery_order_items: [],
    sales_invoices: [], purchase_order_items: [], purchase_orders: [], so_amendments: [], pwp_codes: [], staff: [], dp_orders: [], my_localities: [{ postcode: '40150', city: 'Shah Alam', state: 'Selangor' }],
  };
});

describe('POST /api/chat-callback, the two postage events', () => {
  test('one Confirmed covers every Houzs SO of the message, and a repeat changes nothing', async () => {
    const first = await tap({ event: 'postage_confirm', refs: 'SO-1,SO-2,SO-3,SO-4' });
    expect(first).toMatchObject({ status: 200, json: { ok: true, refs: ['SO-1', 'SO-2', 'SO-3'], unknown: ['SO-4'], applied: false } });
    expect(['SO-1', 'SO-2', 'SO-3', 'SO-4'].map((n) => row(n).postage_address_status)).toEqual(['CONFIRMED', 'CONFIRMED', null, null]);
    const after = structuredClone(tables.mfg_sales_orders);
    expect((await tap({ event: 'postage_confirm', refs: 'SO-1,SO-2,SO-3' })).json).toMatchObject({ ok: true, duplicate: true });
    expect(tables.mfg_sales_orders).toEqual(after);
  });

  test.each(['HOUZS', '2990'])('is asked to try again, with nothing recorded, when company %s cannot be read', async (code) => {
    unreadable = code;
    const before = structuredClone(tables);
    expect((await tap({ event: 'postage_amend', address: 'send to my shop' })).status).toBe(500);
    expect(tables).toEqual(before);
    unreadable = null;
    expect((await tap({ event: 'postage_amend', address: 'send to my shop' })).json).toMatchObject({ ok: true, refs: ['SO-1'] });
    expect(row('SO-1').postage_address_status).toBe('TO_UPDATE');
  });

  test('while postage by SPX is off no SO is converted and no address changes, and a new address waits on the SO for staff', async () => {
    tables.app_config = [];
    const before = structuredClone(row('SO-1'));
    expect((await tap({ event: 'postage_confirm' })).json).toMatchObject({ ok: true, refs: ['SO-1'] });
    expect(row('SO-1')).toEqual(before);
    expect((await tap({ event: 'postage_amend', callback_id: 'run-2', address: '88 Jalan Baru' })).json).toMatchObject({ ok: true, refs: ['SO-1'] });
    const after = row('SO-1');
    for (const k of ['address1', 'postcode', 'status', 'postage_converted_at', 'postage_address', 'version']) expect(after[k], k).toEqual(before[k]);
    expect(after).toMatchObject({ postage_address_status: 'TO_UPDATE', postage_customer_reply: { words: '88 Jalan Baru' } });
    expect(JSON.parse(tables.wa_message_log!.at(-1)!.payload).note).toContain('88 Jalan Baru');
  });

  test('six fields correct the SO; the one free text Connect sends today goes to staff, whole', async () => {
    await tap({ event: 'postage_amend', recipient_name: 'Lim', recipient_phone: '0123456789', address: '88 Jalan Baru', postcode: '40150', city: 'Shah Alam', state: 'Selangor' });
    expect(row('SO-1')).toMatchObject({ postage_address_status: 'CONFIRMED', debtor_name: 'Lim', address1: '88 Jalan Baru', postcode: '40150' });
    const words = `send to ${'x'.repeat(700)} end`;
    await tap({ event: 'postage_amend', callback_id: 'run-2', ref: 'SO-2', address: words, note: 'source=connect' });
    expect(row('SO-2')).toMatchObject({ postage_address_status: 'TO_UPDATE', address1: '12 Jalan ABC', postage_customer_reply: { words } });
    expect(JSON.parse(tables.wa_message_log!.at(-1)!.payload).note).toContain(words);
  });
});
