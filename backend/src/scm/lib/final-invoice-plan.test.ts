// When an order's final invoice is due and what is on it (owner 2026-12-21:
// one invoice, raised the day the goods it charges for arrive, the free gift
// on it at RM 0; anything charged that was missed is billed).
import { describe, expect, it } from 'vitest';
import { finalInvoicePlan, type BillingDelivery, type BillingLine, type OrderBilling } from './final-invoice-plan';
import type { SoLineForInvoice } from './delivery-invoice-flow';

const soLine = (id: string, totalSen: number, itemGroup: string, over: Partial<SoLineForInvoice> = {}): SoLineForInvoice =>
  ({ id, qty: 1, totalSen, cancelled: false, itemGroup, itemCode: id, ...over });
const delivery = (id: string, over: Partial<BillingDelivery> = {}): BillingDelivery =>
  ({ id, ours: true, arrived: true, dayPassed: over.arrived ?? true, countedAt: '2026-12-04T00:00:00+08:00', day: '2026-12-04', beforeBooks: false, ...over });
const line = (deliveryId: string, soItemId: string | null, sen: number, over: Partial<BillingLine> = {}): BillingLine => {
  const qty = over.qty ?? 1;
  const invoiced = over.invoiced ?? 0;
  const returned = over.returned ?? 0;
  const left = qty - invoiced - returned;
  return {
    doItemId: `${deliveryId}/${soItemId ?? '-'}`, deliveryId, soItemId, charged: sen > 0, service: false, qty, invoiced, returned, left, leftSen: left > 0 ? sen : 0,
    sold: invoiced, soldSen: invoiced > 0 ? sen : 0, creditedSen: 0, cancelledAt: null, ...over,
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
      due: true, deliveryIds: ['do-1'], doItemIds: null, gifts: [{ soItemId: 'gift', qty: 2 }],
      day: '2026-12-04', sen: 300_000, leftToPerson: null,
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
    expect(due({ ...free, status: 'DELIVERED' })).toMatchObject({ sen: 0, leftToPerson: null });
  });
});

