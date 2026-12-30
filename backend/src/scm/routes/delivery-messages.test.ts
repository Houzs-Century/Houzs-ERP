import { describe, it, expect, vi, afterEach } from 'vitest';

import { fakeSb } from '../lib/fake-postgrest';
import { CONNECT_COMPANY_PROFILE_KEY } from '../../services/connect';
import { sendDeliveryMessageForDocs } from './delivery-messages';

const PROFILES = JSON.stringify({
  '1': { signature: 'Houzs Century', bankBlock: 'HC bank\nAcc: 111', disposalBlock: 'HC disposal' },
  '2': { signature: "2990's Home", bankBlock: '2990 bank\nAcc: 222', disposalBlock: '2990 disposal' },
});

const COMPANIES = [{ id: 1, code: 'HOUZS' }, { id: 2, code: '2990' }];

const ENV = {
  PUBLIC_APP_URL: 'https://erp.houzscentury.com',
  CONNECT_WEBHOOK_URL: 'https://chat.houzscentury.com',
  CONNECT_WEBHOOK_KEY: 'k',
};

function ctx(sb: ReturnType<typeof fakeSb>, activeCompanyId: number, houzsUser?: { id: number; email?: string }) {
  const store: Record<string, unknown> = {
    supabase: sb,
    user: { id: 'u1' },
    houzsUser,
    companyId: activeCompanyId,
    allowedCompanyIds: [1, 2],
    companies: COMPANIES,
  };
  return { get: (k: string) => store[k], env: ENV } as unknown as Parameters<typeof sendDeliveryMessageForDocs>[0];
}

function tables() {
  return {
    mfg_sales_orders: [
      { doc_no: 'HC-SO-001', ref: 'HC 11001', debtor_name: 'Wong', phone: '+60123456789', branding: 'AKEMI', company_id: 1, customer_delivery_date: '2026-10-05', amended_delivery_date: null },
      { doc_no: '2990-SO-001', ref: 'HM 22001', debtor_name: 'Wong', phone: '+60123456789', branding: 'AKEMI', company_id: 2, customer_delivery_date: '2026-10-05', amended_delivery_date: null },
    ],
    mfg_sales_orders_with_payment_totals: [
      { doc_no: 'HC-SO-001', balance_sen_live: 0, local_total_sen: 150000 },
      { doc_no: '2990-SO-001', balance_sen_live: 0, local_total_sen: 200000 },
    ],
    app_config: [{ key: CONNECT_COMPANY_PROFILE_KEY, value: PROFILES }],
    wa_message_log: [] as Record<string, unknown>[],
  };
}

describe('sendDeliveryMessageForDocs — company routing', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubFetch(): Array<{ attributes: Record<string, string> }> {
    const posted: Array<{ attributes: Record<string, string> }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      posted.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ triggered: ['New Delivery Follow-up'] }), { status: 200 });
    }));
    return posted;
  }

  it('resolves company_code + profile from the ORDER company — a 2990 order sent by HOUZS staff gets 2990s account', async () => {
    const posted = stubFetch();
    const res = await sendDeliveryMessageForDocs(ctx(fakeSb(tables()), 1), ['HC-SO-001', '2990-SO-001'], 'delivery', {});

    expect(res.sent).toHaveLength(2);
    expect(res.skipped).toHaveLength(0);
    expect(posted).toHaveLength(2);

    const byCode = new Map(posted.map((p) => [p.attributes.company_code, p]));
    const houzs = byCode.get('HOUZS');
    const h2990 = byCode.get('2990');
    expect(houzs).toBeDefined();
    expect(h2990).toBeDefined();

    expect(h2990!.attributes.company_code).toBe('2990');
    expect(h2990!.attributes.company_signature).toBe("2990's Home");
    expect(h2990!.attributes.bank_block).toBe('2990 bank\nAcc: 222');
    expect(h2990!.attributes.bank_block).not.toContain('HC bank');
    expect(h2990!.attributes.refs_all).toBe('2990-SO-001');

    expect(houzs!.attributes.company_code).toBe('HOUZS');
    expect(houzs!.attributes.bank_block).toBe('HC bank\nAcc: 111');
    expect(houzs!.attributes.refs_all).toBe('HC-SO-001');
  });

  it('is unchanged for a single-company phone — one message, the order company', async () => {
    const posted = stubFetch();
    const res = await sendDeliveryMessageForDocs(ctx(fakeSb(tables()), 1), ['HC-SO-001'], 'delivery', {});
    expect(res.sent).toHaveLength(1);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.attributes.company_code).toBe('HOUZS');
  });

  // HC-0232: Connect alerts whoever pressed Send when WhatsApp does not deliver.
  it('carries the sender email as sent_by_email, and omits it when unknown', async () => {
    const posted = stubFetch();
    await sendDeliveryMessageForDocs(ctx(fakeSb(tables()), 1, { id: 7, email: 'syu.houzs@gmail.com' }), ['HC-SO-001'], 'delivery', {});
    await sendDeliveryMessageForDocs(ctx(fakeSb(tables()), 1), ['HC-SO-001'], 'delivery', {});
    expect(posted[0]!.attributes.sent_by_email).toBe('syu.houzs@gmail.com');
    expect(posted[1]!.attributes).not.toHaveProperty('sent_by_email');
  });

  it('blanks service_job on an SO send so a stale Service Arrangement value cannot mis-route it', async () => {
    const posted = stubFetch();
    await sendDeliveryMessageForDocs(ctx(fakeSb(tables()), 1), ['HC-SO-001'], 'reminder_1', {});
    expect(posted[0]!.attributes.service_job).toBe('');
  });
});

