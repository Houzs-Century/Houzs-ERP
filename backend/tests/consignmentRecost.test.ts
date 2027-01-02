import { beforeEach, describe, expect, test, vi } from 'vitest';

const restamped: string[] = [];
vi.mock('../src/scm/routes/delivery-orders-mfg', () => ({
  restampDoActualCost: async (_sb: unknown, doId: string) => { restamped.push(doId); },
}));

const { consignmentLotCosts, recostConsignmentForPi } = await import('../src/scm/lib/consignment-recost');
const { transferLotCost } = await import('../src/scm/lib/lot-reprice');

type Row = Record<string, any>;
type Db = Record<string, Row[]>;

class Q {
  private preds: Array<(r: Row) => boolean> = [];
  private patch: Row | null = null;
  constructor(private rows: Row[]) {}
  select() { return this; }
  update(v: Row) { this.patch = v; return this; }
  eq(c: string, v: unknown) { this.preds.push((r) => r[c] === v); return this; }
  order() { return this; }
  range() { return this; }
  in(c: string, v: unknown[]) { this.preds.push((r) => v.includes(r[c])); return this; }
  not(c: string, op: string, v: unknown) {
    if (op === 'is' && v === null) this.preds.push((r) => r[c] !== null && r[c] !== undefined);
    return this;
  }
  private run() {
    const hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this.patch) for (const r of hit) Object.assign(r, this.patch);
    return hit;
  }
  maybeSingle() { return Promise.resolve({ data: this.run()[0] ?? null, error: null }); }
  then(res: (v: any) => any, rej?: (e: any) => any) { return Promise.resolve({ data: this.run(), error: null }).then(res, rej); }
}
const fakeSb = (db: Db) => ({ from: (t: string) => new Q((db[t] ||= [])) });

const siRestamped: string[] = [];
const restampSi = async (_sb: unknown, doId: string) => { siRestamped.push(doId); };

function world(piStatus: string, piPrice = 1200): Db {
  return {
    purchase_consignment_receives: [{ id: 'pcr1', receive_number: 'HC-PCR-1', company_id: null, warehouse_id: 'X' }],
    purchase_consignment_receive_items: [{ pc_receive_id: 'pcr1', item_code: 'A', item_group: null, variants: null, unit_price_sen: 1000, qty_accepted: 2 }],
    consignment_supplier_billings: [{ pc_receive_id: 'pcr1', purchase_invoice_id: 'pi1' }],
    purchase_invoices: [{ id: 'pi1', status: piStatus, exchange_rate: 1 }],
    purchase_invoice_items: [{ purchase_invoice_id: 'pi1', item_code: 'A', item_group: null, variants: null, qty: 1, unit_price_sen: piPrice, notes: 'Consignment sold: HC-PCR-1 / HC-DO-1' }],
    inventory_lots: [
      { id: 'L1', source_doc_type: 'PC_RECEIVE', source_doc_id: 'pcr1', item_code: 'A', variant_key: '', batch_no: 'HC-PCO-1', qty_received: 2, movement_id: 'MIN1', unit_cost_sen: 1000 },
      { id: 'L2', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'T1', item_code: 'A', variant_key: '', batch_no: 'HC-PCO-1', qty_received: 2, movement_id: 'MIN2', unit_cost_sen: 1000 },
    ],
    inventory_movements: [
      { id: 'MIN1', movement_type: 'IN', source_doc_type: 'PC_RECEIVE', source_doc_id: 'pcr1', unit_cost_sen: 1000, total_cost_sen: 2000 },
      { id: 'MT', movement_type: 'OUT', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'T1', unit_cost_sen: 1000, total_cost_sen: 2000 },
      { id: 'MIN2', movement_type: 'IN', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'T1', unit_cost_sen: 1000, total_cost_sen: 2000 },
      { id: 'MD', movement_type: 'OUT', source_doc_type: 'DO', source_doc_id: 'do1', unit_cost_sen: 1000, total_cost_sen: 1000 },
    ],
    inventory_lot_consumptions: [
      { id: 'C1', lot_id: 'L1', movement_id: 'MT', qty_consumed: 2, unit_cost_sen: 1000, total_cost_sen: 2000 },
      { id: 'C2', lot_id: 'L2', movement_id: 'MD', qty_consumed: 1, unit_cost_sen: 1000, total_cost_sen: 1000 },
    ],
    delivery_orders: [{ id: 'do1', status: 'DELIVERED' }],
  };
}
const byId = (db: Db, t: string, id: string) => db[t]!.find((r) => r.id === id)!;

