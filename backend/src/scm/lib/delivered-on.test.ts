import { describe, expect, it } from 'vitest';
import { deliveredOnBox, dueDayOf, loadDeliveredOnBox, readDeliveredOn } from './delivered-on';
import { fakeSb } from './fake-postgrest';

const TODAY = '2027-01-02';
const dates = (over: Record<string, string | null> = {}) => ({
  do_date: '2026-12-28', customer_delivery_date: '2026-12-29', amended_delivery_date: null, so_amended_delivery_date: null, customer_delivered_date: null, ...over,
});

describe('dueDayOf', () => {
  it('is the latest of the day it was opened, the day promised and the day its order was moved to', () => {
    expect(dueDayOf(dates())).toBe('2026-12-29');
    expect(dueDayOf(dates({ do_date: '2026-12-30' }))).toBe('2026-12-30');
    expect(dueDayOf(dates({ so_amended_delivery_date: '2027-01-05' }))).toBe('2027-01-05');
  });

  it('is its own date once the delivery was moved by itself, whatever its order says', () => {
    expect(dueDayOf(dates({ amended_delivery_date: '2026-12-24', so_amended_delivery_date: '2027-01-05' }))).toBe('2026-12-24');
  });

  it('is unknown with no date at all', () => {
    expect(dueDayOf(dates({ do_date: null, customer_delivery_date: null }))).toBeNull();
  });
});

describe('deliveredOnBox', () => {
  it('opens with today for a delivery due today or later, and empty once its day has passed', () => {
    expect(deliveredOnBox(dates({ customer_delivery_date: TODAY }), null, TODAY).day).toBe(TODAY);
    expect(deliveredOnBox(dates({ customer_delivery_date: '2027-01-09' }), null, TODAY).day).toBe(TODAY);
    expect(deliveredOnBox(dates({ do_date: null, customer_delivery_date: null }), null, TODAY).day).toBe(TODAY);
    expect(deliveredOnBox(dates(), null, TODAY).day).toBeNull();
  });

  it('keeps a day somebody already gave', () => {
    expect(deliveredOnBox(dates({ customer_delivered_date: '2026-12-29' }), null, TODAY).day).toBe('2026-12-29');
  });

  it('takes the delivery order\'s date up to today, with no first day when it is dated ahead', () => {
    expect(deliveredOnBox(dates(), '2026-12-26', TODAY)).toMatchObject({ min: '2026-12-28', max: TODAY, invoiceFrom: '2026-12-26' });
    expect(deliveredOnBox(dates({ do_date: '2027-01-08' }), null, TODAY)).toMatchObject({ day: TODAY, min: null });
  });
});

describe('readDeliveredOn', () => {
  const office = { doDate: '2026-12-28', today: TODAY, ownJobsOnly: false };

  it('takes the day the office gave', () => {
    expect(readDeliveredOn('2026-12-30', office)).toEqual({ ok: true, day: '2026-12-30' });
    expect(readDeliveredOn('2026-12-28', office)).toEqual({ ok: true, day: '2026-12-28' });
    expect(readDeliveredOn(TODAY, office)).toEqual({ ok: true, day: TODAY });
  });

  it('no day sent is no day, for the driver too', () => {
    expect(readDeliveredOn(undefined, office)).toEqual({ ok: true, day: null });
    expect(readDeliveredOn(null, { ...office, ownJobsOnly: true })).toEqual({ ok: true, day: null });
  });

  it('refuses a day to come, a day before the delivery order, and what is no day', () => {
    expect(readDeliveredOn('2027-01-03', office)).toMatchObject({ ok: false, status: 400, reason: 'The day it was delivered cannot be after today.' });
    expect(readDeliveredOn('2026-01-02', office)).toMatchObject({ ok: false, status: 400, reason: 'This delivery order is dated 2026/12/28, so it cannot have been delivered before that.' });
    for (const bad of ['', '2026-12-32', '30/12/2026', 20261230]) expect(readDeliveredOn(bad, office)).toMatchObject({ ok: false, status: 400, reason: 'Pick the day it was delivered.' });
  });

  it('a delivery order dated ahead does not stop today\'s delivery', () => {
    expect(readDeliveredOn(TODAY, { ...office, doDate: '2027-01-08' })).toEqual({ ok: true, day: TODAY });
  });

  it('refuses a day from somebody who only has their own jobs', () => {
    expect(readDeliveredOn('2026-12-30', { ...office, ownJobsOnly: true })).toMatchObject({ ok: false, status: 403, error: 'office_only' });
  });
});

describe('loadDeliveredOnBox', () => {
  const sb = () => fakeSb({
    mfg_sales_orders: [
      { doc_no: 'SO-1', company_id: 1, amended_delivery_date: '2027-01-05' },
      { doc_no: 'SO-2', company_id: 2, amended_delivery_date: '2027-01-05' },
    ],
    acc_company_settings: [
      { company_id: 1, delivery_invoice_flow_enabled: true, delivery_invoice_flow_from: '2026-12-26' },
      { company_id: 2, delivery_invoice_flow_enabled: false, delivery_invoice_flow_from: '2026-12-20' },
    ],
  });

  it('reads its order\'s moved date and its company\'s start day', async () => {
    expect(await loadDeliveredOnBox(sb(), { ...dates(), so_doc_no: 'SO-1', company_id: 1 }, TODAY))
      .toEqual({ ok: true, box: { day: TODAY, min: '2026-12-28', max: TODAY, invoiceFrom: '2026-12-26' } });
  });

  it('another company\'s order of the same number moves nothing, and a flow switched off has no start day', async () => {
    expect(await loadDeliveredOnBox(sb(), { ...dates(), so_doc_no: 'SO-2', company_id: 1 }, TODAY)).toMatchObject({ box: { day: null } });
    expect(await loadDeliveredOnBox(sb(), { ...dates(), so_doc_no: 'SO-2', company_id: 2 }, TODAY)).toMatchObject({ box: { day: TODAY, invoiceFrom: null } });
  });
});
