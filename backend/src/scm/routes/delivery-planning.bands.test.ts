// GET /delivery-planning in date bands (owner 2026-11-10), counts_only, and a
// driver's board built from their own jobs only. Accuracy is the owner's top
// concern, so every assertion compares against the board AS IT WAS:
//
// __fixtures__/dp-board-before.json is the response of the pre-change handler
// (origin/main 417001a0a, with its own delivery-planning-board-reads.ts) on the
// fixture in delivery-planning.bands.fixture.ts, clock fixed at 2026-11-10. It was
// produced by importing that handler from a temporary copy and calling runBoard()
// for each key; it is data, not a guess. Regenerate it the same way whenever the
// fixture changes. Regenerated 2026-11-10 with the current handler for the
// Overdue-from-the-delivery-day rule: SO-OPEN-2 (due in 2 days) is now
// PENDING_DELIVERY, nothing else moved. Regenerated 2026-11-13 for the Sales
// Exemption Expiry rule: SO-OPEN-OLD, SO-EDGE-15 and SO-AMEND-NEAR (ready, their
// expiry - the original delivery date - already past) move from PENDING_SCHEDULE
// to OVERDUE, so they lose the Pending Schedule stamp and arrangement_stage; the
// counts go PENDING_SCHEDULE 8 -> 5, OVERDUE 0 -> 3. Nothing else moved.
// Regenerated 2026-11-17 for "ready is Pending Schedule, Overdue is not ready on
// or past the due day": those three go back to PENDING_SCHEDULE. Nothing else moved.
// 2026-11-18: every row gains dp_from_name (null here; a DP job's origin). Nothing else moved.
// 2026-12-09: an ASSR delivery leg gains method_unset (true here — ASSR-001 has no
// method chosen; ASSR-only, so SO/DP/project rows are unchanged). Nothing else moved.
// 2026-12-15: every row gains customer_deliver_by_date (null here; Deliver Before). Nothing else moved.
// 2026-12-17 (HC-0295): only a contacted SO is stamped. No fixture SO has a Delivery Status, so every
// delivery_state_override goes to null except SO-AMEND-NEAR (confirmed date). States and counts did not move.
// 2026-12-22: every row gains so_note (null here; the SO's own note, office only). Nothing else moved.
// 2026-12-22: SO-DEL-LATE has two delivery orders, so it is two rows and two in every Delivered count. Nothing else moved.
// 2026-12-28: every row gains city (the DP job's own; null on the rest here), for the driver's navigation buttons. Nothing else moved.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import before from './__fixtures__/dp-board-before.json';
import { deliveryPlanningBoardHandler } from './delivery-planning';
import { FIXED_NOW, fixtureTables, runBoard, so, line, dO, type Caller } from './delivery-planning.bands.fixture';
import { bandHeaderOr, bandOf, parseBand } from '../lib/delivery-board-window';

type Order = { so_doc_no: string; row_type: string; delivery_state: string } & Record<string, unknown>;
type Body = { orders: Order[]; counts: Record<string, number>; band?: { page_count: number }; counts_by_region?: Record<string, Record<string, number>> } & Record<string, unknown>;
const old = before as unknown as Record<string, Body>;

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(FIXED_NOW); });
afterAll(() => { vi.useRealTimers(); });

const board = async (qs: string, caller: Caller = 'office') => {
  const r = await runBoard(deliveryPlanningBoardHandler, caller, qs);
  expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
  return r.body as Body;
};

async function allBands(qs: string, caller: Caller = 'office'): Promise<Order[][]> {
  const out: Order[][] = [];
  for (let band = 1; band <= 5; band += 1) {
    const rows: Order[] = [];
    for (let page = 0, pages = 1; page < pages; page += 1) {
      const r = await board(`?band=${band}&page=${page}${qs}`, caller);
      rows.push(...r.orders);
      pages = r.band?.page_count ?? 0;
    }
    out.push(rows);
  }
  return out;
}
const byKey = (rows: Order[]) => Object.fromEntries(rows.map((o) => [`${o.row_type}:${String(o.row_key ?? o.so_doc_no)}`, o]));

