import { describe, expect, test } from 'vitest';
import { heldElsewhereQty, lotFreeQty, type BatchHolder } from './hard-bound-lot-hold';
import { planUncostedRetrocost, type RetroOutMovement } from './oversell-retrocost';
import { planOutConsume } from './fifo-out-consume';

const ITEM = 'BF-QUEEN';
const CUTOFF = '2026-12-04T12:00:00.000Z';
const holderB = (over: Partial<BatchHolder> = {}): BatchHolder => ({
  batchNo: 'PO-B', itemCode: ITEM, poItemId: 'poi-b', receivedQty: 1, soDocNo: 'SO-B', owedQty: 1, ...over,
});
const oldShortOutOfA = (over: Partial<RetroOutMovement> = {}): RetroOutMovement => ({
  movementId: 'm-a', doId: 'do-a', qty: 1, createdAt: '2026-10-01T00:00:00.000Z',
  isDropship: false, doStatus: 'DELIVERED', alreadyConsumedQty: 0, alreadyCostedSen: 0,
  soDocNos: ['SO-A'], ...over,
});
const lotB = { lotId: 'lot-b', receivedAt: '2026-12-04T10:00:00.000Z', qtyRemaining: 1, unitCostSen: 50000, batchNo: 'PO-B' };

describe('heldElsewhereQty', () => {
  test('counts other orders only, capped per PO line by what it received', () => {
    const holders = [
      holderB({ owedQty: 3, receivedQty: 2 }),
      holderB({ soDocNo: 'SO-A', poItemId: 'poi-a', owedQty: 5, receivedQty: 5 }),
    ];
    expect(heldElsewhereQty(holders, 'PO-B', ITEM, ['SO-A'])).toBe(2);
    expect(heldElsewhereQty(holders, 'PO-B', ITEM, ['SO-B'])).toBe(5);
    expect(heldElsewhereQty(holders, 'PO-B', 'OTHER-ITEM', ['SO-A'])).toBe(0);
    expect(heldElsewhereQty(holders, 'PO-X', ITEM, ['SO-A'])).toBe(0);
  });
  test('two slice owners of one stock PO line share its receipt', () => {
    const holders = [
      holderB({ poItemId: 'poi-s', receivedQty: 3, soDocNo: 'SO-B', owedQty: 2 }),
      holderB({ poItemId: 'poi-s', receivedQty: 3, soDocNo: 'SO-C', owedQty: 2 }),
    ];
    expect(heldElsewhereQty(holders, 'PO-B', ITEM, ['SO-A'])).toBe(3);
    expect(heldElsewhereQty(holders, 'PO-B', ITEM, ['SO-C'])).toBe(2);
  });
});

describe('lotFreeQty', () => {
  const guard = { companyId: 1, holders: [holderB()], ownSoDocNos: ['SO-A'] };
  test('a lot another order holds gives nothing; its surplus is free', () => {
    expect(lotFreeQty(lotB, [lotB], ITEM, guard)).toBe(0);
    const two = { ...lotB, qtyRemaining: 2 };
    expect(lotFreeQty(two, [two], ITEM, guard)).toBe(1);
  });
  test('own order, another company, no batch, or no guard: the whole lot', () => {
    expect(lotFreeQty(lotB, [lotB], ITEM, { ...guard, ownSoDocNos: ['SO-B'] })).toBe(1);
    expect(lotFreeQty(lotB, [lotB], ITEM, { ...guard, companyId: 3 })).toBe(1);
    expect(lotFreeQty({ ...lotB, batchNo: null }, [lotB], ITEM, guard)).toBe(1);
    expect(lotFreeQty(lotB, [lotB], ITEM, null)).toBe(1);
  });
});

