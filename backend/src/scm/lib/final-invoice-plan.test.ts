// When an order's final invoice is due and what is on it (owner 2026-12-21:
// one invoice, raised the day the goods it charges for arrive, the free gift
// on it at RM 0; anything charged that was missed is billed).
import { describe, expect, it } from 'vitest';
import { finalInvoicePlan, type BillingDelivery, type BillingLine, type OrderBilling } from './final-invoice-plan';
import type { SoLineForInvoice } from './delivery-invoice-flow';

const soLine = (id: string, totalSen: number, itemGroup: string, over: Partial<SoLineForInvoice> = {}): SoLineForInvoice =>
  ({ id, qty: 1, totalSen, cancelled: false, itemGroup, itemCode: id, ...over });
const delivery = (id: string, over: Partial<BillingDelivery> = {}): BillingDelivery =>
  ({ id, ours: true, arrived: true, day: '2026-12-04', beforeBooks: false, ...over });
const line = (deliveryId: string, soItemId: string | null, sen: number, over: Partial<BillingLine> = {}): BillingLine => {
  const qty = over.qty ?? 1;
  const invoiced = over.invoiced ?? 0;
  const returned = over.returned ?? 0;
  const left = qty - invoiced - returned;
  return {
    deliveryId, soItemId, charged: sen > 0, qty, invoiced, returned, left, leftSen: left > 0 ? sen : 0, soldSen: invoiced > 0 ? sen : 0, onCancelledInvoice: false, ...over,
  };
};

const mattressArrivedPillowOwed = (over: Partial<OrderBilling> = {}): OrderBilling => ({
  docNo: 'SO-1', status: 'READY_TO_SHIP', orderSen: 300_000,
  soLines: [soLine('main', 300_000, 'mattress'), soLine('gift', 0, 'accessory', { qty: 2 })],
  deliveries: [delivery('do-1')],
  lines: [line('do-1', 'main', 300_000)],
  invoices: [], toFollow: new Map(), ...over,
});
const due = (o: OrderBilling) => {
  const plan = finalInvoicePlan(o);
  if (!plan.due) throw new Error(`not due: ${plan.why}`);
  return plan;
};

