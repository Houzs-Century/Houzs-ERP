import { describe, expect, it } from 'vitest';
import { dayRoomAskFor, planAcceptDates, suggestDeliveryDates, suggestionReason, type DeliverySuggestion } from './suggest-delivery-date';
import type { DayRoomResponse } from './delivery-day-room';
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
    ], TODAY, null);
    expect([...s.keys()]).toEqual(['OK']);
  });

  it('gives no date while stock is not ready', () => {
    const s = suggestDeliveryDates([pending('A', { is_main_ready: false, sales_exemption_expiry: '2026-12-20' })], TODAY, null);
    expect(s.get('A')).toMatchObject({ date: null, kind: 'stock_not_ready' });
  });
});

describe('suggestDeliveryDates: the anchor date', () => {
  it('aims at the exemption expiry when it is after tomorrow', () => {
    const s = suggestDeliveryDates([pending('A', { sales_exemption_expiry: '2026-12-20' })], TODAY, null);
    expect(s.get('A')).toMatchObject({ date: '2026-12-20', kind: 'on_expiry', expiry: '2026-12-20' });
  });

  it('suggests tomorrow when the expiry has passed', () => {
    const s = suggestDeliveryDates([pending('A', { sales_exemption_expiry: '2026-11-20' })], TODAY, null);
    expect(s.get('A')).toMatchObject({ date: '2026-12-12', kind: 'expiry_passed', daysLate: 21 });
  });

  it('suggests tomorrow when there is no expiry date', () => {
    const s = suggestDeliveryDates([pending('A')], TODAY, null);
    expect(s.get('A')).toMatchObject({ date: '2026-12-12', kind: 'no_expiry' });
  });
});

describe('suggestDeliveryDates: region runs', () => {
  it('joins a same-region run within two days before the expiry', () => {
    const s = suggestDeliveryDates([
      pending('A', { region: 'NORTHERN', sales_exemption_expiry: '2026-12-20' }),
      dated('RUN', '2026-12-19', 'NORTHERN'),
    ], TODAY, null);
    expect(s.get('A')).toMatchObject({ date: '2026-12-19', kind: 'joins_run', regionLoad: 1 });
  });

  it('ignores a run in another region', () => {
    const s = suggestDeliveryDates([
      pending('A', { region: 'NORTHERN', sales_exemption_expiry: '2026-12-20' }),
      dated('RUN', '2026-12-19', 'KL'),
    ], TODAY, null);
    expect(s.get('A')).toMatchObject({ date: '2026-12-20', kind: 'on_expiry' });
  });

  it('counts its own earlier suggestions, most overdue first', () => {
    const s = suggestDeliveryDates([
      pending('LATER', { sales_exemption_expiry: '2026-12-01' }),
      pending('FIRST', { sales_exemption_expiry: '2026-11-01' }),
    ], TODAY, null);
    expect(s.get('FIRST')).toMatchObject({ date: '2026-12-12', kind: 'expiry_passed' });
    expect(s.get('LATER')).toMatchObject({ date: '2026-12-12', kind: 'joins_run', regionLoad: 1 });
  });

  it('gives the same date whether or not delivered rows are loaded (state tabs fetch different rows)', () => {
    const rows = [pending('A', { sales_exemption_expiry: '2026-12-20' }), dated('RUN', '2026-12-18')];
    const delivered = Array.from({ length: 20 }, (_, i) =>
      pending(`D${i}`, { amended_delivery_date: `2026-11-${String(11 + i).padStart(2, '0')}`, delivery_state: 'DELIVERED' }));
    expect(suggestDeliveryDates([...rows, ...delivered], TODAY, null).get('A'))
      .toEqual(suggestDeliveryDates(rows, TODAY, null).get('A'));
  });
});