describe('an order that has an invoice already', () => {
  const billed = (sen: number) => [{ status: 'SENT', sen }];

  it('needs nothing more once every charged line is on one and the gift it lists to follow arrives', () => {
    const done = mattressArrivedPillowOwed({
      status: 'DELIVERED', invoices: billed(300_000), toFollow: new Map([['gift', 2]]),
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
      expect(due(giftFirst(status)), status).toMatchObject({ sen: 300_000, day: '2026-12-04', gifts: [], leftToPerson: null });
    }
  });

  it('a charged line it missed is billed for its own amount', () => {
    const missed = mattressArrivedPillowOwed({
      status: 'DELIVERED', orderSen: 315_000, invoices: billed(300_000),
      soLines: [soLine('main', 300_000, 'mattress'), soLine('fee', 15_000, 'service')],
      deliveries: [delivery('do-1'), delivery('do-2', { day: '2026-12-10' })],
      lines: [line('do-1', 'main', 300_000, { invoiced: 1 }), line('do-2', 'fee', 15_000)],
    });
    expect(due(missed)).toMatchObject({ sen: 15_000, day: '2026-12-10', leftToPerson: null });
  });

  it('what AutoCount delivered is not billed again beside it', () => {
    const theirs = mattressArrivedPillowOwed({
      status: 'DELIVERED', invoices: billed(0),
      deliveries: [delivery('do-0', { ours: false }), delivery('do-2')],
      lines: [line('do-0', 'main', 300_000), line('do-2', 'gift', 0, { qty: 2, invoiced: 2 })],
    });
    expect(finalInvoicePlan(theirs)).toEqual({ due: false, why: 'already_invoiced' });
  });

  it('a replacement for goods that came back after their invoice needs none, at RM 0 or at the full price; one whose price is missing is left to a person', () => {
    const replaced = (sen: number, orderSen: number) => mattressArrivedPillowOwed({
      status: 'DELIVERED', orderSen, invoices: billed(300_000), soLines: [soLine('main', 300_000, 'mattress')],
      deliveries: [delivery('do-1'), delivery('do-2', { day: '2026-12-17' })],
      lines: [line('do-1', 'main', 300_000, { invoiced: 1, returned: 1 }), line('do-2', 'main', sen, { charged: true })],
    });
    for (const sen of [0, 300_000]) expect(finalInvoicePlan(replaced(sen, 300_000)), String(sen)).toEqual({ due: false, why: 'already_invoiced' });
    expect(due(replaced(0, 400_000))).toMatchObject({ sen: 0, leftToPerson: 'delivery_price_differs_from_order' });
  });

  it('a replacement is charged once the goods that came back are credited in full, by a person when only part was given back', () => {
    const replaced = (over: Partial<BillingLine>) => mattressArrivedPillowOwed({
      status: 'DELIVERED', invoices: billed(300_000), soLines: [soLine('main', 300_000, 'mattress')],
      deliveries: [delivery('do-1'), delivery('do-2', { day: '2026-12-17' })],
      lines: [line('do-1', 'main', 300_000, { invoiced: 1, returned: 1, ...over }), line('do-2', 'main', 300_000)],
    });
    expect(due(replaced({ sold: 0, soldSen: 0, creditedSen: 300_000 }))).toMatchObject({ sen: 300_000, day: '2026-12-17', leftToPerson: null });
    expect(due(replaced({ sold: 0, soldSen: 0, creditedSen: 280_000 })).leftToPerson).toBe('delivery_price_differs_from_order');
  });

  it('of several pieces, only those the customer holds and was not sold are charged by itself: one exchanged without a credit note is not', () => {
    const closedAfter = (qty: number, lines: BillingLine[], invoicedSen: number) => mattressArrivedPillowOwed({
      status: 'CLOSED', orderSen: qty * 300_000, invoices: billed(invoicedSen), soLines: [soLine('main', qty * 300_000, 'mattress', { qty })],
      deliveries: [delivery('do-1'), delivery('do-2', { day: '2026-12-17' })], lines,
    });
    const asked = 'delivery_price_differs_from_order';
    const bothBackOneCredited = line('do-1', 'main', 600_000, { qty: 2, invoiced: 2, returned: 2, sold: 1, soldSen: 300_000, creditedSen: 300_000 });
    expect(due(closedAfter(2, [bothBackOneCredited, line('do-2', 'main', 300_000)], 600_000)).leftToPerson).toBe(asked);
    const exchanged = line('do-1', 'main', 300_000, { invoiced: 1, returned: 1 });
    expect(due(closedAfter(2, [exchanged, line('do-2', 'main', 300_000)], 300_000)).leftToPerson).toBe(asked);
    expect(due(closedAfter(3, [exchanged, line('do-2', 'main', 600_000, { qty: 2 })], 300_000)).leftToPerson).toBe(asked);
    const kept = line('do-1', 'main', 300_000, { invoiced: 1 });
    expect(due(closedAfter(2, [kept, line('do-2', 'main', 300_000)], 300_000))).toMatchObject({ sen: 300_000, leftToPerson: null });
    const againAtNothing = line('do-2', 'main', 0, { charged: true });
    expect(due(closedAfter(2, [exchanged, againAtNothing, line('do-2', 'main', 300_000)], 300_000))).toMatchObject({ sen: 300_000, leftToPerson: null });
  });

  it('a bed frame is not hidden by a mattress whose delivery says more than the order, nor billed together with a replacement', () => {
    const withFrame = (deliveries: BillingDelivery[], lines: BillingLine[], over: Partial<OrderBilling> = {}) => mattressArrivedPillowOwed({
      status: 'DELIVERED', orderSen: 300_000, soLines: [soLine('main', 200_000, 'mattress'), soLine('frame', 100_000, 'bedframe')], deliveries, lines, ...over,
    });
    const toPerson = { sen: 100_000, day: '2026-12-15', leftToPerson: 'delivery_price_differs_from_order' };
    const frame = [delivery('do-2', { day: '2026-12-15' }), line('do-2', 'frame', 100_000)] as const;
    const mattress = line('do-1', 'main', 300_000, { invoiced: 1 });
    expect(due(withFrame([delivery('do-1'), frame[0]], [mattress, frame[1]], { invoices: billed(200_000) }))).toMatchObject(toPerson);
    const theirs = delivery('do-0', { ours: false, day: '2026-08-20', beforeBooks: true });
    expect(due(withFrame([theirs, frame[0]], [line('do-0', 'main', 300_000, { sold: 1, soldSen: 300_000 }), frame[1]]))).toMatchObject(toPerson);
    expect(due(withFrame(
      [delivery('do-1'), delivery('do-3'), frame[0]],
      [line('do-1', 'main', 200_000, { invoiced: 1, returned: 1 }), line('do-3', 'main', 200_000), frame[1]], { invoices: billed(200_000) },
    ))).toMatchObject({ sen: 300_000, leftToPerson: 'delivery_price_differs_from_order' });
  });

  it('goods that came back before their invoice are billed on the delivery that sent them again at their price; at RM 0 a person looks', () => {
    const sentAgainAt = (sen: number) => mattressArrivedPillowOwed({
      status: 'DELIVERED', soLines: [soLine('main', 300_000, 'mattress')],
      deliveries: [delivery('do-1'), delivery('do-2', { day: '2026-12-17' })],
      lines: [line('do-1', 'main', 300_000, { returned: 1 }), line('do-2', 'main', sen, { charged: true })],
    });
    expect(due(sentAgainAt(300_000))).toMatchObject({ sen: 300_000, day: '2026-12-17', leftToPerson: null });
    expect(due(sentAgainAt(0))).toMatchObject({ sen: 0, leftToPerson: 'delivery_price_differs_from_order' });
  });

  it('nor do the goods billed on an invoice under another order\'s number', () => {
    const merged = mattressArrivedPillowOwed({
      status: 'DELIVERED', toFollow: new Map([['gift', 2]]),
      deliveries: [delivery('do-1'), delivery('do-2')],
      lines: [line('do-1', 'main', 300_000, { invoiced: 1 }), line('do-2', 'gift', 0, { qty: 2 })],
    });
    expect(finalInvoicePlan(merged)).toEqual({ due: false, why: 'already_invoiced' });
  });
});

describe('free goods delivered after the order was billed, that no invoice lists (「补开」, owner 2026-12-22)', () => {
  const billedThenGift = (over: Partial<OrderBilling> = {}, gift: Partial<BillingLine> = {}, giftDelivery: Partial<BillingDelivery> = {}) => mattressArrivedPillowOwed({
    status: 'DELIVERED', invoices: [{ status: 'SENT', sen: 300_000 }],
    deliveries: [delivery('do-1'), delivery('do-2', { day: '2026-12-17', ...giftDelivery })],
    lines: [line('do-1', 'main', 300_000, { invoiced: 1 }), line('do-2', 'gift', 0, { qty: 2, ...gift })], ...over,
  });

  it('get an invoice of their own at RM 0: their delivery lines alone, dated the day they arrived', () => {
    expect(finalInvoicePlan(billedThenGift())).toEqual({
      due: true, deliveryIds: ['do-2'], doItemIds: ['do-2/gift'], gifts: [], day: '2026-12-17', sen: 0, leftToPerson: null,
    });
  });

  it('for the pieces the invoice did not list to follow; none once it listed them all', () => {
    expect(due(billedThenGift({ toFollow: new Map([['gift', 1]]) }))).toMatchObject({ doItemIds: ['do-2/gift'], sen: 0 });
    expect(finalInvoicePlan(billedThenGift({ toFollow: new Map([['gift', 2]]) }))).toEqual({ due: false, why: 'already_invoiced' });
    const twoDeliveries = billedThenGift({
      toFollow: new Map([['gift', 1]]), deliveries: [delivery('do-1'), delivery('do-2'), delivery('do-3', { day: '2026-12-19' })],
      lines: [line('do-1', 'main', 300_000, { invoiced: 1 }), line('do-2', 'gift', 0), line('do-3', 'gift', 0)],
    });
    expect(due(twoDeliveries)).toMatchObject({ deliveryIds: ['do-3'], doItemIds: ['do-3/gift'], day: '2026-12-19' });
  });

  it('so does a free bed frame left off the invoice of its own delivery, and a gift whose goods were billed under another order\'s number', () => {
    const frame = mattressArrivedPillowOwed({
      status: 'DELIVERED', invoices: [{ status: 'SENT', sen: 300_000 }],
      soLines: [soLine('main', 300_000, 'mattress'), soLine('frame', 0, 'bedframe')],
      lines: [line('do-1', 'main', 300_000, { invoiced: 1 }), line('do-1', 'frame', 0)],
    });
    expect(due(frame)).toMatchObject({ deliveryIds: ['do-1'], doItemIds: ['do-1/frame'], sen: 0, day: '2026-12-04', leftToPerson: null });
    expect(due(billedThenGift({ invoices: [] }))).toMatchObject({ doItemIds: ['do-2/gift'], sen: 0, leftToPerson: null });
  });

  it('not a service, nor what came back, nor what AutoCount delivered or delivered before the books start, nor goods still on their way', () => {
    for (const [why, o] of [
      ['service', billedThenGift({}, { service: true })],
      ['returned', billedThenGift({}, { returned: 2 })],
      ['AutoCount', billedThenGift({}, {}, { ours: false })],
      ['before the books', billedThenGift({}, {}, { beforeBooks: true })],
      ['on its way', billedThenGift({ status: 'READY_TO_SHIP' }, {}, { arrived: false, dayPassed: false })],
    ] as const) expect(finalInvoicePlan(o), why).toEqual({ due: false, why: 'already_invoiced' });
  });

  it('a person\'s draft or cancel holds it, and an order taken back gets none', () => {
    expect(due(billedThenGift({ invoices: [{ status: 'SENT', sen: 300_000 }, { status: 'DRAFT', sen: 0 }] })).leftToPerson).toBe('invoice_drafted');
    expect(due(billedThenGift({}, { cancelledAt: '2026-12-18T02:00:00Z' })).leftToPerson).toBe('invoice_cancelled');
    expect(finalInvoicePlan(billedThenGift({ status: 'CANCELLED' }))).toEqual({ due: false, why: 'left_to_person' });
  });
});

describe('left to a person', () => {
  it('while an invoice is being drafted; once the goods are there the draft is named, whatever is on it and though a pillow is owed', () => {
    const drafted = (status: string, onDraft: number, over: Partial<OrderBilling> = {}, issued = 0) => mattressArrivedPillowOwed({
      status, invoices: [{ status: 'DRAFT', sen: 300_000 }, ...(issued > 0 ? [{ status: 'SENT', sen: issued }] : [])],
      lines: [line('do-1', 'main', 300_000, { invoiced: onDraft })], ...over,
    });
    for (const status of ['READY_TO_SHIP', 'DELIVERED']) {
      for (const onDraft of [0, 1]) expect(due(drafted(status, onDraft)).leftToPerson, `${status} ${onDraft}`).toBe('invoice_drafted');
      expect(finalInvoicePlan(drafted(status, 1, {}, 300_000)), status).toEqual({ due: false, why: 'already_invoiced' });
    }
    const early = { deliveries: [delivery('do-1', { arrived: false })] };
    expect(finalInvoicePlan(drafted('READY_TO_SHIP', 0, early))).toEqual({ due: false, why: 'nothing_to_invoice' });
    expect(finalInvoicePlan(drafted('READY_TO_SHIP', 1, early))).toEqual({ due: false, why: 'already_invoiced' });
    const frameToCome = { soLines: [soLine('main', 300_000, 'mattress'), soLine('frame', 100_000, 'bedframe')], orderSen: 400_000 };
    expect(finalInvoicePlan(drafted('READY_TO_SHIP', 0, frameToCome))).toEqual({ due: false, why: 'left_to_person' });
  });

  it('an order that is a draft or cancelled is not billed', () => {
    for (const status of ['DRAFT', 'CANCELLED']) expect(finalInvoicePlan(mattressArrivedPillowOwed({ status })), status).toEqual({ due: false, why: 'left_to_person' });
  });

  it('a delivered order that only waits for a delivery nobody marked, once that one\'s day is over; not while the order is on its way, nor for a replacement', () => {
    const mattressAndFrame = [soLine('main', 200_000, 'mattress'), soLine('frame', 100_000, 'bedframe')];
    const unmarked = (over: Partial<OrderBilling> = {}, frame: Partial<BillingDelivery> = {}) => mattressArrivedPillowOwed({
      status: 'DELIVERED', soLines: mattressAndFrame, deliveries: [delivery('do-1'), delivery('do-2', { arrived: false, dayPassed: true, day: '2026-12-15', ...frame })],
      lines: [line('do-1', 'main', 200_000), line('do-2', 'frame', 100_000)], ...over,
    });
    for (const status of ['DELIVERED', 'CLOSED']) expect(due(unmarked({ status }))).toMatchObject({ sen: 300_000, leftToPerson: 'delivery_not_marked' });
    expect(finalInvoicePlan(unmarked({}, { dayPassed: false }))).toEqual({ due: false, why: 'not_all_delivered' });
    expect(finalInvoicePlan(unmarked({ status: 'SHIPPED' }))).toEqual({ due: false, why: 'not_all_delivered' });
    const billedFirst = [line('do-1', 'main', 200_000, { invoiced: 1 }), line('do-2', 'frame', 100_000)];
    expect(due(unmarked({ lines: billedFirst, invoices: [{ status: 'SENT', sen: 200_000 }] }))).toMatchObject({ sen: 100_000, leftToPerson: 'delivery_not_marked' });
    const soldByAutoCount = [line('do-1', 'main', 200_000, { sold: 1, soldSen: 200_000 }), line('do-2', 'frame', 100_000)];
    expect(due(unmarked({ lines: soldByAutoCount, deliveries: [delivery('do-1', { ours: false, day: '2026-08-20', beforeBooks: true }), delivery('do-2', { arrived: false, dayPassed: true })] })))
      .toMatchObject({ sen: 100_000, leftToPerson: 'delivery_not_marked' });
    const replacement = unmarked({
      orderSen: 200_000, soLines: [soLine('main', 200_000, 'mattress')], invoices: [{ status: 'SENT', sen: 200_000 }],
      lines: [line('do-1', 'main', 200_000, { invoiced: 1, returned: 1 }), line('do-2', 'main', 200_000)],
    });
    expect(finalInvoicePlan(replacement)).toEqual({ due: false, why: 'already_invoiced' });
  });

  it('says when the amounts disagree: the deliveries against the order, or the invoices together above it', () => {
    expect(due(mattressArrivedPillowOwed({ orderSen: 290_000 })).leftToPerson).toBe('delivery_price_differs_from_order');
    const twice = mattressArrivedPillowOwed({ status: 'DELIVERED', invoices: [{ status: 'SENT', sen: 100_000 }] });
    expect(due(twice)).toMatchObject({ sen: 300_000, leftToPerson: 'delivery_price_differs_from_order' });
  });

  it('goods whose invoice somebody cancelled, until they are delivered again or another delivery charges something (owner 2026-12-17)', () => {
    const cancelledAt = '2026-12-10T08:00:00Z';
    const cancelled = (over: Partial<OrderBilling>) => due(mattressArrivedPillowOwed({
      status: 'DELIVERED', invoices: [{ status: 'CANCELLED', sen: 300_000 }], lines: [line('do-1', 'main', 300_000, { cancelledAt })], ...over,
    })).leftToPerson;
    expect(cancelled({})).toBe('invoice_cancelled');
    expect(cancelled({ deliveries: [delivery('do-1', { countedAt: '2026-12-04T03:00:00Z' })] })).toBe('invoice_cancelled');
    expect(cancelled({ deliveries: [delivery('do-1', { countedAt: null })] })).toBe('invoice_cancelled');
    expect(cancelled({ deliveries: [delivery('do-1', { countedAt: '2026-12-18T03:00:00Z' })] })).toBeNull();
    const since = (soItemId: string, sen: number) => ({
      orderSen: 300_000 + sen, soLines: [soLine('main', 300_000, 'mattress'), soLine(soItemId, sen, 'accessory')],
      deliveries: [delivery('do-1'), delivery('do-2')], lines: [line('do-1', 'main', 300_000, { cancelledAt }), line('do-2', soItemId, sen)],
    });
    expect(cancelled(since('gift', 0))).toBe('invoice_cancelled');
    expect(cancelled(since('extra', 20_000))).toBeNull();
  });

  it('what else was on the cancelled invoice does not count: the pillow alone, or a line that is billed since', () => {
    const cancelledAt = '2026-12-10T08:00:00Z';
    const pillowOnly = mattressArrivedPillowOwed({
      invoices: [{ status: 'CANCELLED', sen: 0 }], deliveries: [delivery('do-1'), delivery('do-2')],
      lines: [line('do-1', 'main', 300_000), line('do-2', 'gift', 0, { qty: 2, cancelledAt })],
    });
    expect(due(pillowOnly)).toMatchObject({ deliveryIds: ['do-1', 'do-2'], sen: 300_000, leftToPerson: null });
    const beside = (onFee: string | null, onMain: string | null) => due(mattressArrivedPillowOwed({
      orderSen: 315_000, invoices: [{ status: 'SENT', sen: 300_000 }, { status: 'CANCELLED', sen: 15_000 }],
      soLines: [soLine('main', 300_000, 'mattress'), soLine('fee', 15_000, 'service')],
      lines: [line('do-1', 'main', 300_000, { invoiced: 1, cancelledAt: onMain }), line('do-1', 'fee', 15_000, { cancelledAt: onFee })],
    })).leftToPerson;
    expect(beside(cancelledAt, null)).toBe('invoice_cancelled');
    expect(beside(null, cancelledAt)).toBeNull();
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
    expect(plan).toMatchObject({ deliveryIds: ['do-0', 'do-1'], sen: 500_000, leftToPerson: null, day: '2026-12-04' });
  });

  it('is not billed for what left before the books start, whoever delivered it', () => {
    for (const ours of [true, false]) {
      const early = (later: BillingDelivery, itsLine: BillingLine, orderSen: number, soLines: SoLineForInvoice[], cameBack = 0) => mattressArrivedPillowOwed({
        status: 'DELIVERED', orderSen, soLines,
        deliveries: [delivery('do-0', { ours, day: '2026-08-20', beforeBooks: true }), later], lines: [line('do-0', 'main', 300_000, { sold: 1, soldSen: 300_000, returned: cameBack }), itsLine],
      });
      const main = soLine('main', 300_000, 'mattress');
      const fee = early(delivery('do-1'), line('do-1', 'fee', 15_000), 315_000, [main, soLine('fee', 15_000, 'service')]);
      expect(due(fee), String(ours)).toMatchObject({ deliveryIds: ['do-1'], sen: 15_000, day: '2026-12-04', leftToPerson: null });
      const pillow = early(delivery('do-2'), line('do-2', 'gift', 0, { qty: 2 }), 300_000, [main, soLine('gift', 0, 'accessory', { qty: 2 })]);
      expect(finalInvoicePlan(pillow), String(ours)).toEqual({ due: false, why: 'before_books' });
      expect(finalInvoicePlan(early(delivery('do-3'), line('do-3', 'main', 300_000), 300_000, [main], 1)), String(ours)).toEqual({ due: false, why: 'before_books' });
    }
  });

  it('that charges money while its deliveries charge none is said to differ, not billed at RM 0', () => {
    const giftOnly = mattressArrivedPillowOwed({ status: 'DELIVERED', deliveries: [delivery('do-2')], lines: [line('do-2', 'gift', 0, { qty: 2 })] });
    expect(due(giftOnly)).toMatchObject({ sen: 0, leftToPerson: 'delivery_price_differs_from_order' });
  });
});