describe('sendDeliveryMessageForDocs — a send whose log row did not land', () => {
  afterEach(() => vi.unstubAllGlobals());

  function logRefusingSb() {
    const base = fakeSb(tables());
    return {
      ...base,
      from(t: string) {
        const q = base.from(t);
        if (t === 'wa_message_log') {
          (q as { insert: unknown }).insert = () => Promise.resolve({ data: null, error: { message: 'permission denied for table wa_message_log' } });
        }
        return q;
      },
    } as unknown as ReturnType<typeof fakeSb>;
  }

  it('still reports the message as sent, and names it in notLogged', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await sendDeliveryMessageForDocs(ctx(logRefusingSb(), 1), ['HC-SO-001'], 'delivery', {});
    warn.mockRestore();
    expect(res.sent).toHaveLength(1);
    expect(res.notLogged).toEqual([
      { phone: '+60123456789', docNos: ['HC-SO-001'], sent: true, reason: 'permission denied for table wa_message_log' },
    ]);
  });

  it('is empty when the log row lands', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const res = await sendDeliveryMessageForDocs(ctx(fakeSb(tables()), 1), ['HC-SO-001'], 'delivery', {});
    expect(res.notLogged).toEqual([]);
  });
});

describe('the tracking page link in Driver Info', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  const DRIVER = { driverInfo: { driverName: 'Ali', driverContact: '019', driverIc: '', carPlate: 'WXY 1', deliveryTime: '10am' } };
  const CODE = 'q3J8vN2xT0aBcD4eFgH5iw';

  async function send(tms: ((init: RequestInit) => Response | Promise<Response>) | null, kind: 'driver_info' | 'delivery' = 'driver_info', more: Record<string, unknown>[] = []) {
    const posted: Array<{ attributes: Record<string, string> }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      posted.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ triggered: ['Driver Info'] }), { status: 200 });
    }));
    const asked = vi.fn(async (_url: string, init: RequestInit) => tms!(init));
    const all = tables();
    all.mfg_sales_orders.push(...(more as typeof all.mfg_sales_orders));
    const c = ctx(fakeSb(all), 1);
    Object.assign(c, { env: { ...ENV, ...(tms ? { TMS: { fetch: asked }, ERP_SERVICE_TOKEN: 'k' } : {}) } });
    const res = await sendDeliveryMessageForDocs(c, ['HC-SO-001', ...more.map((r) => String(r.doc_no))], kind, DRIVER);
    return { res, asked, links: posted.map((p) => p.attributes.tracking_link) };
  }
  const gives: (init: RequestInit) => Response = (init) => {
    const { soNumber } = JSON.parse(String(init.body)) as { soNumber: string };
    return Response.json({ soNumber, code: soNumber === 'HC-SO-001' ? CODE : `${CODE}2` });
  };

  it("is the SO's own page, asked from the TMS with the order's company", async () => {
    const { links, asked } = await send(gives);
    expect(links).toEqual([`https://erp.houzscentury.com/portal/order/${CODE}`]);
    const [url, init] = asked.mock.calls[0]!;
    expect(url).toBe('http://tms.internal/internal/erp/tracking-links');
    expect(init).toMatchObject({ method: 'POST', body: '{"soNumber":"HC-SO-001"}', headers: { Authorization: 'Bearer k', 'X-Company-Id': '1' } });
  });

  it('one message for two SOs names the SO before each link', async () => {
    const { links } = await send(gives, 'driver_info', [{ ...tables().mfg_sales_orders[0]!, doc_no: 'HC-SO-002' }]);
    expect(links).toEqual([`HC-SO-001: https://erp.houzscentury.com/portal/order/${CODE} | HC-SO-002: https://erp.houzscentury.com/portal/order/${CODE}2`]);
  });

  it.each<[string, ((init: RequestInit) => Response) | null]>([
    ['is not set up', null],
    ['is down', () => { throw new Error('down'); }],
    ['refuses the company', () => Response.json({ error: 'invalid_query' }, { status: 400 })],
    ['answers without a code', () => Response.json({})],
  ])('Driver Info still goes out, with a blank link, when the TMS %s', async (_name, tms) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { res, links } = await send(tms);
    expect(res.sent).toHaveLength(1);
    expect(links).toEqual(['']);
  });

  it('no other message asks for a link', async () => {
    const { asked, links } = await send(gives, 'delivery');
    expect(asked).not.toHaveBeenCalled();
    expect(links).toEqual([undefined]);
  });
});
