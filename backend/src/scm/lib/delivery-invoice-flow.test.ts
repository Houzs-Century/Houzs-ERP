import { describe, expect, it } from 'vitest';
import {
  doReadyDay, flowActiveOn, flowSwitchedOn, giftsToFollow, invoiceDayOf, leftToFinance, linesToBill, orderReadyToInvoice, planOrderInvoice,
  type DoForInvoice, type SoLineForInvoice,
} from './delivery-invoice-flow';

const ON = { enabled: true, fromDate: '2026-12-10' };

const doRow = (over: Partial<DoForInvoice> = {}): DoForInvoice => ({
  id: 'do-1', status: 'DELIVERED', photoCount: 2, deliveredDay: '2026-12-12',
  openHold: false, settledBy: null, settledDay: null, invoiced: false, ...over,
});

const line = (id: string, totalSen: number, qty = 1, cancelled = false): SoLineForInvoice =>
  ({ id, qty, totalSen, cancelled, itemGroup: totalSen > 0 ? 'sofa' : 'accessory', itemCode: id });
const freeOf = (itemGroup: string, itemCode = itemGroup): SoLineForInvoice => ({ id: 'free', qty: 1, totalSen: 0, cancelled: false, itemGroup, itemCode });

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

  it('a free pillow, protector or service line may follow; a free mattress, bed frame, sofa or table is waited for (owner 2026-12-21)', () => {
    const ready = (free: SoLineForInvoice, sent: string[]) => orderReadyToInvoice(
      [line('a', 300000), free], sent.map((soItemId) => ({ doId: 'do-1', soItemId, qty: 1 })), [], new Set(['do-1']));
    for (const g of ['accessory', 'fabric_accessory', 'service']) expect(ready(freeOf(g), ['a']), g).toBe(true);
    for (const g of ['mattress', 'bedframe', 'sofa', 'dining', 'others']) {
      expect(ready(freeOf(g), ['a']), g).toBe(false);
      expect(ready(freeOf(g), ['a', 'free']), g).toBe(true);
    }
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

describe('the gifts an invoice lists as to follow', () => {
  it('are the small free goods still owed, by the pieces no invoice carries yet', () => {
    const lines = [line('a', 300000), line('gift', 0, 3), line('gone', 0, 1, true), { ...freeOf('mattress'), id: 'matt' }, { ...freeOf('service', 'SVC-DELIVERY'), id: 'svc' }];
    expect(giftsToFollow(lines, new Map())).toEqual([{ soItemId: 'gift', qty: 3 }]);
    expect(giftsToFollow(lines, new Map([['gift', 1]]))).toEqual([{ soItemId: 'gift', qty: 2 }]);
    expect(giftsToFollow(lines, new Map([['gift', 3]]))).toEqual([]);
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

  it('a free gift delivered later goes on the invoice and does not move its day (owner 2026-12-21)', () => {
    const plan = planOrderInvoice({
      settings: ON,
      dos: [doRow({ deliveredDay: '2026-12-11' }), doRow({ id: 'do-gift', deliveredDay: '2026-12-15' })],
      soLines: [line('a', 100), line('gift', 0)],
      doLines: [{ doId: 'do-1', soItemId: 'a', qty: 1 }, { doId: 'do-gift', soItemId: 'gift', qty: 1 }],
      returnLines: [],
    });
    expect(plan).toEqual({ invoice: true, doIds: ['do-1', 'do-gift'], invoiceDate: '2026-12-11' });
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

describe('the day an invoice carries', () => {
  it('is the last day of what is charged, or of everything when nothing is', () => {
    expect(invoiceDayOf([{ day: '2026-12-11', charged: true }, { day: '2026-12-09', charged: true }, { day: '2026-12-15', charged: false }])).toBe('2026-12-11');
    expect(invoiceDayOf([{ day: '2026-12-11', charged: false }, { day: '2026-12-15', charged: false }])).toBe('2026-12-15');
    expect(invoiceDayOf([{ day: null, charged: true }, { day: '2026-12-15', charged: false }])).toBeNull();
    expect(invoiceDayOf([])).toBeNull();
  });
});

describe('the lines an invoice is for', () => {
  it('are the priced live lines, or every live line of an order free throughout', () => {
    expect(linesToBill([line('a', 100), line('gift', 0), line('x', 50, 1, true), line('none', 50, 0)]).map((l) => l.id)).toEqual(['a']);
    expect(linesToBill([line('swap', 0), line('leg', 0)]).map((l) => l.id)).toEqual(['swap', 'leg']);
  });
});

describe('an invoice someone cancelled', () => {
  const d = (countedAt: string | null, cancelledAt: string | null, bringsPriced = true) => ({ countedAt, cancelledAt, bringsPriced });
  const at = (day: number): string => `2026-12-${day}T03:00:00Z`;

  it('stays with Finance while the goods were not delivered again', () => {
    expect(leftToFinance([d(at(18), at(19))])).toBe(true);
    expect(leftToFinance([d(at(18), null)])).toBe(false);
    expect(leftToFinance([d(at(20), at(19))])).toBe(false);
  });

  it('reads a cancel with no delivery time, or at the same moment, as after the delivery', () => {
    expect(leftToFinance([d(null, at(19))])).toBe(true);
    expect(leftToFinance([d(at(19), at(19))])).toBe(true);
  });

  it('compares moments, not their spelling', () => {
    expect(leftToFinance([d('2026-12-20T07:00:00+08:00', '2026-12-19T23:30:00+00:00')])).toBe(true);
  });

  it('comes back only with a delivery that brings a priced line', () => {
    expect(leftToFinance([d(at(18), at(19)), d(at(20), null)])).toBe(false);
    expect(leftToFinance([d(at(18), at(19)), d(at(20), null, false)])).toBe(true);
    expect(leftToFinance([d(at(18), at(19)), d(at(18), at(19))])).toBe(true);
  });
});
