import { describe, it, expect } from 'vitest';

import { fakeSb, POSTAGE_ON, type Row } from './fake-postgrest';
import {
  findDeliverySiblings,
  expandWithSiblings,
  isSendableDeliverySibling,
  type DeliverySiblingRow,
} from './co-delivery-siblings';

// Chew's real sighting (owner 2026-12-03): one phone, one company, both orders
// on 2026-12-08 (customer 12-07 amended to 12-08). Only the bedframe was ever
// messaged; the sofa was silently left out.
const PHONE = '+60123456789';

const so = (over: Row): Row => ({
  doc_no: 'HC-SO-X',
  phone: PHONE,
  company_id: 1,
  debtor_name: 'Chew',
  branding: '',
  ref: '',
  status: 'READY_TO_SHIP',
  customer_delivery_date: '2026-12-07',
  amended_delivery_date: '2026-12-08',
  delivery_message_status: 'To Send Delivery Date',
  ...over,
});

function ctx(sb: ReturnType<typeof fakeSb>) {
  const store: Record<string, unknown> = {
    supabase: sb,
    user: { id: 'u1' },
    companyId: 1,
    allowedCompanyIds: [1, 2],
  };
  return { get: (k: string) => store[k], env: {} } as unknown as Parameters<typeof findDeliverySiblings>[0];
}

async function siblingsFor(rows: Row[], selected: string[]): Promise<DeliverySiblingRow[]> {
  const res = await findDeliverySiblings(ctx(fakeSb({ mfg_sales_orders: rows })), selected, new Map());
  expect(res.readError).toBeUndefined();
  return res.siblings;
}

describe('findDeliverySiblings', () => {
  it('finds the customer\'s other same-day, not-yet-sent order (the Chew sofa)', async () => {
    const rows = [
      so({ doc_no: 'HC-SO-BED', branding: 'BEDFRAME' }),
      so({ doc_no: 'HC-SO-SOFA', branding: 'ZANOTTI' }),
    ];
    const siblings = await siblingsFor(rows, ['HC-SO-BED']);
    expect(siblings.map((s) => s.so_doc_no)).toEqual(['HC-SO-SOFA']);
    expect(siblings[0]!.effective_date).toBe('2026-12-08');
    expect(siblings[0]!.branding).toBe('ZANOTTI');
  });

  it('matches on the EFFECTIVE date — amended on one order, plain customer date on the other', async () => {
    const rows = [
      so({ doc_no: 'HC-SO-BED', customer_delivery_date: '2026-12-07', amended_delivery_date: '2026-12-08' }),
      so({ doc_no: 'HC-SO-SOFA', customer_delivery_date: '2026-12-08', amended_delivery_date: null }),
    ];
    const siblings = await siblingsFor(rows, ['HC-SO-BED']);
    expect(siblings.map((s) => s.so_doc_no)).toEqual(['HC-SO-SOFA']);
  });

  it('never bundles across companies — a 2990 order is not a HOUZS sibling', async () => {
    const rows = [
      so({ doc_no: 'HC-SO-BED', company_id: 1 }),
      so({ doc_no: '2990-SO-SOFA', company_id: 2 }),
    ];
    expect(await siblingsFor(rows, ['HC-SO-BED'])).toEqual([]);
  });

  it('never bundles across delivery dates', async () => {
    const rows = [
      so({ doc_no: 'HC-SO-BED', amended_delivery_date: '2026-12-08' }),
      so({ doc_no: 'HC-SO-SOFA', amended_delivery_date: '2026-12-09' }),
    ];
    expect(await siblingsFor(rows, ['HC-SO-BED'])).toEqual([]);
  });

  it('leaves out a sibling already past the delivery opener (would re-open its conversation)', async () => {
    for (const status of ['Done Send', 'Done Scheduling', 'Pending Reschedule (D)', 'Done Amend', 'Done Driver Information']) {
      const rows = [
        so({ doc_no: 'HC-SO-BED' }),
        so({ doc_no: 'HC-SO-SOFA', delivery_message_status: status }),
      ];
      expect(await siblingsFor(rows, ['HC-SO-BED'])).toEqual([]);
    }
  });

  it('includes a sibling still waiting to send (blank / To Send / Not Sent)', async () => {
    for (const status of [null, '', 'To Send Delivery Date', 'Not Sent (D)']) {
      const rows = [
        so({ doc_no: 'HC-SO-BED' }),
        so({ doc_no: 'HC-SO-SOFA', delivery_message_status: status }),
      ];
      expect((await siblingsFor(rows, ['HC-SO-BED'])).map((s) => s.so_doc_no)).toEqual(['HC-SO-SOFA']);
    }
  });

  it.each<[string, Row[], string[], boolean?]>([
    ['is on a lorry DO that has not arrived', [{ status: 'DRAFT', delivery_type: 'LORRY' }], ['HC-SO-PILLOW']],
    ['is on a lorry DO while postage by SPX is off', [{ status: 'DRAFT', delivery_type: 'LORRY' }], [], true],
    ['goes by courier', [{ status: 'DRAFT', delivery_type: 'POSTAGE' }], []],
    ['had its lorry DO delivered already', [{ status: 'DELIVERED', delivery_type: null }], []],
    ['has no DO', [], []],
  ])('an order marked To Send Postage that %s', async (_name, dos, want, off) => {
    const tables = {
      app_config: off ? [] : [POSTAGE_ON],
      mfg_sales_orders: [so({ doc_no: 'HC-SO-BED' }), so({ doc_no: 'HC-SO-PILLOW', delivery_message_status: 'To Send Postage' })],
      delivery_orders: dos.map((d, i) => ({ id: `d${i}`, company_id: 1, so_doc_no: 'HC-SO-PILLOW', ...d })),
    };
    const res = await findDeliverySiblings(ctx(fakeSb(tables)), ['HC-SO-BED'], new Map());
    expect(res.siblings.map((s) => s.so_doc_no)).toEqual(want);
  });

  it('skips a candidate with no phone, and a draft / cancelled order', async () => {
    const rows = [
      so({ doc_no: 'HC-SO-BED' }),
      so({ doc_no: 'HC-SO-NOPHONE', phone: null }),
      so({ doc_no: 'HC-SO-DRAFT', status: 'DRAFT' }),
      so({ doc_no: 'HC-SO-CANCELLED', status: 'CANCELLED' }),
    ];
    expect(await siblingsFor(rows, ['HC-SO-BED'])).toEqual([]);
  });

  it('does not return an order that is itself in the selection', async () => {
    const rows = [
      so({ doc_no: 'HC-SO-BED' }),
      so({ doc_no: 'HC-SO-SOFA' }),
    ];
    expect(await siblingsFor(rows, ['HC-SO-BED', 'HC-SO-SOFA'])).toEqual([]);
  });

  it('matches two stored phone spellings of the same number (E.164 vs local 0-prefix)', async () => {
    const rows = [
      so({ doc_no: 'HC-SO-BED', phone: '+60123456789' }),
      so({ doc_no: 'HC-SO-SOFA', phone: '0123456789' }),
    ];
    expect((await siblingsFor(rows, ['HC-SO-BED'])).map((s) => s.so_doc_no)).toEqual(['HC-SO-SOFA']);
  });

  it('returns nothing for an empty selection', async () => {
    expect(await siblingsFor([so({ doc_no: 'HC-SO-BED' })], [])).toEqual([]);
  });
});

