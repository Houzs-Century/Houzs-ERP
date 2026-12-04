
import { describe, it, expect } from 'vitest';
import {
  classifyHeaderKey,
  classifyLine,
  classifyLineItemCode,
  splitAmendmentByLane,
  datePairMustTravelTogether,
  keepDatePairOnLines,
  canLaneTransition,
  laneActionTarget,
  laneIsOpen,
  LANE_APPROVE_KEY,
  PRICE_LANE_COMPANY_CODES,
  ADD_REMOVE_LANE_COMPANY_CODES,
} from './amendment-lane';
import { soAmendableHeaderKeys } from './so-field-policy';

describe('classifyHeaderKey', () => {
  it('routes the Processing Date to LINES — purchasing re-times the supplier (owner 2026-07-27)', () => {
    expect(classifyHeaderKey('processingDate')).toBe('LINES');
  });

  it('routes delivery schedule + location + address/disposal fields to DELIVERY', () => {
    expect(classifyHeaderKey('customerDeliveryDate')).toBe('DELIVERY');
    expect(classifyHeaderKey('customerState')).toBe('DELIVERY');
    expect(classifyHeaderKey('postcode')).toBe('DELIVERY');
    expect(classifyHeaderKey('city')).toBe('DELIVERY');
    expect(classifyHeaderKey('address1')).toBe('DELIVERY');
    expect(classifyHeaderKey('address4')).toBe('DELIVERY');
    expect(classifyHeaderKey('shipToAddress')).toBe('DELIVERY');
    expect(classifyHeaderKey('billToAddress')).toBe('DELIVERY');
    expect(classifyHeaderKey('installToAddress')).toBe('DELIVERY');
    expect(classifyHeaderKey('replacementDisposal')).toBe('DELIVERY');
  });

  it('routes the customer-info block to DELIVERY (owner 2026-08-21)', () => {
    expect(classifyHeaderKey('debtorName')).toBe('DELIVERY');
    expect(classifyHeaderKey('phone')).toBe('DELIVERY');
    expect(classifyHeaderKey('email')).toBe('DELIVERY');
  });

  it('throws on an unknown key instead of guessing a lane', () => {
    expect(() => classifyHeaderKey('salesLocation')).toThrow(/no lane/);
    expect(() => classifyHeaderKey('customerName')).toThrow(/no lane/);
  });

  it('covers EVERY amendable header key (drift guard vs so-field-policy)', () => {
    for (const key of soAmendableHeaderKeys()) {
      expect(() => classifyHeaderKey(key)).not.toThrow();
    }
  });
});

describe('classifyLineItemCode', () => {
  it('routes product SKUs to LINES', () => {
    expect(classifyLineItemCode('PC151-01')).toBe('LINES');
    expect(classifyLineItemCode('SOFA-3S')).toBe('LINES');
    expect(classifyLineItemCode(null)).toBe('LINES');
    expect(classifyLineItemCode(undefined)).toBe('LINES');
  });

  it('routes the SVC service family (delivery fee / dispose / lift) to DELIVERY', () => {
    expect(classifyLineItemCode('SVC-DELIVERY')).toBe('DELIVERY');
    expect(classifyLineItemCode('SVC-DELIVERY-EAST-MALAYSIA')).toBe('DELIVERY');
    expect(classifyLineItemCode('SVC-DISPOSE')).toBe('DELIVERY');
    expect(classifyLineItemCode('svc-lift')).toBe('DELIVERY');
  });

  it('routes a BARE-code service line to DELIVERY by item_group (go-live / AutoCount codes lack the SVC- prefix)', () => {
    // owner 2026-09-11: DISPOSE / STORAGE / TRANSPORTATION CHARGES carry
    // item_group='service' but no SVC- prefix — the code-only test used to
    // mis-route them to LINES (Purchasing).
    expect(classifyLine({ itemCode: 'DISPOSE', itemGroup: 'service' })).toBe('DELIVERY');
    expect(classifyLine({ itemCode: 'TRANSPORTATION CHARGES', itemGroup: 'service' })).toBe('DELIVERY');
    expect(classifyLine({ itemCode: 'STORAGE', itemGroup: 'service' })).toBe('DELIVERY');
  });

  it('routes an ADDED bare-code service line to DELIVERY by its catalogue category (HC-SO-012757/A1)', () => {
    // Owner 2026-09-14: 「为什么Service line item还是purchaser approve?」 An ADD
    // has no SO line yet, so no item_group — the requested code and what the
    // catalogue says about it are all there is. TRANSPORTATION CHARGES is
    // category SERVICE in mfg_products; with the code alone it read as goods.
    expect(classifyLine({ itemCode: 'TRANSPORTATION CHARGES', itemGroup: null, category: 'SERVICE' })).toBe('DELIVERY');
    expect(classifyLine({ itemCode: 'PC151-01', itemGroup: null, category: 'BEDFRAME' })).toBe('LINES');
    expect(classifyLine({ itemCode: 'TRANSPORTATION CHARGES', itemGroup: null, category: null })).toBe('LINES');
  });

  it('keeps a real product line on LINES regardless of its group', () => {
    expect(classifyLine({ itemCode: '9028-L(RHF)', itemGroup: 'sofa' })).toBe('LINES');
    expect(classifyLine({ itemCode: 'PC151-01', itemGroup: null })).toBe('LINES');
    expect(classifyLine({ itemCode: 'JAGER-(Q)', itemGroup: 'bedframe' })).toBe('LINES');
  });
});