describe('the goods the order charges for have arrived', () => {
  it('the invoice is due that day, with the pillow still owed on it as to follow', () => {
    expect(finalInvoicePlan(mattressArrivedPillowOwed())).toEqual({
      due: true, deliveryIds: ['do-1'], gifts: [{ soItemId: 'gift', qty: 2 }],
      day: '2026-12-04', sen: 300_000, priceDiffers: false, invoiceCancelled: false,
    });
  });

  it('it waits while a charged line, or a free mattress, bed frame or sofa, has not arrived', () => {
    const soLines = [soLine('main', 200_000, 'mattress'), soLine('frame', 100_000, 'bedframe')];
    const notSent = mattressArrivedPillowOwed({ soLines, deliveries: [delivery('do-1')], lines: [line('do-1', 'main', 200_000)] });
    expect(finalInvoicePlan(notSent)).toEqual({ due: false, why: 'not_all_delivered' });
    const onItsWay = mattressArrivedPillowOwed({
      soLines, deliveries: [delivery('do-1'), delivery('do-2', { arrived: false })],
      lines: [line('do-1', 'main', 200_000), line('do-2', 'frame', 100_000)],
    });
    expect(finalInvoicePlan(onItsWay)).toEqual({ due: false, why: 'not_all_delivered' });
    for (const group of ['mattress', 'bedframe', 'sofa']) {
      expect(finalInvoicePlan(mattressArrivedPillowOwed({ soLines: [soLine('main', 300_000, 'mattress'), soLine('free', 0, group)] })), group)
        .toEqual({ due: false, why: 'not_all_delivered' });
    }
  });

  it('a returned line has not arrived, and one on a delivery nobody can match to the order leaves it unsure', () => {
    expect(finalInvoicePlan(mattressArrivedPillowOwed({ lines: [line('do-1', 'main', 300_000, { returned: 1 })] }))).toEqual({ due: false, why: 'nothing_to_invoice' });
    const unmatched = mattressArrivedPillowOwed({ lines: [line('do-1', 'main', 300_000), line('do-1', null, 0)] });
    expect(finalInvoicePlan(unmatched)).toEqual({ due: false, why: 'not_all_delivered' });
  });

  it('is dated the last delivery of charged goods, not a gift\'s', () => {
    const plan = due(mattressArrivedPillowOwed({
      deliveries: [delivery('do-1'), delivery('do-2', { day: '2026-12-17' })],
      lines: [line('do-1', 'main', 300_000), line('do-2', 'gift', 0, { qty: 2 })],
    }));
    expect(plan.day).toBe('2026-12-04');
    expect(plan.deliveryIds).toEqual(['do-1', 'do-2']);
    expect(plan.gifts).toEqual([]);
  });

  it('lists only the pieces of a gift that no delivery on it brings, one on its way included', () => {
    const half = mattressArrivedPillowOwed({
      deliveries: [delivery('do-1'), delivery('do-2', { arrived: false })],
      lines: [line('do-1', 'main', 300_000), line('do-1', 'gift', 0), line('do-2', 'gift', 0)],
    });
    expect(due(half).gifts).toEqual([{ soItemId: 'gift', qty: 1 }]);
    expect(due(mattressArrivedPillowOwed({ toFollow: new Map([['gift', 2]]) })).gifts).toEqual([]);
  });

  it('does not list a gift AutoCount has delivered', () => {
    const theirsAndOwed = mattressArrivedPillowOwed({
      soLines: [soLine('main', 300_000, 'mattress'), soLine('gift', 0, 'accessory', { qty: 2 }), soLine('cover', 0, 'accessory')],
      deliveries: [delivery('do-0', { ours: false, day: '2026-08-12', beforeBooks: true }), delivery('do-1')],
      lines: [line('do-0', 'gift', 0, { qty: 2 }), line('do-1', 'main', 300_000)],
    });
    expect(due(theirsAndOwed)).toMatchObject({ gifts: [{ soItemId: 'cover', qty: 1 }], deliveryIds: ['do-1'] });
  });

  it('an order marked delivered waits for a charged delivery still to come; a gift still to come is on the invoice as to follow', () => {
    const oneToCome = (mattress: boolean) => mattressArrivedPillowOwed({
      status: 'DELIVERED',
      deliveries: [delivery('do-1', { arrived: !mattress, day: '2026-12-21' }), delivery('do-2', { arrived: mattress })],
      lines: [line('do-1', 'main', 300_000), line('do-2', 'gift', 0, { qty: 2 })],
    });
    expect(finalInvoicePlan(oneToCome(true))).toEqual({ due: false, why: 'not_all_delivered' });
    expect(due(oneToCome(false))).toMatchObject({ deliveryIds: ['do-1'], gifts: [{ soItemId: 'gift', qty: 2 }], sen: 300_000 });
    const frameHere = mattressArrivedPillowOwed({
      status: 'DELIVERED', orderSen: 400_000, soLines: [soLine('main', 300_000, 'mattress'), soLine('frame', 100_000, 'bedframe')],
      deliveries: [delivery('do-1', { arrived: false }), delivery('do-2')],
      lines: [line('do-1', 'main', 300_000), line('do-2', 'frame', 100_000)],
    });
    expect(finalInvoicePlan(frameHere)).toEqual({ due: false, why: 'not_all_delivered' });
  });

  it('an order closed short owes no gift', () => {
    expect(due(mattressArrivedPillowOwed({ status: 'CLOSED' })).gifts).toEqual([]);
  });

  it('an order that charges nothing waits until it is delivered throughout', () => {
    const free = mattressArrivedPillowOwed({ orderSen: 0, soLines: [soLine('main', 0, 'mattress'), soLine('gift', 0, 'accessory')], deliveries: [delivery('do-1')], lines: [line('do-1', 'main', 0)] });
    expect(finalInvoicePlan(free)).toEqual({ due: false, why: 'nothing_to_invoice' });
    expect(due({ ...free, status: 'DELIVERED' })).toMatchObject({ sen: 0, priceDiffers: false });
  });
});

