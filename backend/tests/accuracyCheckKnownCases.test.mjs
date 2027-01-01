import { describe, expect, it } from 'vitest';
import { PO_CUTOVER_END_MS as NIGHTLY_CUTOVER_END_MS } from '../src/services/nightlyIntegrity.ts';
import { LOCATION_REQUIRED_COMPANY_CODES as GATE_CODES } from '../src/scm/lib/so-location-gate.ts';
import { growthAlarm, judgeKnown, knownLines } from '../scripts/lib/known-allowed.mjs';
import { PO_CUTOVER_END_MS, PO_DRIFT_RULES, judgePoDrift } from '../scripts/lib/po-receipt-drift.mjs';
import {
  LOCATION_REQUIRED_COMPANY_CODES, REVIEWED_UNTIL_MS, NO_ORDER_RULES, NO_WAREHOUSE_RULES, ORPHAN_RULES,
  judgeNoOrder, judgeNoWarehouse, judgeOrphans,
} from '../scripts/lib/do-link-orphans.mjs';
import { SKU_DELETED_RULE, verdict } from '../scripts/lib/retail-price-sentinel.mjs';

const REVIEWED = new Date(REVIEWED_UNTIL_MS).toISOString();
const LATER = new Date(REVIEWED_UNTIL_MS + 1).toISOString();
const copies = (row, n) => Array.from({ length: n }, () => row);
const limitOf = (rules, key) => rules.find((r) => r.key === key).limit;
const only = (result, key) => {
  expect(result.fresh).toEqual([]);
  expect(result.known.filter((k) => k.count > 0).map((k) => k.rule.key)).toEqual([key]);
};
const growsPastLimit = (judge, rules, key, row) => {
  const limit = limitOf(rules, key);
  expect(judge(copies(row, limit)).grew).toEqual([]);
  expect(judge(copies(row, limit + 1)).grew.map((k) => k.rule.key)).toEqual([key]);
};

describe('the rules are the ones the app runs', () => {
  it('uses the nightly check\'s changeover day and the order gate\'s company list', () => {
    expect(PO_CUTOVER_END_MS).toBe(NIGHTLY_CUTOVER_END_MS);
    expect(LOCATION_REQUIRED_COMPANY_CODES).toEqual([...GATE_CODES]);
  });

  it('every rule says where it is written and how many were reviewed', () => {
    for (const r of [...PO_DRIFT_RULES, ...ORPHAN_RULES, ...NO_ORDER_RULES, ...NO_WAREHOUSE_RULES, SKU_DELETED_RULE]) {
      expect(r.where).toMatch(/\.(ts|md|mjs)/);
      expect(Number.isInteger(r.limit)).toBe(true);
    }
  });

  it('prints the known count and refuses a key with no rule', () => {
    const rules = [{ key: 'a', label: 'things', where: 'x.md', limit: 2 }];
    const { known } = judgeKnown({ rows: [1], rules, classify: () => 'a' });
    expect(knownLines(known)).toEqual(['  known, allowed: 1 (limit 2, can be lowered) things. Rule: x.md']);
    expect(growthAlarm({ rule: rules[0], count: 3 })).toMatch(/3 now, 2 reviewed/);
    expect(() => judgeKnown({ rows: [1], rules, classify: () => 'b' })).toThrow(/no rule/);
  });
});

describe('purchase order received quantity', () => {
  const copied = {
    from_autocount: true, po_created_at: '2026-08-28T09:00:00+08:00',
    ordered: 4, stored: 4, live: 1, erp_receipts: 0, repair_units: 0, received_after_repair: 0,
  };
  const repaired = { ...copied, po_created_at: '2026-09-07T09:00:00+08:00', ordered: 1, stored: 1, live: 2, erp_receipts: 2, repair_units: 1, received_after_repair: 1 };

  it('knows a quantity copied at the changeover and a repair received back', () => {
    only(judgePoDrift([copied]), 'autocount_cutover');
    only(judgePoDrift([repaired]), 'repair_return_received_back');
  });

  it.each([
    ['an ERP order', { ...copied, from_autocount: false }],
    ['an order brought in after the changeover day', { ...copied, po_created_at: '2026-08-29T00:00:01+08:00' }],
    ['a changeover line the ERP received itself', { ...copied, erp_receipts: 1 }],
    ['a changeover line holding less than was ordered', { ...copied, stored: 3 }],
    ['a changeover line holding more than was ordered', { ...copied, stored: 5 }],
    ['receipts the order never counted', { ...copied, stored: 0, live: 1, erp_receipts: 1 }],
    ['a second receipt with no repair return', { ...repaired, repair_units: 0, received_after_repair: 0 }],
    ['more received back than went for repair', { ...repaired, live: 3, received_after_repair: 2 }],
    ['the extra receipt came before the repair', { ...repaired, received_after_repair: 0 }],
  ])('is red for %s', (_name, row) => {
    expect(judgePoDrift([row]).fresh).toEqual([row]);
  });

  it('is red when a known group grows', () => {
    growsPastLimit(judgePoDrift, PO_DRIFT_RULES, 'autocount_cutover', copied);
    growsPastLimit(judgePoDrift, PO_DRIFT_RULES, 'repair_return_received_back', repaired);
  });

  it('is red when a known line drifts further while the number of lines stays the same', () => {
    const { unitLimit } = PO_DRIFT_RULES.find((r) => r.key === 'autocount_cutover');
    const at = { ...copied, ordered: unitLimit, stored: unitLimit, live: 0 };
    expect(judgePoDrift([at]).grew).toEqual([]);
    const [further] = judgePoDrift([{ ...at, ordered: unitLimit + 1, stored: unitLimit + 1 }]).grew;
    expect(growthAlarm(further)).toContain(`${unitLimit + 1} units, limit ${unitLimit}`);
  });
});