describe('retro-cover: the HC-SO-2610-175 shape', () => {
  const guard = { companyId: 1, holders: [holderB()], ownSoDocNos: ['SO-A'] };
  const c1 = { itemCode: ITEM, companyId: 1, holders: [holderB()] };

  test("an old short DO of SO A does not eat the PO received for SO B; B's batch survives", () => {
    const plan = planUncostedRetrocost([oldShortOutOfA()], [lotB], CUTOFF, c1);
    expect(plan.lines).toEqual([]);
    expect(plan.totalRetroQty).toBe(0);
    expect(plan.lotsAfter.find((l) => l.lotId === 'lot-b')?.qtyRemaining).toBe(1);
  });

  test('the OUT stays uncosted until a free lot arrives, and then takes only the free lot', () => {
    const free = { lotId: 'lot-free', receivedAt: '2026-12-05T00:00:00.000Z', qtyRemaining: 1, unitCostSen: 48000, batchNo: null };
    const plan = planUncostedRetrocost([oldShortOutOfA()], [lotB, free], '2026-12-06T00:00:00.000Z', c1);
    expect(plan.lines.map((l) => [l.movementId, l.retroQty, l.retroCostSen])).toEqual([['m-a', 1, 48000]]);
    expect(plan.lotsAfter.find((l) => l.lotId === 'lot-b')?.qtyRemaining).toBe(1);
  });

  test("SO B's own short DO still takes its own batch", () => {
    const plan = planUncostedRetrocost([oldShortOutOfA({ soDocNos: ['SO-B'] })], [lotB], CUTOFF, c1);
    expect(plan.totalRetroQty).toBe(1);
  });

  test('once SO B is delivered or dead (no holder), the lot is free again', () => {
    const plan = planUncostedRetrocost([oldShortOutOfA()], [lotB], CUTOFF, { ...c1, holders: [] });
    expect(plan.totalRetroQty).toBe(1);
  });

  test('a company without bound lines is unchanged: plain FIFO from any lot', () => {
    const plan = planUncostedRetrocost([oldShortOutOfA()], [lotB], CUTOFF, { ...c1, companyId: 3 });
    expect(plan.totalRetroQty).toBe(1);
  });

  test('2990 (owner 2026-12-17): a bound order holds its PO lot against an old pooled order', () => {
    const plan = planUncostedRetrocost([oldShortOutOfA()], [lotB], CUTOFF, { ...c1, companyId: 2 });
    expect(plan.totalRetroQty).toBe(0);
    expect(lotFreeQty(lotB, [lotB], ITEM, { ...guard, companyId: 2 })).toBe(0);
  });
});

describe('ship fallback of a company-1 DO', () => {
  const lots = [
    { lotId: 'lot-b', receivedAt: '2026-11-01T00:00:00.000Z', qtyRemaining: 1, unitCostSen: 50000, batchNo: 'PO-B' },
  ];
  const guardFor = (sos: string[]) => ({ itemCode: ITEM, companyId: 1, holders: [holderB()], ownSoDocNos: sos });

  test("a DO of SO A with no batch does not plain-FIFO into SO B's bound lot", () => {
    const r = planOutConsume(1, null, lots, guardFor(['SO-A']));
    expect(r.qtyShort).toBe(1);
    expect(r.lotsAfter[0]!.qtyRemaining).toBe(1);
  });

  test('it skips the held lot and takes a newer free one', () => {
    const withFree = [...lots, { lotId: 'lot-f', receivedAt: '2026-11-20T00:00:00.000Z', qtyRemaining: 1, unitCostSen: 47000, batchNo: null }];
    const r = planOutConsume(1, null, withFree, guardFor(['SO-A']));
    expect(r.qtyShort).toBe(0);
    expect(r.totalCostSen).toBe(47000);
    expect(r.lotsAfter.find((l) => l.lotId === 'lot-b')!.qtyRemaining).toBe(1);
  });

  test("the reverse: a bound line's own short batch does not fall back into SO B's batch", () => {
    const own = [...lots, { lotId: 'lot-a', receivedAt: '2026-10-01T00:00:00.000Z', qtyRemaining: 1, unitCostSen: 51000, batchNo: 'PO-A' }];
    const r = planOutConsume(2, 'PO-A', own, guardFor(['SO-A']));
    expect(r.qtyConsumed).toBe(1);
    expect(r.qtyShort).toBe(1);
    expect(r.lotsAfter.find((l) => l.lotId === 'lot-b')!.qtyRemaining).toBe(1);
  });

  test('SO B ships its own lot; no guard (company 2 / non-DO) is unchanged', () => {
    expect(planOutConsume(1, null, lots, guardFor(['SO-B'])).qtyShort).toBe(0);
    expect(planOutConsume(1, null, lots, null).qtyShort).toBe(0);
  });
});