describe('splitAmendmentByLane', () => {
  type L = { id: string; code: string | null };
  const byCode = (l: L) => ({ itemCode: l.code });
  const noPrice = () => false;
  const noSplit = () => null;
  const noAddRemove = () => false;

  it('splits a mixed submission into both lanes (proc date rides LINES)', () => {
    const split = splitAmendmentByLane<L>(
      { customerDeliveryDate: '2026-08-01', processingDate: '2026-07-30' },
      [{ id: 'a', code: 'PC151-01' }, { id: 'b', code: 'SVC-DELIVERY' }],
      byCode, noPrice, false, noSplit, noAddRemove, false,
    );
    expect(split.lanes).toEqual(['LINES', 'DELIVERY']);
    expect(split.perLane.LINES.lines.map((l) => l.id)).toEqual(['a']);
    expect(split.perLane.LINES.headerChanges).toEqual({ processingDate: '2026-07-30' });
    expect(split.perLane.DELIVERY.lines.map((l) => l.id)).toEqual(['b']);
    expect(split.perLane.DELIVERY.headerChanges).toEqual({
      customerDeliveryDate: '2026-08-01',
    });
  });

  it('a product-only submission yields only LINES', () => {
    const split = splitAmendmentByLane<L>({}, [{ id: 'a', code: 'PC151-01' }], byCode, noPrice, false, noSplit, noAddRemove, false);
    expect(split.lanes).toEqual(['LINES']);
    expect(split.perLane.DELIVERY.lines).toEqual([]);
    expect(split.perLane.DELIVERY.headerKeys).toEqual([]);
  });

  it('a both-dates reschedule splits into two one-signature documents', () => {
    const split = splitAmendmentByLane<L>(
      { customerDeliveryDate: '2026-08-01', processingDate: '2026-07-30' },
      [],
      byCode, noPrice, false, noSplit, noAddRemove, false,
    );
    expect(split.lanes).toEqual(['LINES', 'DELIVERY']);
    expect(split.perLane.LINES.headerKeys).toEqual(['processingDate']);
    expect(split.perLane.DELIVERY.headerKeys).toEqual(['customerDeliveryDate']);
  });

  /* Owner 2026-09-30: a Processing Date removal is ONE request the Purchaser
     signs. Split across two desks, each half alone would leave one date and the
     approve-time pair re-check would refuse both forever. */
  it('a Processing Date removal keeps the Delivery Date clear with it on LINES', () => {
    const split = splitAmendmentByLane<L>(
      { processingDate: null, customerDeliveryDate: null },
      [],
      byCode, noPrice, false, noSplit, noAddRemove, false,
    );
    expect(split.lanes).toEqual(['LINES']);
    expect(split.perLane.LINES.headerChanges).toEqual({ processingDate: null, customerDeliveryDate: null });
    expect(split.perLane.DELIVERY.headerKeys).toEqual([]);
  });

  it('a Delivery Date clear without a Processing Date removal still signs with Logistic', () => {
    const split = splitAmendmentByLane<L>({ customerDeliveryDate: null }, [], byCode, noPrice, false, noSplit, noAddRemove, false);
    expect(split.lanes).toEqual(['DELIVERY']);
  });

  it('an address / disposal change yields only DELIVERY', () => {
    const split = splitAmendmentByLane<L>(
      { address1: '12 Jalan Baru', replacementDisposal: 'Old sofa 1pc' },
      [],
      byCode, noPrice, false, noSplit, noAddRemove, false,
    );
    expect(split.lanes).toEqual(['DELIVERY']);
  });

  it('splits a bare-code service line into DELIVERY via item_group', () => {
    type LG = { id: string; code: string | null; group: string | null };
    const split = splitAmendmentByLane<LG>(
      {},
      [{ id: 'a', code: '9028-L(RHF)', group: 'sofa' }, { id: 'b', code: 'DISPOSE', group: 'service' }],
      (l) => ({ itemCode: l.code, itemGroup: l.group }), () => false, false, noSplit, noAddRemove, false,
    );
    expect(split.lanes).toEqual(['LINES', 'DELIVERY']);
    expect(split.perLane.LINES.lines.map((l) => l.id)).toEqual(['a']);
    expect(split.perLane.DELIVERY.lines.map((l) => l.id)).toEqual(['b']);
  });

  // ── PRICE lane (owner 2026-09-21) ──────────────────────────────────────────
  // A price-only product line on 2990 carves off to Finance instead of the
  // Purchaser. The split takes the price-only verdict + the company toggle as
  // inputs; the diff itself and the 2990 gate are proven in
  // amendment-noop-lines.test.ts / amendment-lane-resolve.test.ts.
  it('carves a price-only product line into PRICE when the price lane is enabled', () => {
    const priceOnly = (l: L) => l.id === 'p';
    const split = splitAmendmentByLane<L>(
      {},
      [{ id: 'a', code: 'PC151-01' }, { id: 'p', code: 'JAGER-(K)' }],
      byCode, priceOnly, true, noSplit, noAddRemove, false,
    );
    expect(split.lanes).toEqual(['LINES', 'PRICE']);
    expect(split.perLane.LINES.lines.map((l) => l.id)).toEqual(['a']);
    expect(split.perLane.PRICE.lines.map((l) => l.id)).toEqual(['p']);
  });

  it('keeps a price-only line on LINES when the price lane is OFF', () => {
    const split = splitAmendmentByLane<L>(
      {},
      [{ id: 'p', code: 'JAGER-(K)' }],
      byCode, () => true, false, noSplit, noAddRemove, false,
    );
    expect(split.lanes).toEqual(['LINES']);
    expect(split.perLane.PRICE.lines).toEqual([]);
  });

  it('a service line stays DELIVERY even if flagged price-only (service wins first)', () => {
    const split = splitAmendmentByLane<L>(
      {},
      [{ id: 's', code: 'SVC-DELIVERY' }],
      byCode, () => true, true, noSplit, noAddRemove, false,
    );
    expect(split.lanes).toEqual(['DELIVERY']);
    expect(split.perLane.PRICE.lines).toEqual([]);
  });

  it('a header key never routes to PRICE, even on a price-lane company', () => {
    const split = splitAmendmentByLane<L>(
      { processingDate: '2026-07-30' },
      [{ id: 'p', code: 'JAGER-(K)' }],
      byCode, () => true, true, noSplit, noAddRemove, false,
    );
    expect(split.lanes).toEqual(['LINES', 'PRICE']);
    expect(split.perLane.LINES.headerKeys).toEqual(['processingDate']);
    expect(split.perLane.LINES.lines).toEqual([]);
    expect(split.perLane.PRICE.lines.map((l) => l.id)).toEqual(['p']);
  });

  // ── LINE_ADDREMOVE lane (owner 2026-11-16) ─────────────────────────────────
  // Adding or cancelling a whole PRODUCT line signs with the Sales Director, not
  // the Purchaser, on an enabled company. A spec/qty change on a staying line and
  // a service add/cancel are unaffected. `lineIsAddRemove` is proven against the
  // real changeType in amendment-noop-lines.test.ts; here it is the toggle input.
  it('carves a product ADD / REMOVE into LINE_ADDREMOVE when enabled', () => {
    const isAddRemove = (l: L) => l.id === 'add' || l.id === 'rm';
    const split = splitAmendmentByLane<L>(
      {},
      [{ id: 'spec', code: 'PC151-01' }, { id: 'add', code: 'HAPPI.S' }, { id: 'rm', code: 'FENRIR-(Q)' }],
      byCode, noPrice, false, noSplit, isAddRemove, true,
    );
    expect(split.lanes).toEqual(['LINES', 'LINE_ADDREMOVE']);
    expect(split.perLane.LINES.lines.map((l) => l.id)).toEqual(['spec']);
    expect(split.perLane.LINE_ADDREMOVE.lines.map((l) => l.id)).toEqual(['add', 'rm']);
  });

  it('keeps an ADD / REMOVE on LINES when the add/cancel lane is OFF', () => {
    const split = splitAmendmentByLane<L>(
      {},
      [{ id: 'add', code: 'HAPPI.S' }],
      byCode, noPrice, false, noSplit, () => true, false,
    );
    expect(split.lanes).toEqual(['LINES']);
    expect(split.perLane.LINE_ADDREMOVE.lines).toEqual([]);
  });

  it('a SERVICE line add/cancel stays DELIVERY, never LINE_ADDREMOVE (service wins first)', () => {
    const split = splitAmendmentByLane<L>(
      {},
      [{ id: 's', code: 'SVC-DELIVERY' }],
      byCode, noPrice, false, noSplit, () => true, true,
    );
    expect(split.lanes).toEqual(['DELIVERY']);
    expect(split.perLane.LINE_ADDREMOVE.lines).toEqual([]);
  });
});