describe('delivery lines and their sales order', () => {
  const lost = { written_at: REVIEWED, company_code: 'HOUZS', order_exists: true, item_on_order: true, order_line_open: true, order_line_deleted: false };
  const adHoc = { ...lost, item_on_order: false, order_line_open: false };
  const covered = { ...lost, order_line_open: false };
  const sofa = { written_at: REVIEWED, made_for_order: false, company_code: '2990', item_group: 'sofa', one_batch: true };

  it('knows the demo company, an item the order never had, and a line already delivered', () => {
    only(judgeOrphans([{ ...lost, company_code: 'DEMO' }]), 'demo_company');
    only(judgeOrphans([adHoc]), 'item_not_on_order');
    only(judgeOrphans([covered]), 'order_line_already_delivered');
  });

  it.each([
    ['a lost link', lost],
    ['a lost link in 2990', { ...lost, company_code: '2990' }],
    ['a sales order line that was deleted under the delivery', { ...adHoc, order_line_deleted: true }],
    ['a sales order that does not exist', { ...adHoc, order_exists: false }],
  ])('is red for %s', (_name, row) => {
    expect(judgeOrphans([row]).fresh).toEqual([row]);
  });

  it('knows a sofa set from one batch, and nothing else, without a sales order', () => {
    only(judgeNoOrder([sofa]), 'sofa_from_one_batch');
    for (const row of [{ ...sofa, one_batch: false }, { ...sofa, item_group: 'mattress' }, { ...sofa, item_group: null }, { ...sofa, made_for_order: true }]) {
      expect(judgeNoOrder([row]).fresh).toEqual([row]);
    }
  });

  it('a case written after the review is red even when an old one has cleared', () => {
    for (const row of [adHoc, covered]) expect(judgeOrphans([{ ...row, written_at: LATER }]).fresh).toHaveLength(1);
    expect(judgeOrphans([{ ...adHoc, written_at: null }]).fresh).toHaveLength(1);
    expect(judgeNoOrder([{ ...sofa, written_at: LATER }]).fresh).toHaveLength(1);
  });

  it('is red when a known group grows', () => {
    growsPastLimit(judgeOrphans, ORPHAN_RULES, 'demo_company', { ...lost, company_code: 'DEMO' });
    growsPastLimit(judgeOrphans, ORPHAN_RULES, 'item_not_on_order', adHoc);
    growsPastLimit(judgeOrphans, ORPHAN_RULES, 'order_line_already_delivered', covered);
    growsPastLimit(judgeNoOrder, NO_ORDER_RULES, 'sofa_from_one_batch', sofa);
    growsPastLimit(judgeNoOrder, NO_ORDER_RULES, 'demo_company', { ...sofa, company_code: 'DEMO' });
  });
});

describe('goods lines with no warehouse', () => {
  const noState = { written_at: REVIEWED, other_line_has_warehouse: false, company_code: '2990', has_state: false, has_location: false, order_has_warehouse: false };
  const fromOrder = { written_at: REVIEWED, company_code: '2990', has_state: true, has_location: true, order_has_warehouse: true };

  it('knows an order that needs no State, and a line that takes its order\'s warehouse', () => {
    only(judgeNoWarehouse([noState]), 'order_without_state');
    only(judgeNoWarehouse([fromOrder]), 'warehouse_from_order');
    only(judgeNoWarehouse([{ ...noState, company_code: 'DEMO' }]), 'demo_company');
  });

  it.each([
    ['a Houzs order with no State', { ...noState, company_code: 'HOUZS' }],
    ['an order with no company', { ...noState, company_code: null }],
    ['a State that gives no warehouse', { ...noState, has_state: true }],
    ['a line whose order has a warehouse on another line', { ...noState, other_line_has_warehouse: true }],
    ['a location that is no warehouse', { ...noState, has_location: true }],
  ])('is red for %s', (_name, row) => {
    expect(judgeNoWarehouse([row]).fresh).toEqual([row]);
  });

  it('a case written after the review is red even when an old one has cleared', () => {
    for (const row of [noState, fromOrder]) expect(judgeNoWarehouse([{ ...row, written_at: LATER }]).fresh).toHaveLength(1);
  });

  it('is red when a known group grows', () => {
    growsPastLimit(judgeNoWarehouse, NO_WAREHOUSE_RULES, 'order_without_state', noState);
    growsPastLimit(judgeNoWarehouse, NO_WAREHOUSE_RULES, 'warehouse_from_order', fromOrder);
  });
});

describe('2990 selling prices', () => {
  const run = (seat, guardRows = []) => verdict({
    companyId: 2, flat: [], flags: [], guard: { present: true, rows: guardRows },
    seat: { history_rows: 10, missing: 0, sku_deleted: 0, disagreeing: 0, unaudited: 0, ...seat },
  });

  it('knows the price of a deleted, never sold SKU, and is red when that count grows', () => {
    const known = run({ sku_deleted: SKU_DELETED_RULE.limit });
    expect(known.ok).toBe(true);
    expect(known.notes.join(' ')).toMatch(/known, allowed: 1/);
    expect(run({ sku_deleted: SKU_DELETED_RULE.limit + 1 }).alarms.join(' ')).toMatch(/known cases grew/);
  });

  it('stays red for a lost price and for a price the database had to put back', () => {
    expect(run({ missing: 1 }).ok).toBe(false);
    expect(run({}, [{ at: '2027-01-02T00:00:00Z' }]).ok).toBe(false);
  });
});