describe('an order that has an invoice already', () => {
  const billed = (sen: number) => [{ status: 'SENT', sen }];

  it('needs nothing more once every charged line is on one, whatever gift follows', () => {
    const done = mattressArrivedPillowOwed({
      status: 'DELIVERED', invoices: billed(300_000),
      deliveries: [delivery('do-1'), delivery('do-2')],
      lines: [line('do-1', 'main', 300_000, { invoiced: 1 }), line('do-2', 'gift', 0, { qty: 2 })],
    });
    expect(finalInvoicePlan(done)).toEqual({ due: false, why: 'already_invoiced' });
  });

  it('an invoice for the gift alone does not stand in for the goods', () => {
    const giftFirst = (status: string) => mattressArrivedPillowOwed({
      status, invoices: billed(0),
      deliveries: [delivery('do-1'), delivery('do-2', { day: '2026-12-17' })],
      lines: [line('do-1', 'main', 300_000), line('do-2', 'gift', 0, { qty: 2, invoiced: 2 })],
    });
    for (const status of ['SHIPPED', 'DELIVERED']) {
      expect(due(giftFirst(status)), status).toMatchObject({ sen: 300_000, day: '2026-12-04', gifts: [], priceDiffers: false });
    }
  });

  it('a charged line it missed is billed for its own amount', () => {
    const missed = mattressArrivedPillowOwed({
      status: 'DELIVERED', orderSen: 315_000, invoices: billed(300_000),
      soLines: [soLine('main', 300_000, 'mattress'), soLine('fee', 15_000, 'service')],
      deliveries: [delivery('do-1'), delivery('do-2', { day: '2026-12-10' })],
      lines: [line('do-1', 'main', 300_000, { invoiced: 1 }), line('do-2', 'fee', 15_000)],
    });
    expect(due(missed)).toMatchObject({ sen: 15_000, day: '2026-12-10', priceDiffers: false, invoiceCancelled: false });
  });

  it('what AutoCount delivered is not billed again beside it', () => {
    const theirs = mattressArrivedPillowOwed({
      status: 'DELIVERED', invoices: billed(0),
      deliveries: [delivery('do-0', { ours: false }), delivery('do-2')],
      lines: [line('do-0', 'main', 300_000), line('do-2', 'gift', 0, { qty: 2, invoiced: 2 })],
    });
    expect(finalInvoicePlan(theirs)).toEqual({ due: false, why: 'already_invoiced' });
  });

  it('a replacement sent at RM 0 for goods that came back needs none; one whose price is missing is said to differ', () => {
    const replaced = (over: Partial<OrderBilling>) => mattressArrivedPillowOwed({
      status: 'DELIVERED', invoices: billed(300_000), soLines: [soLine('main', 300_000, 'mattress')],
      deliveries: [delivery('do-1'), delivery('do-2', { day: '2026-12-17' })],
      lines: [line('do-1', 'main', 300_000, { invoiced: 1, returned: 1 }), line('do-2', 'main', 0, { charged: true })], ...over,
    });
    expect(finalInvoicePlan(replaced({}))).toEqual({ due: false, why: 'already_invoiced' });
    expect(due(replaced({ orderSen: 400_000 }))).toMatchObject({ sen: 0, priceDiffers: true });
  });

  it('goods that came back before their invoice are billed on the delivery that sent them again at their price; at RM 0 a person looks', () => {
    const sentAgainAt = (sen: number) => mattressArrivedPillowOwed({
      status: 'DELIVERED', soLines: [soLine('main', 300_000, 'mattress')],
      deliveries: [delivery('do-1'), delivery('do-2', { day: '2026-12-17' })],
      lines: [line('do-1', 'main', 300_000, { returned: 1 }), line('do-2', 'main', sen, { charged: true })],
    });
    expect(due(sentAgainAt(300_000))).toMatchObject({ sen: 300_000, day: '2026-12-17', priceDiffers: false });
    expect(due(sentAgainAt(0))).toMatchObject({ sen: 0, priceDiffers: true });
  });

  it('nor does its gift, when the goods are on an invoice under another order\'s number', () => {
    const merged = mattressArrivedPillowOwed({
      status: 'DELIVERED',
      deliveries: [delivery('do-1'), delivery('do-2')],
      lines: [line('do-1', 'main', 300_000, { invoiced: 1 }), line('do-2', 'gift', 0, { qty: 2 })],
    });
    expect(finalInvoicePlan(merged)).toEqual({ due: false, why: 'already_invoiced' });
  });
});