describe('no band = the whole board, as before', () => {
  it('dispatcher ALL, OPEN and a region are byte-identical', async () => {
    expect(await board('')).toEqual(old.office_all);
    expect(await board('?state=OPEN')).toEqual(old.office_open);
    expect(await board('?region=KL')).toEqual(old.office_kl);
  });
  it('driver board (own jobs picked before the per-order reads) is byte-identical', async () => {
    expect(await board('?region=ALL&state=ALL', 'driver')).toEqual(old.driver_all);
    expect(await board('?state=OPEN', 'driver')).toEqual(old.driver_open);
  });
});

describe('city = the town the navigation buttons send with the street', () => {
  it('an SO row carries its own city, on the driver board too', async () => {
    const t = fixtureTables();
    for (const r of t.mfg_sales_orders!) r.city = 'Ampang';
    for (const caller of ['office', 'driver'] as const) {
      const { orders } = (await runBoard(deliveryPlanningBoardHandler, caller, '', null, t)).body as Body;
      const cities = orders.filter((o) => o.row_type === 'so').map((o) => o.city);
      expect(new Set(cities)).toEqual(new Set(['Ampang']));
    }
  });
});

describe('so_note = the SO header note, read only', () => {
  const noted = () => {
    const t = fixtureTables();
    t.mfg_sales_orders = t.mfg_sales_orders!.map((r) => (r.doc_no === 'SO-DEL-RECENT' ? { ...r, note: ' Call the guard house first ', dp_remark: 'Logistics text', remark4: 'Done Scheduling' }
      : r.doc_no === 'SO-OPEN-1' ? { ...r, note: '   ' } : r));
    const mine = t.delivery_orders!.find((d) => d.so_doc_no === 'SO-DEL-RECENT')!;
    t.delivery_orders!.push({ ...mine, id: 'd-second', do_number: 'DO-second' });
    return t;
  };
  const read = async (caller: Caller, tables: ReturnType<typeof fixtureTables>, qs = '') =>
    ((await runBoard(deliveryPlanningBoardHandler, caller, qs, null, tables)).body as Body).orders;

  it('each row of an SO with two DOs carries its note; blank and non-SO rows are null; Remarks is untouched', async () => {
    const rows = await read('office', noted());
    const hit = rows.filter((o) => o.so_doc_no === 'SO-DEL-RECENT');
    expect(hit.map((o) => (o.delivery_orders as unknown[]).length)).toEqual([1, 1]);
    for (const o of hit) expect(o).toMatchObject({ so_note: 'Call the guard house first', dp_remark: 'Logistics text' });
    expect(rows.find((o) => o.so_doc_no === 'SO-OPEN-1')!.so_note).toBeNull();
    const others = rows.filter((o) => o.row_type !== 'so');
    expect(new Set(others.map((o) => o.row_type))).toEqual(new Set(['assr', 'dp', 'project']));
    for (const o of others) expect(o.so_note).toBeNull();
  });

  it('the one-order refresh of the 30 s poll (?docs=) carries an edited note', async () => {
    const t = noted();
    t.mfg_sales_orders!.find((r) => r.doc_no === 'SO-DEL-RECENT')!.note = 'Lift is broken';
    expect((await read('office', t, '?docs=SO-DEL-RECENT')).map((o) => o.so_note)).toEqual(['Lift is broken', 'Lift is broken']);
  });

  it('a driver board never receives the note', async () => {
    const t = noted();
    for (const r of t.mfg_sales_orders!) r.note = 'Office only';
    const rows = await read('driver', t);
    expect(rows.some((o) => o.row_type === 'so')).toBe(true);
    for (const o of rows) expect(o.so_note).toBeNull();
  });
});