describe('lane state machine', () => {
  it('approve / reject / withdraw are legal ONLY from REQUESTED', () => {
    for (const action of ['approve-so', 'reject', 'withdraw'] as const) {
      expect(canLaneTransition('REQUESTED', action)).toBe(true);
      expect(canLaneTransition('SO_APPROVED', action)).toBe(false);
      expect(canLaneTransition('REJECTED', action)).toBe(false);
      expect(canLaneTransition('SUPPLIER_PENDING', action)).toBe(false);
      expect(canLaneTransition('PO_APPROVED', action)).toBe(false);
      expect(canLaneTransition('SENT', action)).toBe(false);
    }
  });

  it('legacy actions are not lane actions', () => {
    expect(canLaneTransition('REQUESTED', 'supplier-confirm')).toBe(false);
    expect(canLaneTransition('REQUESTED', 'approve-po')).toBe(false);
    expect(canLaneTransition('REQUESTED', 'send')).toBe(false);
  });

  it('targets + openness', () => {
    expect(laneActionTarget('approve-so')).toBe('SO_APPROVED');
    expect(laneActionTarget('reject')).toBe('REJECTED');
    expect(laneActionTarget('withdraw')).toBe('REJECTED');
    expect(laneIsOpen('REQUESTED')).toBe(true);
    expect(laneIsOpen('SO_APPROVED')).toBe(false);
    expect(laneIsOpen('REJECTED')).toBe(false);
  });

  it('lane approve keys are the flat permissions each desk signs with', () => {
    expect(LANE_APPROVE_KEY.LINES).toBe('scm.amendment.approve_lines');
    expect(LANE_APPROVE_KEY.DELIVERY).toBe('scm.amendment.approve_delivery');
    expect(LANE_APPROVE_KEY.PRICE).toBe('scm.amendment.approve_price');
    // Add / cancel a product line reuses the Sales Director's own key — the same
    // desk signs a price change and a line add/cancel (owner 2026-11-16).
    expect(LANE_APPROVE_KEY.LINE_ADDREMOVE).toBe('scm.amendment.approve_price');
  });
});