describe('suggestionReason (the Reason column text)', () => {
  const base: Omit<DeliverySuggestion, 'kind'> = {
    date: '2026-12-12', expiry: null, deliverBy: null, aimFrom: 'expiry', daysLate: null, region: 'KL', regionLoad: 0,
    sets: null, blocked: null, room: null, passedOver: 0, roomChecked: 'no',
  };
  it('says why in a few words', () => {
    expect(suggestionReason({ ...base, date: null, kind: 'stock_not_ready' })).toBe('Stock not ready');
    expect(suggestionReason({ ...base, kind: 'on_expiry', expiry: '2026-12-12' })).toBe('On exemption expiry');
    expect(suggestionReason({ ...base, kind: 'expiry_passed', expiry: '2026-11-20', daysLate: 21 })).toBe('Expiry passed 21d ago: earliest day');
    expect(suggestionReason({ ...base, kind: 'expiry_passed', expiry: '2026-12-11', daysLate: 0 })).toBe('Expiry is today: earliest day');
    expect(suggestionReason({ ...base, kind: 'no_expiry' })).toBe('No expiry date: earliest day');
    expect(suggestionReason({ ...base, kind: 'joins_run', regionLoad: 3, daysLate: 5 })).toBe('Joins 3 KL jobs that day (expiry passed 5d ago)');
    expect(suggestionReason({ ...base, kind: 'joins_run', regionLoad: 1 })).toBe('Joins 1 KL job that day');
  });
  it('names the Deliver Before date when that is what the date came from', () => {
    expect(suggestionReason({ ...base, kind: 'on_expiry', aimFrom: 'deliver_by' })).toBe('On the Deliver Before date');
    expect(suggestionReason({ ...base, kind: 'expiry_passed', aimFrom: 'deliver_by', daysLate: 2 })).toBe('Deliver Before passed 2d ago: earliest day');
  });

  it('says which day was refused and why', () => {
    const refused = (why: NonNullable<DeliverySuggestion['blocked']>['why']) => ({ date: '2026-12-20', why, view: null });
    expect(suggestionReason({ ...base, kind: 'moved', blocked: refused('locked') })).toBe('2026/12/20 is locked: nearest free day');
    expect(suggestionReason({ ...base, kind: 'moved', blocked: refused('full_sets'), daysLate: 3 })).toBe('2026/12/20 has no lorry room: nearest free day (expiry passed 3d ago)');
    expect(suggestionReason({ ...base, kind: 'no_room', date: null, blocked: refused('no_lorry') })).toBe('2026/12/20 has no lorry free, and no free day in the next 30 days');
  });
});

const WH = 'wh-main';
const lorry = (extra: Partial<DayRoomResponse['lorries'][number]> = {}): DayRoomResponse['lorries'][number] =>
  ({ plate: 'TST 1', warehouseIds: [WH], maxSets: 10, maxRevenueSen: null, off: [], ...extra });
const facts = (extra: Partial<DayRoomResponse> = {}): DayRoomResponse =>
  ({ from: '2026-12-12', to: '2027-02-01', sets: {}, lorries: [lorry()], drivers: 1, leave: [], locks: [], ...extra });
const inMain = (doc: string, extra: Partial<PlanningOrder> = {}) => pending(doc, { warehouse_id: WH, local_total_sen: 0, ...extra });