describe('date bands', () => {
  it('each row lands in its band by effective date, both sides of today', async () => {
    const bands = await allBands('');
    expect(bands.map((rows) => rows.map((o) => o.so_doc_no).sort())).toEqual([
      ['ASSR-001#delivery', 'DP:5', 'PRJ:10#SETUP', 'SO-AMEND-NEAR', 'SO-DEL-RECENT', 'SO-EDGE-15', 'SO-OPEN-1', 'SO-OPEN-2'],
      ['SO-DEL-15', 'SO-DEL-16', 'SO-EDGE-16F'],
      ['SO-DEL-45', 'SO-DEL-AMENDED'],
      ['SO-DEL-75'],
      ['PRJ:10#DISMANTLE', 'SO-DEL-LATE', 'SO-DEL-LATE', 'SO-DEL-NODO', 'SO-DEL-OLD', 'SO-FAR', 'SO-NODATE', 'SO-OPEN-OLD'],
    ]);
  });

  it('bands 1-5 together are exactly the old full board (state=ALL)', async () => {
    const union = (await allBands('')).flat();
    expect(union).toHaveLength(old.office_all!.orders.length);
    expect(byKey(union)).toEqual(byKey(old.office_all!.orders));
  });

  it('bands 1-5 with state=OPEN are exactly the old OPEN board', async () => {
    const union = (await allBands('&state=OPEN')).flat();
    expect(byKey(union)).toEqual(byKey(old.office_open!.orders));
  });

  it('a driver\'s bands together are exactly their old board', async () => {
    const union = (await allBands('', 'driver')).flat();
    expect(byKey(union)).toEqual(byKey(old.driver_all!.orders));
  });

  it('band 1 filters in the header query: no full SO scan', () => {
    expect(bandHeaderOr(1, '2026-11-10')).toBe(
      'and(amended_delivery_date.gte.2026-10-26,amended_delivery_date.lte.2026-11-25),and(amended_delivery_date.is.null,customer_delivery_date.gte.2026-10-26,customer_delivery_date.lte.2026-11-25)',
    );
  });

  it('a page past the end has no rows, and sub-board rows ride page 0 only', async () => {
    const r = await board('?band=1&page=1');
    expect(r.orders).toEqual([]);
  });

  it('band edges', () => {
    expect(bandOf('2026-10-26', '2026-11-10')).toBe(1);
    expect(bandOf('2026-11-25', '2026-11-10')).toBe(1);
    expect(bandOf('2026-11-26', '2026-11-10')).toBe(2);
    expect(bandOf('2026-10-25', '2026-11-10')).toBe(2);
    expect(bandOf('2026-08-12', '2026-11-10')).toBe(4);
    expect(bandOf('2026-08-11', '2026-11-10')).toBe(5);
    expect(bandOf(null, '2026-11-10')).toBe(5);
  });
});

describe('counts_only', () => {
  it('gives the old tab counts for every region, before any rows load', async () => {
    const r = await board('?counts_only=1');
    expect(r.orders).toBeUndefined();
    expect(r.counts_by_region?.ALL).toEqual(old.office_all!.counts);
    expect(r.counts_by_region?.KL).toEqual(old.office_kl!.counts);
  });
});

describe('board GETs in bands never write', () => {
  const stampedIn = (tables: ReturnType<typeof fixtureTables>) =>
    tables.mfg_sales_orders!.filter((r) => r.delivery_state === 'PENDING_SCHEDULE').map((r) => String(r.doc_no)).sort();

  it('every band and page writes nothing, yet shows the stamp on its rows', async () => {
    const tables = fixtureTables();
    const before = stampedIn(tables);
    const shown: Order[] = [];
    for (let band = 1; band <= 5; band += 1) {
      const r = await runBoard(deliveryPlanningBoardHandler, 'office', `?band=${band}&page=0`, null, tables);
      expect(r.status).toBe(200);
      shown.push(...(r.body as Body).orders);
    }
    expect(stampedIn(tables)).toEqual(before);
    const ps = shown.filter((o) => o.row_type === 'so' && o.delivery_state === 'PENDING_SCHEDULE');
    expect(ps.length).toBeGreaterThan(0);
    const contacted = new Set(['SO-AMEND-NEAR']);
    for (const o of ps) expect(o.delivery_state_override).toBe(contacted.has(o.so_doc_no) ? 'PENDING_SCHEDULE' : null);
  });

  it('counts_only (fired with band 1) writes the stamp for every band', async () => {
    const tables = fixtureTables();
    expect((await runBoard(deliveryPlanningBoardHandler, 'office', '?counts_only=1', null, tables)).status).toBe(200);
    const expected = old.office_all!.orders
      .filter((o) => o.row_type === 'so' && o.delivery_state_override === 'PENDING_SCHEDULE').map((o) => o.so_doc_no).sort();
    expect(expected).toEqual(['SO-AMEND-NEAR']);
    expect(stampedIn(tables)).toEqual(expected);
  });
});

