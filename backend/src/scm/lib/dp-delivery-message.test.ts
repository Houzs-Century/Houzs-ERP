import { afterEach, describe, expect, it, vi } from 'vitest';

import { fakeSb } from './fake-postgrest';
import { sendDeliveryMessageForDocs } from '../routes/delivery-messages';
import {
  findDpTapTargets, markDpSentStatus, overlayDpChatState, parseDpRowKey, recordDpChatTap,
} from './dp-delivery-message';

const DP_A = '11111111-1111-4111-8111-111111111111';
const DP_B = '22222222-2222-4222-8222-222222222222';
const KEY_A = `DP:${DP_A}`;
const KEY_B = `DP:${DP_B}`;
const PHONE = '+60123456789';
type Client = Parameters<typeof recordDpChatTap>[0];

const dpRow = (over: Record<string, unknown> = {}) => ({
  id: DP_A, company_id: 1, dp_no: 'DP-261201-AAA01', job_type: 'DELIVERY', status: 'SCHEDULED',
  party_name: 'Test Customer', contact_name: null, contact_phone: PHONE, state: 'Selangor',
  requested_date: '2026-12-30', delivery_message_status: null, ...over,
});

const tables = (dp: Record<string, unknown>[], log: Record<string, unknown>[] = []) => ({
  dp_orders: dp,
  mfg_sales_orders: [
    { doc_no: 'HC-SO-001', ref: 'HC 1', debtor_name: 'Test Customer', phone: PHONE, branding: 'AKEMI', company_id: 1, customer_delivery_date: '2026-12-30', amended_delivery_date: null, delivery_message_status: null },
  ],
  mfg_sales_orders_with_payment_totals: [] as Record<string, unknown>[],
  app_config: [] as Record<string, unknown>[],
  wa_message_log: log,
});

function ctx(sb: ReturnType<typeof fakeSb>, allowed: number[] = [1, 2]) {
  const store: Record<string, unknown> = {
    supabase: sb, user: { id: 'u1' }, companyId: 1, allowedCompanyIds: allowed,
    companies: [{ id: 1, code: 'HOUZS' }, { id: 2, code: '2990' }],
  };
  return {
    get: (k: string) => store[k],
    env: { PUBLIC_APP_URL: 'https://erp.example.com', CONNECT_WEBHOOK_URL: 'https://chat.example.com', CONNECT_WEBHOOK_KEY: 'k' },
  } as unknown as Parameters<typeof sendDeliveryMessageForDocs>[0];
}

function stubFetch() {
  const posted: Array<{ attributes: Record<string, string> }> = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    posted.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ triggered: ['New Delivery Follow-up'] }), { status: 200 });
  }));
  return posted;
}

afterEach(() => vi.unstubAllGlobals());

describe('parseDpRowKey', () => {
  it('reads a DP board row key and nothing else', () => {
    expect(parseDpRowKey(KEY_A)).toBe(DP_A);
    expect(parseDpRowKey('HC-SO-001')).toBeNull();
    expect(parseDpRowKey('ASSR/2612-001#delivery')).toBeNull();
    expect(parseDpRowKey('DP:not-a-uuid')).toBeNull();
  });
});

describe('sending a DP delivery with no Sales Order', () => {
  it('sends the DP number, customer and date, and logs it under the board row key', async () => {
    const posted = stubFetch();
    const db = tables([dpRow()]);
    const res = await sendDeliveryMessageForDocs(ctx(fakeSb(db)), [KEY_A], 'delivery', {});
    expect(res.skipped).toEqual([]);
    expect(res.sent).toEqual([{ phone: PHONE, docNos: [KEY_A], httpCode: 200 }]);
    expect(posted[0]!.attributes.refs_all).toBe('DP-261201-AAA01');
    expect(posted[0]!.attributes.delivery_date_1).toBe('2026/12/30');
    expect(JSON.stringify(posted[0])).toContain('Test Customer');
    expect(JSON.stringify(posted[0])).not.toContain(DP_A);
    expect(db.wa_message_log.map((r) => r.doc_no)).toEqual([KEY_A]);
  });

  it('sends to a phone that was typed into Contact, with Phone left empty', async () => {
    stubFetch();
    const res = await sendDeliveryMessageForDocs(ctx(fakeSb(tables([dpRow({ contact_name: '+60 12-345 6789', contact_phone: null })]))), [KEY_A], 'delivery', {});
    expect(res.skipped).toEqual([]);
    expect(res.sent[0]!.phone).toBe('+60123456789');
  });

  it('puts one customer\'s Sales Order and DP delivery in one message', async () => {
    const posted = stubFetch();
    const res = await sendDeliveryMessageForDocs(ctx(fakeSb(tables([dpRow()]))), ['HC-SO-001', KEY_A], 'delivery', {});
    expect(posted).toHaveLength(1);
    expect(posted[0]!.attributes.ref_1).toBe('HC-SO-001');
    expect(posted[0]!.attributes.ref_2).toBe('DP-261201-AAA01');
    expect(res.sent[0]!.docNos).toEqual(['HC-SO-001', KEY_A]);
  });

  it.each([
    ['a job that is not a delivery', { job_type: 'SETUP' }, 'delivery', 'dp_not_delivery'],
    ['a cancelled job', { status: 'CANCELLED' }, 'delivery', 'dp_cancelled'],
    ['no DP number yet', { dp_no: null }, 'delivery', 'dp_no_number'],
    ['no date', { requested_date: null }, 'delivery', 'dp_no_date'],
    ['no phone', { contact_phone: null }, 'delivery', 'no_phone'],
    ['a Sales Order only message', {}, 'balance_reminder', 'so_only'],
  ] as const)('sends nothing for %s, and says why', async (_name, over, kind, reason) => {
    const posted = stubFetch();
    const res = await sendDeliveryMessageForDocs(ctx(fakeSb(tables([dpRow(over)]))), [KEY_A], kind, {});
    expect(posted).toHaveLength(0);
    expect(res.skipped).toEqual([{ docNo: KEY_A, reason }]);
  });

  it('never sends a DP order of a company the caller may not see', async () => {
    const posted = stubFetch();
    const res = await sendDeliveryMessageForDocs(ctx(fakeSb(tables([dpRow({ company_id: 2 })])), [1]), [KEY_A], 'delivery', {});
    expect(posted).toHaveLength(0);
    expect(res.skipped).toEqual([{ docNo: KEY_A, reason: 'not_found' }]);
  });
});

