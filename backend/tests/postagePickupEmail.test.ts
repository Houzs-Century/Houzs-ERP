import { beforeEach, expect, test, vi } from 'vitest';
import type { Env } from '../src/scm/env';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';

const sent = vi.hoisted(() => vi.fn());
vi.mock('../src/services/email', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isChannelEnabled: async () => true, sendEmail: sent }));
vi.mock('../src/services/branding', () => ({ getBrandingForCompany: async () => ({ companyName: 'Houzs Century' }) }));

const { maybeSendDeliveryOrderEmail } = await import('../src/scm/lib/do-email');

const row = (extra: Row): Row => ({
  id: 'do-1', company_id: 1, do_number: 'DO-1', email: 'cust@example.com', debtor_name: 'Tan', do_email_sent_at: null, address1: '12 Jalan Satu', address2: null, city: 'Shah Alam', postcode: '40000', state: 'Selangor',
  customer_delivery_date: '2026-12-20', expected_delivery_at: null, driver_name: 'Ali', vehicle: 'WXY 1', delivery_type: 'POSTAGE', courier_code: 'SPX', courier_tracking_no: 'MY123', ...extra,
});
const send = (r: Row, missing: Record<string, string[]> = {}) => maybeSendDeliveryOrderEmail(fakeSb({ delivery_orders: [r] }, missing, [], [], null) as unknown as Parameters<typeof maybeSendDeliveryOrderEmail>[0], {} as Env, 'do-1');
const html = () => (sent.mock.calls[0]![1] as { html: string }).html;

beforeEach(() => { sent.mockReset().mockResolvedValue({ status: 'sent' }); });

test('a parcel: courier and tracking number, no schedule, driver or lorry, sent once', async () => {
  const r = row({});
  await send(r);
  await send(r);
  expect(sent).toHaveBeenCalledTimes(1);
  for (const words of ['SPX Express', 'MY123', 'The courier has collected your parcel']) expect(html()).toContain(words);
  for (const words of ['Scheduled', 'Driver', 'Lorry', 'as scheduled above']) expect(html()).not.toContain(words);
});

test('a lorry DO keeps its words, and is sent on a database without the courier columns', async () => {
  await send(row({ delivery_type: 'LORRY' }), { delivery_orders: ['courier_code', 'courier_tracking_no'] });
  for (const words of ['Scheduled', 'Ali', 'WXY 1', 'as scheduled above']) expect(html()).toContain(words);
  expect(html()).not.toContain('Tracking Number');
});

test('a parcel whose courier cannot be read: the email still goes, without a tracking number, and the log says so', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  await send(row({ courier_code: undefined, courier_tracking_no: undefined }), { delivery_orders: ['courier_code', 'courier_tracking_no'] });
  expect(html()).toContain('The courier has collected your parcel');
  expect(html()).not.toContain('Tracking Number');
  expect(log).toHaveBeenCalledWith(expect.stringContaining('DO-1: courier not read'), expect.anything());
  log.mockRestore();
});

test.each<[string, object, number]>([
  ['the outbox retries it: asked again, no second copy', { status: 'error', reason: 'resend 500', outboxId: 'o-1', retrying: true }, 1],
  ['nobody retries it: asked again, it is sent', { status: 'error', reason: 'resend 500', outboxId: 'o-1', retrying: false }, 2],
])('the first send fails and %s', async (_n, failed, calls) => {
  const r = row({});
  sent.mockResolvedValueOnce(failed);
  await send(r);
  await send(r);
  expect(sent).toHaveBeenCalledTimes(calls);
  expect(r.do_email_sent_at).not.toBeNull();
});
