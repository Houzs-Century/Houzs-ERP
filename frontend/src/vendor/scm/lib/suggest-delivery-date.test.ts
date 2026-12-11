import { describe, expect, it } from 'vitest';
import { suggestDeliveryDates, suggestionReason } from './suggest-delivery-date';
import type { PlanningOrder } from './delivery-planning-queries';

const TODAY = '2026-12-11';

const pending = (doc: string, extra: Partial<PlanningOrder> = {}) =>
  ({
    row_type: 'so', so_doc_no: doc, region: 'KL', delivery_state: 'PENDING_SCHEDULE',
    delivery_message_status: null, amended_delivery_date: null, is_main_ready: true,
    sales_exemption_expiry: null, ac_sales_exemption_expiry: null, customer_delivery_date: null,
    ...extra,
  }) as unknown as PlanningOrder;

const dated = (doc: string, day: string, region = 'KL') =>
  pending(doc, { region, amended_delivery_date: day, delivery_state: 'PENDING_DELIVERY' });

describe('suggestDeliveryDates: which rows get a hint', () => {
  it('skips rows with a message status, a delivery date, or not an SO delivery', () => {
    const s = suggestDeliveryDates([
      pending('MSG', { delivery_message_status: 'Pending customer reply' }),
      pending('DATED', { amended_delivery_date: '2026-12-15' }),
      pending('ASSR', { row_type: 'assr' }),
      pending('OTHER_TAB', { delivery_state: 'PENDING_DELIVERY' }),
      pending('OK'),
    ], TODAY);
    expect([...s.keys()]).toEqual(['OK']);
  });

  it('gives no date while stock is not ready', () => {
    const s = suggestDeliveryDates([pending('A', { is_main_ready: false, sales_exemption_expiry: '2026-12-20' })], TODAY);
    expect(s.get('A')).toMatchObject({ date: null, kind: 'stock_not_ready' });
  });
});

describe('suggestDeliveryDates: the anchor date', () => {
  it('aims at the exemption expiry when it is after tomorrow', () => {
    const s = suggestDeliveryDates([pending('A', { sales_exemption_expiry: '2026-12-20' })], TODAY);
    expect(s.get('A')).toMatchObject({ date: '2026-12-20', kind: 'on_expiry', expiry: '2026-12-20' });
  });

  it('suggests tomorrow when the expiry has passed', () => {
    const s = suggestDeliveryDates([pending('A', { sales_exemption_expiry: '2026-11-20' })], TODAY);
    expect(s.get('A')).toMatchObject({ date: '2026-12-12', kind: 'expiry_passed', daysLate: 21 });
  });

  it('suggests tomorrow when there is no expiry date', () => {
    const s = suggestDeliveryDates([pending('A')], TODAY);
    expect(s.get('A')).toMatchObject({ date: '2026-12-12', kind: 'no_expiry' });
  });
});

describe('suggestDeliveryDates: region runs and capacity', () => {
  const history = (region: string, perDay: number, days: number) =>
    Array.from({ length: days }, (_, d) => Array.from({ length: perDay }, (_, i) =>
      dated(`H-${region}-${d}-${i}`, `2026-11-${String(15 + d).padStart(2, '0')}`, region))).flat();

  it('joins a same-region run within two days before the expiry', () => {
    const s = suggestDeliveryDates([
      pending('A', { region: 'NORTHERN', sales_exemption_expiry: '2026-12-20' }),
      dated('RUN', '2026-12-19', 'NORTHERN'),
    ], TODAY);
    expect(s.get('A')).toMatchObject({ date: '2026-12-19', kind: 'joins_run', regionLoad: 1 });
  });

  it('moves past a full day: cap is the 30-day 75th percentile of the region', () => {
    const full = Array.from({ length: 4 }, (_, i) => dated(`F${i}`, '2026-12-12'));
    const s = suggestDeliveryDates([pending('A', { sales_exemption_expiry: '2026-11-01' }), ...history('KL', 4, 6), ...full], TODAY);
    expect(s.get('A')).toMatchObject({ date: '2026-12-13', kind: 'day_full', regionCap: 4, fullDay: '2026-12-12' });
  });

  it('counts its own earlier suggestions, most overdue first', () => {
    const s = suggestDeliveryDates([
      pending('LATER', { sales_exemption_expiry: '2026-12-01' }),
      pending('FIRST', { sales_exemption_expiry: '2026-11-01' }),
      ...history('KL', 1, 6),
    ], TODAY);
    expect(s.get('FIRST')?.date).toBe('2026-12-12');
    expect(s.get('LATER')?.date).toBe('2026-12-13');
  });

  it('applies no cap with under five days of history', () => {
    const s = suggestDeliveryDates([
      pending('A'), pending('B'), ...history('KL', 1, 4),
    ], TODAY);
    expect(s.get('A')?.date).toBe('2026-12-12');
    expect(s.get('B')?.date).toBe('2026-12-12');
    expect(s.get('A')?.regionCap).toBeNull();
  });
});

describe('suggestionReason (the Reason column text)', () => {
  const base = { date: '2026-12-12', expiry: null, daysLate: null, region: 'KL', regionLoad: 0, regionCap: null, capDays: 0, fullDay: null };
  it('says why in a few words', () => {
    expect(suggestionReason({ ...base, date: null, kind: 'stock_not_ready' })).toBe('Stock not ready');
    expect(suggestionReason({ ...base, kind: 'on_expiry', expiry: '2026-12-12' })).toBe('On exemption expiry');
    expect(suggestionReason({ ...base, kind: 'expiry_passed', expiry: '2026-11-20', daysLate: 21 })).toBe('Expiry passed 21d ago: earliest day');
    expect(suggestionReason({ ...base, kind: 'expiry_passed', expiry: '2026-12-11', daysLate: 0 })).toBe('Expiry is today: earliest day');
    expect(suggestionReason({ ...base, kind: 'no_expiry' })).toBe('No expiry date: earliest day');
    expect(suggestionReason({ ...base, kind: 'joins_run', regionLoad: 3, daysLate: 5 })).toBe('Joins 3 KL orders that day (expiry passed 5d ago)');
    expect(suggestionReason({ ...base, kind: 'joins_run', regionLoad: 1 })).toBe('Joins 1 KL order that day');
    expect(suggestionReason({ ...base, kind: 'day_full', fullDay: '2026-12-12', regionCap: 15 })).toBe('KL full on 2026/12/12: next free day');
  });
});