describe('suggestDeliveryDates: lorry room, locked days and leave', () => {
  it('keeps the aim day while the lorry has room, and moves to the nearest earlier day once it is full', () => {
    const booked = inMain('BOOKED', { region: 'NORTHERN', amended_delivery_date: '2026-12-20', delivery_state: 'PENDING_DELIVERY' });
    const order = inMain('A', { sales_exemption_expiry: '2026-12-20' });
    const at = (sets: number) => suggestDeliveryDates([booked, order], TODAY, facts({ sets: { BOOKED: sets, A: 2 } })).get('A');
    expect(at(8)).toMatchObject({ date: '2026-12-20', kind: 'on_expiry', blocked: null, sets: 2, room: { setsUsed: 8, setsCap: 10 } });
    expect(at(9)).toMatchObject({ date: '2026-12-19', kind: 'moved', blocked: { date: '2026-12-20', why: 'full_sets' } });
  });

  it('spreads overdue orders over the next days instead of putting them all on tomorrow', () => {
    const rows = ['A', 'B', 'C'].map((d, i) => inMain(d, { sales_exemption_expiry: `2026-12-0${i + 1}` }));
    const s = suggestDeliveryDates(rows, TODAY, facts({ sets: { A: 6, B: 6, C: 6 } }));
    expect(['A', 'B', 'C'].map((d) => s.get(d)?.date)).toEqual(['2026-12-12', '2026-12-13', '2026-12-14']);
    expect(['A', 'B', 'C'].map((d) => s.get(d)?.passedOver)).toEqual([0, 0, 1]);
  });

  it('counts only days from tomorrow as passed over', () => {
    const lock = (n: number) => ({ date: `2026-12-${n}`, warehouseIds: [WH] });
    const s = suggestDeliveryDates([inMain('A', { sales_exemption_expiry: '2026-12-13' })], TODAY, facts({ locks: [lock(12), lock(13)] }));
    expect(s.get('A')).toMatchObject({ date: '2026-12-14', passedOver: 1 });
  });

  it('skips a day its own warehouse is locked, not one another warehouse is', () => {
    const order = inMain('A', { sales_exemption_expiry: '2026-12-20' });
    const withLock = (warehouseId: string) => suggestDeliveryDates([order], TODAY, facts({ locks: [{ date: '2026-12-20', warehouseIds: [warehouseId] }] })).get('A');
    expect(withLock(WH)).toMatchObject({ date: '2026-12-19', kind: 'moved', blocked: { why: 'locked' } });
    expect(withLock('wh-other')).toMatchObject({ date: '2026-12-20', blocked: null });
  });

  it('does not join a run on a day it cannot use', () => {
    const s = suggestDeliveryDates([
      inMain('A', { sales_exemption_expiry: '2026-12-20' }),
      dated('RUN', '2026-12-19'),
    ], TODAY, facts({ locks: [{ date: '2026-12-19', warehouseIds: [WH] }] }));
    expect(s.get('A')).toMatchObject({ date: '2026-12-20', kind: 'on_expiry' });
  });

  it('a lorry in the workshop or its only driver on leave closes the day', () => {
    const order = inMain('A');
    const off = { from: '2026-12-12', to: '2026-12-13' };
    expect(suggestDeliveryDates([order], TODAY, facts({ lorries: [lorry({ off: [off] })] })).get('A'))
      .toMatchObject({ date: '2026-12-14', kind: 'moved', blocked: { why: 'no_lorry', view: { lorriesOff: ['TST 1'] } } });
    expect(suggestDeliveryDates([order], TODAY, facts({ leave: [{ driverId: 'D1', name: 'Driver One', ...off }] })).get('A'))
      .toMatchObject({ date: '2026-12-14', blocked: { why: 'no_lorry', view: { driversOff: ['Driver One'] } } });
  });

  it('a value limit closes a day the set limit would leave open', () => {
    const booked = inMain('BOOKED', { region: 'NORTHERN', amended_delivery_date: '2026-12-12', delivery_state: 'PENDING_DELIVERY', local_total_sen: 90 });
    const s = suggestDeliveryDates([booked, inMain('A', { local_total_sen: 20 })], TODAY, facts({ lorries: [lorry({ maxRevenueSen: 100 })] }));
    expect(s.get('A')).toMatchObject({ date: '2026-12-13', blocked: { why: 'full_value' } });
  });

  it('an order bigger than a lorry still gets an empty day', () => {
    expect(suggestDeliveryDates([inMain('BIG')], TODAY, facts({ sets: { BIG: 25 } })).get('BIG')).toMatchObject({ date: '2026-12-12' });
  });

  it('an order on two rows of one day takes its room once', () => {
    const balance = inMain('BIG', { row_key: 'BIG#BALANCE', region: 'NORTHERN' });
    const onDo = inMain('BIG', { row_key: 'BIG', region: 'NORTHERN', amended_delivery_date: '2026-12-12', delivery_state: 'PENDING_DELIVERY' });
    expect(suggestDeliveryDates([onDo, balance], TODAY, facts({ sets: { BIG: 6 } })).get('BIG#BALANCE')).toMatchObject({ date: '2026-12-12' });
    const half = (n: string) => inMain('SPLIT', { row_key: `SPLIT#${n}`, region: 'NORTHERN', amended_delivery_date: '2026-12-12', delivery_state: 'PENDING_DELIVERY' });
    expect(suggestDeliveryDates([half('1'), half('2'), inMain('A')], TODAY, facts({ sets: { SPLIT: 5, A: 5 } })).get('A')).toMatchObject({ date: '2026-12-12' });
  });

  it('a warehouse no own lorry serves is dated without a room check, and says so', () => {
    expect(suggestDeliveryDates([inMain('A', { warehouse_id: 'wh-penang' })], TODAY, facts()).get('A')).toMatchObject({ date: '2026-12-12', roomChecked: 'transporter', room: null });
    expect(suggestDeliveryDates([inMain('A')], TODAY, null).get('A')).toMatchObject({ date: '2026-12-12', roomChecked: 'no' });
  });

  it('gives no date when nothing is free for 30 days', () => {
    const s = suggestDeliveryDates([inMain('A')], TODAY, facts({ lorries: [lorry({ off: [{ from: '2026-12-12', to: '2027-02-01' }] })] }));
    expect(s.get('A')).toMatchObject({ date: null, kind: 'no_room' });
  });
});