describe('left to a person', () => {
  it('while an invoice is being drafted, delivered or not', () => {
    for (const status of ['READY_TO_SHIP', 'DELIVERED']) {
      expect(finalInvoicePlan(mattressArrivedPillowOwed({ status, invoices: [{ status: 'DRAFT', sen: 0 }] })), status).toEqual({ due: false, why: 'left_to_person' });
    }
  });

  it('an order that is a draft or cancelled is not billed', () => {
    for (const status of ['DRAFT', 'CANCELLED']) expect(finalInvoicePlan(mattressArrivedPillowOwed({ status })), status).toEqual({ due: false, why: 'left_to_person' });
  });

  it('says when the amounts disagree: the deliveries against the order, or the invoices together above it', () => {
    expect(due(mattressArrivedPillowOwed({ orderSen: 290_000 })).priceDiffers).toBe(true);
    const twice = mattressArrivedPillowOwed({ status: 'DELIVERED', invoices: [{ status: 'SENT', sen: 100_000 }] });
    expect(due(twice)).toMatchObject({ sen: 300_000, priceDiffers: true });
  });

  it('says when the goods were on an invoice somebody cancelled; another line\'s cancelled invoice does not count', () => {
    expect(due(mattressArrivedPillowOwed({ invoices: [{ status: 'CANCELLED', sen: 300_000 }] })).invoiceCancelled).toBe(true);
    const beside = (onCancelledInvoice: boolean) => mattressArrivedPillowOwed({
      orderSen: 315_000, invoices: [{ status: 'SENT', sen: 300_000 }, { status: 'CANCELLED', sen: 15_000 }],
      soLines: [soLine('main', 300_000, 'mattress'), soLine('fee', 15_000, 'service')],
      deliveries: [delivery('do-1')],
      lines: [line('do-1', 'main', 300_000, { invoiced: 1 }), line('do-1', 'fee', 15_000, { onCancelledInvoice })],
    });
    expect(due(beside(true)).invoiceCancelled).toBe(true);
    expect(due(beside(false)).invoiceCancelled).toBe(false);
  });
});

describe('a delivered order with no invoice', () => {
  it('is billed for all its deliveries carry, AutoCount\'s included', () => {
    const plan = due(mattressArrivedPillowOwed({
      status: 'DELIVERED', orderSen: 500_000,
      soLines: [soLine('old', 200_000, 'bedframe'), soLine('main', 300_000, 'mattress')],
      deliveries: [delivery('do-0', { ours: false, day: '2026-06-01' }), delivery('do-1')],
      lines: [line('do-0', 'old', 200_000), line('do-1', 'main', 300_000)],
    }));
    expect(plan).toMatchObject({ deliveryIds: ['do-0', 'do-1'], sen: 500_000, priceDiffers: false, day: '2026-12-04' });
  });

  it('is not billed for what left before the books start, whoever delivered it', () => {
    for (const ours of [true, false]) {
      const early = (later: BillingDelivery, itsLine: BillingLine, orderSen: number, soLines: SoLineForInvoice[]) => mattressArrivedPillowOwed({
        status: 'DELIVERED', orderSen, soLines,
        deliveries: [delivery('do-0', { ours, day: '2026-08-20', beforeBooks: true }), later], lines: [line('do-0', 'main', 300_000, { soldSen: 300_000 }), itsLine],
      });
      const main = soLine('main', 300_000, 'mattress');
      const fee = early(delivery('do-1'), line('do-1', 'fee', 15_000), 315_000, [main, soLine('fee', 15_000, 'service')]);
      expect(due(fee), String(ours)).toMatchObject({ deliveryIds: ['do-1'], sen: 15_000, day: '2026-12-04', priceDiffers: false });
      const pillow = early(delivery('do-2'), line('do-2', 'gift', 0, { qty: 2 }), 300_000, [main, soLine('gift', 0, 'accessory', { qty: 2 })]);
      expect(finalInvoicePlan(pillow), String(ours)).toEqual({ due: false, why: 'before_books' });
    }
  });

  it('that charges money while its deliveries charge none is said to differ, not billed at RM 0', () => {
    const giftOnly = mattressArrivedPillowOwed({ status: 'DELIVERED', deliveries: [delivery('do-2')], lines: [line('do-2', 'gift', 0, { qty: 2 })] });
    expect(due(giftOnly)).toMatchObject({ sen: 0, priceDiffers: true });
  });
});
