import { describe, expect, it } from 'vitest';
import {
  doReadyDay, flowActiveOn, flowSwitchedOn, orderReadyToInvoice, planOrderInvoice,
  type DoForInvoice, type SoLineForInvoice,
} from './delivery-invoice-flow';

const ON = { enabled: true, fromDate: '2026-12-10' };

const doRow = (over: Partial<DoForInvoice> = {}): DoForInvoice => ({
  id: 'do-1', status: 'DELIVERED', photoCount: 2, deliveredDay: '2026-12-12',
  openHold: false, settledBy: null, settledDay: null, invoiced: false, ...over,
});

const line = (id: string, totalSen: number, qty = 1, cancelled = false): SoLineForInvoice => ({ id, qty, totalSen, cancelled });

describe('the switch', () => {
  it('is off until it is enabled with a start date, and counts from that day', () => {
    expect(flowActiveOn(null, '2026-12-12')).toBe(false);
    expect(flowActiveOn({ enabled: false, fromDate: '2026-12-10' }, '2026-12-12')).toBe(false);
    expect(flowActiveOn({ enabled: true, fromDate: null }, '2026-12-12')).toBe(false);
    expect(flowActiveOn(ON, '2026-12-09')).toBe(false);
    expect(flowActiveOn(ON, '2026-12-10')).toBe(true);
    expect(flowSwitchedOn({ enabled: true, fromDate: null })).toBe(false);
    expect(flowSwitchedOn(ON)).toBe(true);
  });
});

describe('when one delivery counts toward the invoice', () => {
  it('needs the goods delivered and at least one photo', () => {
    expect(doReadyDay(doRow())).toBe('2026-12-12');
    expect(doReadyDay(doRow({ status: 'DISPATCHED' }))).toBeNull();
    expect(doReadyDay(doRow({ status: 'LOADED' }))).toBeNull();
    expect(doReadyDay(doRow({ photoCount: 0 }))).toBeNull();
  });

  it('never counts while a Problem holds it', () => {
    expect(doReadyDay(doRow({ openHold: true }))).toBeNull();
  });

  it('counts without a photo once Operation counted it delivered', () => {
    expect(doReadyDay(doRow({ photoCount: 0, settledBy: 'counted', settledDay: '2026-12-14' }))).toBe('2026-12-12');
  });

  it('counts from the close day when its service case was closed', () => {
    expect(doReadyDay(doRow({ photoCount: 0, settledBy: 'case_closed', settledDay: '2026-12-30' }))).toBe('2026-12-30');
  });
});

describe('the whole order is delivered', () => {
  const lines = [line('a', 300000), line('gift', 0)];
  it('does not wait for a free line', () => {
    expect(orderReadyToInvoice(lines, [{ doId: 'do-1', soItemId: 'a', qty: 1 }], [], new Set(['do-1']))).toBe(true);
  });

  it('waits for every priced line, counting only deliveries that count', () => {
    const two = [line('a', 300000), line('b', 120000)];
    const doLines = [{ doId: 'do-1', soItemId: 'a', qty: 1 }, { doId: 'do-2', soItemId: 'b', qty: 1 }];
    expect(orderReadyToInvoice(two, doLines, [], new Set(['do-1']))).toBe(false);
    expect(orderReadyToInvoice(two, doLines, [], new Set(['do-1', 'do-2']))).toBe(true);
  });

  it('takes returned goods off, and ignores cancelled lines', () => {
    const doLines = [{ doId: 'do-1', soItemId: 'a', qty: 1 }];
    expect(orderReadyToInvoice([line('a', 300000)], doLines, [{ soItemId: 'a', qty: 1 }], new Set(['do-1']))).toBe(false);
    expect(orderReadyToInvoice([line('a', 300000), line('x', 5000, 1, true)], doLines, [], new Set(['do-1']))).toBe(true);
  });

  it('an order free throughout needs every line delivered', () => {
    const lines = [line('swap', 0), line('leg', 0)];
    const one = [{ doId: 'do-1', soItemId: 'swap', qty: 1 }];
    expect(orderReadyToInvoice(lines, one, [], new Set(['do-1']))).toBe(false);
    expect(orderReadyToInvoice(lines, [...one, { doId: 'do-2', soItemId: 'leg', qty: 1 }], [], new Set(['do-1', 'do-2']))).toBe(true);
  });

  it('an order with no live line is never invoiced', () => {
    expect(orderReadyToInvoice([line('x', 5000, 1, true)], [], [], new Set())).toBe(false);
  });
});