describe('PRICE_LANE_COMPANY_CODES', () => {
  it('routes a price-only change to the price approver on BOTH companies (owner 2026-09-25: HOUZS joins 2990)', () => {
    expect([...PRICE_LANE_COMPANY_CODES].sort()).toEqual(['2990', 'HOUZS']);
  });
});

describe('ADD_REMOVE_LANE_COMPANY_CODES', () => {
  it('routes an add/cancel-line change to the Sales Director on BOTH companies (owner 2026-11-16)', () => {
    expect([...ADD_REMOVE_LANE_COMPANY_CODES].sort()).toEqual(['2990', 'HOUZS']);
  });
});

describe('datePairMustTravelTogether (owner 2026-12-04, HC-SO-012127)', () => {
  const both = { processingDate: '2026-12-04', customerDeliveryDate: '2026-12-20' };
  it('an order with no dates yet: both dates are one request', () => {
    expect(datePairMustTravelTogether(both, { processingDate: null, deliveryDate: null })).toBe(true);
  });
  it('a move where one half alone would put Processing after Delivery: one request', () => {
    expect(datePairMustTravelTogether(
      { processingDate: '2026-12-25', customerDeliveryDate: '2026-12-30' },
      { processingDate: '2026-12-10', deliveryDate: '2026-12-15' },
    )).toBe(true);
  });
  it('a move where each half alone is fine still splits', () => {
    expect(datePairMustTravelTogether(
      { processingDate: '2026-12-11', customerDeliveryDate: '2026-12-16' },
      { processingDate: '2026-12-10', deliveryDate: '2026-12-15' },
    )).toBe(false);
  });
  it('only one date in the request: never moved', () => {
    expect(datePairMustTravelTogether({ customerDeliveryDate: '2026-12-20' }, { processingDate: null, deliveryDate: null })).toBe(false);
  });
  it('keepDatePairOnLines puts the Delivery Date on LINES and drops the empty DELIVERY lane', () => {
    type L = { id: string; code: string | null };
    const split = splitAmendmentByLane<L>(both, [], (l) => ({ itemCode: l.code }), () => false, false, () => null, () => false, false);
    const kept = keepDatePairOnLines(split);
    expect(kept.lanes).toEqual(['LINES']);
    expect(kept.perLane.LINES.headerChanges).toEqual(both);
    expect(kept.perLane.DELIVERY.headerKeys).toEqual([]);
  });
});