describe('suggestDeliveryDates: Deliver Before', () => {
  it('is the aim when it is sooner than the expiry, and is ignored when it is later', () => {
    const at = (by: string) => suggestDeliveryDates([pending('A', { sales_exemption_expiry: '2026-12-20', customer_deliver_by_date: by })], TODAY, null).get('A');
    expect(at('2026-12-16')).toMatchObject({ date: '2026-12-16', aimFrom: 'deliver_by' });
    expect(at('2026-12-28')).toMatchObject({ date: '2026-12-20', aimFrom: 'expiry' });
  });
});

describe('dayRoomAskFor: what the room read is asked for', () => {
  it('asks for ready orders waiting for a date and orders dated from tomorrow, 30 days past the last aim', () => {
    expect(dayRoomAskFor([
      pending('A', { sales_exemption_expiry: '2026-12-20' }),
      pending('NO_STOCK', { is_main_ready: false }),
      dated('RUN', '2026-12-14'), dated('OLD', '2026-12-10'),
    ], TODAY)).toEqual({ soDocNos: ['A', 'RUN'], from: '2026-12-12', to: '2027-01-19' });
  });
  it('asks nothing when no order waits for a date', () => {
    expect(dayRoomAskFor([dated('RUN', '2026-12-14')], TODAY)).toBeNull();
  });
});

describe('planAcceptDates', () => {
  it('saves each ticked row on its own target and counts the ticked rows with no date', () => {
    const rows = [pending('A'), pending('SPLIT', { row_key: 'SPLIT#1', split_part: 'do', row_do_id: 'do-1' }), pending('NO_STOCK', { is_main_ready: false }), dated('RUN', '2026-12-12')];
    expect(planAcceptDates(rows, suggestDeliveryDates(rows, TODAY, null))).toEqual({
      saves: [
        { docNo: 'A', date: '2026-12-12', target: { type: 'so', id: 'A' } },
        { docNo: 'SPLIT', date: '2026-12-12', target: { type: 'do', id: 'do-1' } },
      ],
      noDate: 2,
    });
  });
});