describe('the plan for one order', () => {
  it('bills the delivered DO, leaves an undelivered gift DO off, and dates it the delivery day', () => {
    const plan = planOrderInvoice({
      settings: ON,
      dos: [doRow(), doRow({ id: 'do-gift', status: 'LOADED', photoCount: 0, deliveredDay: null })],
      soLines: [line('a', 1288800), line('gift', 0)],
      doLines: [{ doId: 'do-1', soItemId: 'a', qty: 1 }, { doId: 'do-gift', soItemId: 'gift', qty: 1 }],
      returnLines: [],
    });
    expect(plan).toEqual({ invoice: true, doIds: ['do-1'], invoiceDate: '2026-12-12' });
  });

  it('takes the latest day when several deliveries complete the order', () => {
    const plan = planOrderInvoice({
      settings: ON,
      dos: [doRow({ deliveredDay: '2026-12-11' }), doRow({ id: 'do-2', deliveredDay: '2026-12-15' })],
      soLines: [line('a', 100), line('b', 100)],
      doLines: [{ doId: 'do-1', soItemId: 'a', qty: 1 }, { doId: 'do-2', soItemId: 'b', qty: 1 }],
      returnLines: [],
    });
    expect(plan).toEqual({ invoice: true, doIds: ['do-1', 'do-2'], invoiceDate: '2026-12-15' });
  });

  it('holds the whole order while any of its deliveries is held', () => {
    const plan = planOrderInvoice({
      settings: ON,
      dos: [doRow(), doRow({ id: 'do-2', status: 'DISPATCHED', openHold: true })],
      soLines: [line('a', 100), line('b', 100)],
      doLines: [{ doId: 'do-1', soItemId: 'a', qty: 1 }, { doId: 'do-2', soItemId: 'b', qty: 1 }],
      returnLines: [],
    });
    expect(plan).toEqual({ invoice: false, why: 'held' });
  });

  it('does nothing while the switch is off or before its start date', () => {
    const base = {
      dos: [doRow({ deliveredDay: '2026-12-09' })],
      soLines: [line('a', 100)],
      doLines: [{ doId: 'do-1', soItemId: 'a', qty: 1 }],
      returnLines: [],
    };
    expect(planOrderInvoice({ ...base, settings: { enabled: false, fromDate: '2026-12-01' } })).toEqual({ invoice: false, why: 'flow_off' });
    expect(planOrderInvoice({ ...base, settings: ON })).toEqual({ invoice: false, why: 'flow_off' });
  });

  it('after a wrong item came back, bills only the new delivery', () => {
    const plan = planOrderInvoice({
      settings: ON,
      dos: [doRow({ invoiced: true }), doRow({ id: 'do-2', deliveredDay: '2026-12-20' })],
      soLines: [line('a', 100)],
      doLines: [{ doId: 'do-1', soItemId: 'a', qty: 1 }, { doId: 'do-2', soItemId: 'a', qty: 1 }],
      returnLines: [{ soItemId: 'a', qty: 1 }],
    });
    expect(plan).toEqual({ invoice: true, doIds: ['do-2'], invoiceDate: '2026-12-20' });
  });

  it('has nothing new to bill when the counted deliveries are on an invoice already', () => {
    const plan = planOrderInvoice({
      settings: ON, dos: [doRow({ invoiced: true })], soLines: [line('a', 100)],
      doLines: [{ doId: 'do-1', soItemId: 'a', qty: 1 }], returnLines: [],
    });
    expect(plan).toEqual({ invoice: false, why: 'nothing_new' });
  });
});