beforeEach(() => { restamped.length = 0; siRestamped.length = 0; });

describe('supplier consignment cost follows the posted Purchase Invoice (owner 2026-12-07)', () => {
  test('a posted PI re-prices the PC Receive lot, the lot a Stock Transfer moved it into, and the DO that shipped it', async () => {
    const db = world('POSTED');
    await recostConsignmentForPi(fakeSb(db), 'pi1', restampSi);
    expect(byId(db, 'inventory_lots', 'L1').unit_cost_sen).toBe(1200);
    expect(byId(db, 'inventory_lots', 'L2').unit_cost_sen).toBe(1200);
    expect(byId(db, 'inventory_movements', 'MT').total_cost_sen).toBe(2400);
    expect(byId(db, 'inventory_movements', 'MD').total_cost_sen).toBe(1200);
    expect(byId(db, 'inventory_lot_consumptions', 'C2').total_cost_sen).toBe(1200);
    expect(restamped).toEqual(['do1']);
    expect(siRestamped).toEqual(['do1']);
  });

  test('a Draft PI changes nothing: the cost stays the PC Receive price', async () => {
    const db = world('DRAFT');
    await recostConsignmentForPi(fakeSb(db), 'pi1', restampSi);
    expect(byId(db, 'inventory_lots', 'L1').unit_cost_sen).toBe(1000);
    expect(byId(db, 'inventory_lots', 'L2').unit_cost_sen).toBe(1000);
    expect(restamped).toEqual([]);
  });

  test('cancelling the PI puts the cost back to the PC Receive price', async () => {
    const db = world('POSTED');
    await recostConsignmentForPi(fakeSb(db), 'pi1', restampSi);
    byId(db, 'purchase_invoices', 'pi1').status = 'CANCELLED';
    await recostConsignmentForPi(fakeSb(db), 'pi1', restampSi);
    expect(byId(db, 'inventory_lots', 'L1').unit_cost_sen).toBe(1000);
    expect(byId(db, 'inventory_lots', 'L2').unit_cost_sen).toBe(1000);
    expect(byId(db, 'inventory_movements', 'MD').total_cost_sen).toBe(1000);
  });

  test('a cancelled DO keeps its cost', async () => {
    const db = world('POSTED');
    byId(db, 'delivery_orders', 'do1').status = 'CANCELLED';
    await recostConsignmentForPi(fakeSb(db), 'pi1', restampSi);
    expect(byId(db, 'inventory_movements', 'MD').total_cost_sen).toBe(1000);
    expect(restamped).toEqual([]);
  });
});

describe('consignmentLotCosts', () => {
  const rl = [{ item_code: 'A', item_group: null, variants: null, unit_price_sen: 1000, qty_accepted: 2 }];
  const key = () => '';
  test('an invoice that bills two PC Receives prices this one only on lines naming it', () => {
    const lines = [
      { purchase_invoice_id: 'pi1', item_code: 'A', item_group: null, variants: null, qty: 1, unit_price_sen: 1500, notes: 'Consignment sold: HC-PCR-2 / HC-DO-9' },
      { purchase_invoice_id: 'pi1', item_code: 'A', item_group: null, variants: null, qty: 1, unit_price_sen: 1100, notes: 'Consignment sold: HC-PCR-1 / HC-DO-1' },
    ];
    const out = consignmentLotCosts('HC-PCR-1', rl, [{ id: 'pi1', status: 'POSTED', exchange_rate: 1 }], lines, new Map([['pi1', 2]]), key);
    expect(out.get('A::')).toBe(1100);
  });
  test('a foreign-currency PI is costed in MYR', () => {
    const lines = [{ purchase_invoice_id: 'pi1', item_code: 'A', item_group: null, variants: null, qty: 1, unit_price_sen: 300, notes: null }];
    const out = consignmentLotCosts('HC-PCR-1', rl, [{ id: 'pi1', status: 'POSTED', exchange_rate: 4.5 }], lines, new Map([['pi1', 1]]), key);
    expect(out.get('A::')).toBe(1350);
  });
});

describe('transferLotCost', () => {
  test('only the units that came from the re-priced lot move', () => {
    expect(transferLotCost(4, 1000, 2, 1200)).toBe(1100);
    expect(transferLotCost(2, 1000, 5, 1200)).toBe(1200);
  });
});