describe('markDpSentStatus', () => {
  it('moves the job to its Done status', async () => {
    const db = tables([dpRow(), dpRow({ id: DP_B, delivery_message_status: 'Done Send' })]);
    const before = new Map([[KEY_A, null], [KEY_B, 'Done Send']]);
    expect(await markDpSentStatus(ctx(fakeSb(db)), [KEY_A, KEY_B], 'Done Remind (1)', before)).toEqual([]);
    expect(db.dp_orders.map((r) => r.delivery_message_status)).toEqual(['Done Remind (1)', 'Done Remind (1)']);
  });

  it('keeps a status that changed while the message was going out', async () => {
    const db = tables([dpRow({ delivery_message_status: 'Done Scheduling' })]);
    await markDpSentStatus(ctx(fakeSb(db)), [KEY_A], 'Done Send', new Map([[KEY_A, null]]));
    expect(db.dp_orders[0]!.delivery_message_status).toBe('Done Scheduling');
  });

  it('writes nothing outside the caller\'s companies', async () => {
    const db = tables([dpRow({ company_id: 2 })]);
    await markDpSentStatus(ctx(fakeSb(db), [1]), [KEY_A], 'Done Send', new Map([[KEY_A, null]]));
    expect(db.dp_orders[0]!.delivery_message_status).toBeNull();
  });
});

describe('a customer\'s tap on a DP delivery', () => {
  const tap = (over: Record<string, unknown>) => ({
    companyId: 1, docNo: KEY_A, customerRef: 'DP-261201-AAA01', callbackId: 'cb-1', event: 'confirm',
    phone: PHONE, requestedDate: null, reason: null, note: null, property: null, ...over,
  }) as unknown as Parameters<typeof recordDpChatTap>[1];

  it('finds the job by its DP number, inside the key\'s companies only', async () => {
    const sb = fakeSb(tables([dpRow(), dpRow({ id: DP_B, dp_no: 'DP-261201-BBB01', company_id: 9 })])) as unknown as Client;
    const found = await findDpTapTargets(sb, ['DP-261201-AAA01', 'DP-261201-BBB01'], [1, 2]);
    expect(found).toEqual({ targets: [{ dpNo: 'DP-261201-AAA01', docNo: KEY_A, companyId: 1 }], error: null });
  });

  it('Confirm moves the job to Done Scheduling, once per callback', async () => {
    const db = tables([dpRow({ delivery_message_status: 'Done Send' })]);
    const sb = fakeSb(db) as unknown as Client;
    expect((await recordDpChatTap(sb, tap({}))).so_request).toEqual({ written: true });
    expect(db.dp_orders[0]!.delivery_message_status).toBe('Done Scheduling');
    expect((await recordDpChatTap(sb, tap({}))).duplicate).toBe(true);
    expect(db.wa_message_log).toHaveLength(1);
  });

  it('Amend is kept as a request: the job\'s own date does not move, the board shows the asked date', async () => {
    const db = tables([dpRow({ delivery_message_status: 'Done Send' })]);
    const sb = fakeSb(db) as unknown as Client;
    await recordDpChatTap(sb, tap({ event: 'amend', requestedDate: '2027-01-05', reason: 'Travelling' }));
    expect(db.dp_orders[0]).toMatchObject({ requested_date: '2026-12-30', delivery_message_status: 'Pending Reschedule (D)' });

    const row = { so_doc_no: KEY_A, dp_job_type: 'DELIVERY', delivery_state: 'PENDING_DELIVERY', amend_date_from_customer: null, amend_reason_from_customer: null };
    await overlayDpChatState(sb, [row]);
    expect(row).toMatchObject({ amend_date_from_customer: '2027-01-05', amend_reason_from_customer: 'Travelling' });
  });
});