describe('expandWithSiblings', () => {
  const sib = (doc: string): DeliverySiblingRow => ({
    so_doc_no: doc, phone: PHONE, debtor_name: 'Chew', branding: '', ref: '',
    company_id: 1, effective_date: '2026-12-08', delivery_message_status: 'To Send Delivery Date',
  });

  it('folds siblings into the doc list and reports them as auto-included', () => {
    const out = expandWithSiblings(['HC-SO-BED'], [sib('HC-SO-SOFA')], []);
    expect(out.docNos).toEqual(['HC-SO-BED', 'HC-SO-SOFA']);
    expect(out.autoIncluded).toEqual([{ docNo: 'HC-SO-SOFA', phone: PHONE }]);
  });

  it('honours the operator opt-out — an excluded sibling is left out and not reported', () => {
    const out = expandWithSiblings(['HC-SO-BED'], [sib('HC-SO-SOFA')], ['HC-SO-SOFA']);
    expect(out.docNos).toEqual(['HC-SO-BED']);
    expect(out.autoIncluded).toEqual([]);
  });
});

describe('isSendableDeliverySibling', () => {
  it('is true only for the pre-opener states', () => {
    expect(isSendableDeliverySibling(null)).toBe(true);
    expect(isSendableDeliverySibling('')).toBe(true);
    expect(isSendableDeliverySibling('To Send Delivery Date')).toBe(true);
    expect(isSendableDeliverySibling('Not Sent (D)')).toBe(true);
    expect(isSendableDeliverySibling('Done Send')).toBe(false);
    expect(isSendableDeliverySibling('Done Scheduling')).toBe(false);
    expect(isSendableDeliverySibling('Pending Reschedule (D)')).toBe(false);
  });
});