describe('parameters', () => {
  it('band needs 1-5 and a page', async () => {
    for (const qs of ['?band=1', '?page=0', '?band=6&page=0', '?band=x&page=0']) {
      expect((await runBoard(deliveryPlanningBoardHandler, 'office', qs)).status, qs).toBe(400);
    }
    expect(parseBand(undefined, undefined)).toBeNull();
  });
});

describe('DP_BOARD_SOURCE (lib/delivery-board-source.ts) with no Postgres reachable', () => {
  for (const source of ['sql', 'shadow']) {
    it(`${source}: whole board, OPEN, driver and counts_only are unchanged`, async () => {
      const run = async (qs: string, caller: Caller = 'office') => {
        const r = await runBoard(deliveryPlanningBoardHandler, caller, qs, source);
        expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
        return r.body as Body;
      };
      expect(await run('')).toEqual(old.office_all);
      expect(await run('?state=OPEN')).toEqual(old.office_open);
      expect(await run('?region=ALL&state=ALL', 'driver')).toEqual(old.driver_all);
      expect((await run('?counts_only=1')).counts_by_region?.ALL).toEqual(old.office_all!.counts);
    });
  }
});

// A lorry account's DOs are crewed to WHOEVER drives that day, not to the account's
// own driver id, so planBoardSoRows (which pre-picks a self scope's own SO docs) must
// match by the login's lorry plate too — else every plate-crewed SO delivery was
// dropped before applyDeliveryRowScope could keep it (owner 2026-11-28; the trip rows
// came through on a different path, which is why only those showed).
describe('a lorry account sees its plate\'s SO deliveries', () => {
  const withPlateDelivery = () => {
    const tables = fixtureTables();
    tables.drivers!.push({ id: 'drv-lorry', user_id: 88, name: 'VXX9' });
    tables.mfg_sales_orders!.push(so('SO-PLATE', 'CONFIRMED', '2026-11-12'));
    tables.mfg_sales_order_items!.push(line('SO-PLATE'));
    tables.delivery_orders!.push(dO('d-plate', 'SO-PLATE', 'LOADED', null, 'drv-other'));
    tables.delivery_order_crew!.push({
      do_id: 'd-plate', driver_1_id: 'drv-other', driver_2_id: null, helper_1_id: null, helper_2_id: null,
      driver_1_name: 'Someone Else', driver_1_ic: null, driver_1_contact: null, driver_2_name: null,
      helper_1_name: null, helper_2_name: null, lorry_plate: 'VXX9',
    });
    return tables;
  };
  const soDocs = (b: Body) => b.orders.filter((o) => o.row_type === 'so').map((o) => o.so_doc_no);

  it('builds a DO crewed to ANOTHER driver but on the login plate', async () => {
    const r = await runBoard(deliveryPlanningBoardHandler, 'lorry', '?region=ALL&state=ALL', null, withPlateDelivery());
    expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
    expect(soDocs(r.body as Body)).toContain('SO-PLATE');
  });

  it('does not give that plate row to an in-house driver (no plate)', async () => {
    const r = await runBoard(deliveryPlanningBoardHandler, 'driver', '?region=ALL&state=ALL', null, withPlateDelivery());
    expect(r.status).toBe(200);
    expect(soDocs(r.body as Body)).not.toContain('SO-PLATE');
  });
});

describe('manual DP jobs past 1,000', () => {
  it('every job reaches the board (the read used to stop at .limit(1000))', async () => {
    const tables = fixtureTables();
    const base = tables.dp_orders![0]!;
    tables.dp_orders = Array.from({ length: 1205 }, (_, i) => ({ ...base, id: i + 1, dp_no: `DP-${i + 1}`, status: i % 2 ? 'DELIVERED' : 'PENDING' }));
    const r = await runBoard(deliveryPlanningBoardHandler, 'office', '', null, tables);
    expect(r.status).toBe(200);
    const dp = (r.body as Body).orders.filter((o) => o.row_type === 'dp');
    expect(dp).toHaveLength(1205);
    expect(new Set(dp.map((o) => o.so_doc_no)).size).toBe(1205);
  });
});
