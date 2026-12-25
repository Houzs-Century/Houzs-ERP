import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deliveryPlanningBoardHandler } from './delivery-planning';
import { FIXED_NOW, fixtureTables, runBoard, so, line } from './delivery-planning.bands.fixture';

type Order = { so_doc_no: string; row_type: string; regions: string[]; delivery_state: string };
type Body = { orders: Order[]; counts: Record<string, number>; regions: Array<{ key: string }>; counts_by_region?: Record<string, Record<string, number>> };

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(FIXED_NOW); });
afterAll(() => { vi.useRealTimers(); });

const groupLine = (docNo: string, n: number, group: string, cancelled = false) => ({
  ...line(docNo), id: `li-${docNo}-${n}`, line_no: n, item_group: group, item_code: `${group.toUpperCase()}-${n}`, cancelled,
  company_id: docNo === 'SO-DIN-CO2' ? 2 : 1,
});

function diningTables() {
  const t = fixtureTables();
  t.mfg_sales_orders!.push(
    so('SO-DIN-ONLY', 'CONFIRMED', '2026-11-20'),
    so('SO-DIN-SVC', 'CONFIRMED', '2026-11-21', { customer_state: 'Pulau Pinang' }),
    so('SO-DIN-SOFA', 'CONFIRMED', '2026-11-22'),
    so('SO-DIN-CXL', 'CONFIRMED', '2026-11-23'),
    so('SO-DIN-DONE', 'DELIVERED', '2026-11-05'),
    so('SO-DIN-CASE', 'DELIVERED', '2026-11-06'),
    so('SO-DIN-CO2', 'CONFIRMED', '2026-11-20', { company_id: 2 }),
  );
  t.mfg_sales_order_items!.push(
    groupLine('SO-DIN-ONLY', 1, 'dining'),
    groupLine('SO-DIN-SVC', 1, 'dining'), groupLine('SO-DIN-SVC', 2, 'service'), groupLine('SO-DIN-SVC', 3, 'fabric_accessory'),
    groupLine('SO-DIN-SOFA', 1, 'dining'), groupLine('SO-DIN-SOFA', 2, 'sofa'),
    groupLine('SO-DIN-CXL', 1, 'dining', true), groupLine('SO-DIN-CXL', 2, 'sofa'),
    groupLine('SO-DIN-DONE', 1, 'dining'),
    groupLine('SO-DIN-CASE', 1, 'Dining'), groupLine('SO-DIN-CASE', 2, 'Accessory'),
    groupLine('SO-DIN-CO2', 1, 'dining'),
  );
  return t;
}

const board = async (qs: string) => {
  const r = await runBoard(deliveryPlanningBoardHandler, 'office', qs, null, diningTables());
  expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
  return r.body as unknown as Body;
};
const regionsOf = (b: Body, doc: string) => b.orders.find((o) => o.so_doc_no === doc)?.regions;

describe('Delivery Planning DINING bucket (owner 2026-12-16)', () => {
  it('classifies each SO by its non-cancelled line groups', async () => {
    const b = await board('?state=ALL');
    expect(regionsOf(b, 'SO-DIN-ONLY')).toEqual(['DINING']);
    expect(regionsOf(b, 'SO-DIN-SVC')).toEqual(['DINING']);
    expect(regionsOf(b, 'SO-DIN-SOFA')).toEqual(['KL', 'DINING']);
    expect(regionsOf(b, 'SO-DIN-CXL')).toEqual(['KL']);
    expect(regionsOf(b, 'SO-OPEN-1')).toEqual(['KL']);
    expect(b.regions.map((r) => r.key).at(-1)).toBe('DINING');
  });

  it('the DINING filter returns exactly the dining rows of the caller\'s companies and its counts match them', async () => {
    const b = await board('?region=DINING&state=ALL');
    expect(b.orders.map((o) => o.so_doc_no).sort()).toEqual(['SO-DIN-CASE', 'SO-DIN-DONE', 'SO-DIN-ONLY', 'SO-DIN-SOFA', 'SO-DIN-SVC']);
    expect(b.counts.ALL).toBe(b.orders.length);
  });

  it('a dining-only SO leaves its state chip; dining with sofa stays in both; ALL lists each row once', async () => {
    const kl = await board('?region=KL&state=ALL');
    const klDocs = kl.orders.map((o) => o.so_doc_no);
    expect(klDocs).not.toContain('SO-DIN-ONLY');
    expect(klDocs).toContain('SO-DIN-SOFA');
    const all = await board('?state=ALL');
    const soDocs = all.orders.filter((o) => o.row_type === 'so').map((o) => String((o as { row_key?: string }).row_key ?? o.so_doc_no));
    expect(new Set(soDocs).size).toBe(soDocs.length);
  });

  it('a set-aside Delivered dining SO, any item_group spelling, is counted under DINING, not its state chip', async () => {
    const r = await runBoard(deliveryPlanningBoardHandler, 'office', '?counts_only=1&state=OPEN', null, diningTables());
    const byRegion = (r.body as unknown as Body).counts_by_region!;
    const full = await board('?region=DINING&state=DELIVERED');
    expect(byRegion.DINING!.DELIVERED).toBe(full.orders.length);
    expect(byRegion.DINING!.ALL).toBe((await board('?region=DINING&state=ALL')).orders.length);
    expect(byRegion.KL!.DELIVERED).toBe((await board('?region=KL&state=DELIVERED')).orders.length);
  });
});
