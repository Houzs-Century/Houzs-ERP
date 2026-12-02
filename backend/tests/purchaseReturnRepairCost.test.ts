// A REPAIR return's repair-warehouse lot carries the cost its OUT consumed.
//
// Symptom (2990, 2990-PRT-2610-001): the lot minted in KL SERVICE for
// XAMMAR-L(LHF) read unit_cost_sen 0 although the PO price was RM 987.50, so
// stock at repair was valued RM 0.00 and would sell back at zero COGS. The
// repair IN was the OUT copied with a new warehouse and no cost.
//
// fakeSb has no FIFO trigger, so `withFifo` stands in for
// scm.fn_inventory_movement_fifo: an OUT consumes lots (batch first, then any)
// and records inventory_lot_consumptions; an IN opens a lot at its
// unit_cost_sen, or, when it names the OUT it reverses, at what that OUT took.
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { STOCK_TX_ROLLED_BACK, type StockTx, type StockTxClient } from '../src/scm/lib/stock-post-tx';
import {
  cancelPrAtomically, postCreatedPrAtomically, repairInsAtConsumedCost, type PrFlipResult,
} from '../src/scm/lib/purchase-return-stock';

const CO = 2;
type Sb = ReturnType<typeof fakeSb>;
type Lot = { cost: number; qty: number; batch?: string };

function tables(kind: 'REPAIR' | 'CREDIT', qtyReturned: number, lots: Lot[]): Record<string, Row[]> {
  return {
    purchase_returns: [
      { id: 'pr-1', return_number: '2990-PRT-1', company_id: CO, status: 'POSTED', kind, repair_warehouse_id: kind === 'REPAIR' ? 'w-svc' : null, supplier_replaces: true, grn_id: 'g-1' },
    ],
    purchase_return_items: [
      { id: 'pri-1', purchase_return_id: 'pr-1', company_id: CO, grn_item_id: 'gi-1', item_code: 'XAMMAR-L', material_name: 'Xammar L', qty_returned: qtyReturned, item_group: 'sofa', variants: null },
    ],
    grns: [{ id: 'g-1', status: 'POSTED', warehouse_id: 'w1', company_id: CO }],
    grn_items: [{ id: 'gi-1', grn_id: 'g-1', purchase_order_item_id: 'poi-1', qty_accepted: 3, returned_qty: 0, returned_closed_qty: 0, company_id: CO }],
    purchase_order_items: [{ id: 'poi-1', purchase_order_id: 'po-1', qty: 3, received_qty: 3 }],
    purchase_orders: [{ id: 'po-1', status: 'RECEIVED', received_at: '2026-10-01T00:00:00Z' }],
    warehouses: [
      { id: 'w1', code: 'KL', company_id: CO, is_default: true },
      { id: 'w-svc', code: 'KL SERVICE', company_id: CO, is_default: false },
    ],
    inventory_movements: [
      { id: 'm-grn', company_id: CO, movement_type: 'IN', warehouse_id: 'w1', item_code: 'XAMMAR-L', variant_key: '', batch_no: '2990-PO-1', qty: 3, product_name: 'Xammar L', unit_cost_sen: 98750, source_doc_type: 'GRN', source_doc_id: 'g-1', source_doc_no: '2990-GRN-1' },
    ],
    inventory_lots: lots.map((l, i) => ({
      id: `lot-${i + 1}`, warehouse_id: 'w1', item_code: 'XAMMAR-L', variant_key: '', batch_no: l.batch ?? '2990-PO-1',
      qty_received: l.qty, qty_remaining: l.qty, unit_cost_sen: l.cost, received_at: `2026-10-0${i + 1}T00:00:00Z`, company_id: CO,
    })),
    inventory_lot_consumptions: [],
  };
}

function withFifo(sb: Sb): Sb {
  const t = sb.tables;
  const consume = (m: Row) => {
    const open = (t.inventory_lots ?? [])
      .filter((l) => l.warehouse_id === m.warehouse_id && l.item_code === m.item_code && (l.variant_key ?? '') === (m.variant_key ?? '') && l.qty_remaining > 0)
      .sort((a, b) => Number(b.batch_no === m.batch_no) - Number(a.batch_no === m.batch_no) || String(a.received_at).localeCompare(String(b.received_at)));
    let need = Number(m.qty);
    let cost = 0;
    for (const l of open) {
      if (need <= 0) break;
      const take = Math.min(l.qty_remaining, need);
      l.qty_remaining -= take;
      need -= take;
      cost += take * l.unit_cost_sen;
      t.inventory_lot_consumptions!.push({ id: `c-${t.inventory_lot_consumptions!.length + 1}`, lot_id: l.id, movement_id: m.id, qty_consumed: take, unit_cost_sen: l.unit_cost_sen, total_cost_sen: take * l.unit_cost_sen });
    }
    m.total_cost_sen = cost;
    m.unit_cost_sen = Math.floor(cost / Number(m.qty));
  };
  const openLot = (m: Row) => {
    let qty = Number(m.qty);
    let cost = Number(m.unit_cost_sen ?? 0);
    if (m.reverses_movement_id) {
      const cs = t.inventory_lot_consumptions!.filter((c) => c.movement_id === m.reverses_movement_id);
      const q = cs.reduce((s, c) => s + c.qty_consumed, 0);
      qty = Math.min(qty, q);
      cost = q > 0 ? Math.floor(cs.reduce((s, c) => s + c.total_cost_sen, 0) / q) : 0;
      m.unit_cost_sen = cost;
    }
    if (qty > 0) {
      t.inventory_lots!.push({ id: `lot-${t.inventory_lots!.length + 1}`, warehouse_id: m.warehouse_id, item_code: m.item_code, variant_key: m.variant_key ?? '', batch_no: m.batch_no ?? null, qty_received: qty, qty_remaining: qty, unit_cost_sen: cost, received_at: `2026-11-${String(t.inventory_lots!.length + 10).padStart(2, '0')}T00:00:00Z`, movement_id: m.id, source_doc_type: m.source_doc_type, company_id: m.company_id });
    }
    m.total_cost_sen = qty * cost;
  };
  return {
    ...sb,
    from: (table: string) => {
      const q = sb.from(table);
      if (table !== 'inventory_movements') return q;
      return {
        ...q,
        insert: (payload: Row | Row[]) => {
          const before = t.inventory_movements!.length;
          const settled = Promise.resolve(q.insert(payload)).then((r: { error: unknown }) => {
            if (!r.error) for (const m of t.inventory_movements!.slice(before)) (m.movement_type === 'OUT' ? consume : openLot)(m);
            return r;
          });
          return { then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => settled.then(ok, ko) };
        },
      };
    },
  } as Sb;
}

function fakeTx(sb: Sb): StockTx {
  return (async (work: (tx: never) => Promise<{ ok: boolean }>) => {
    const before = JSON.parse(JSON.stringify(sb.tables)) as Record<string, Row[]>;
    const restore = () => { for (const k of Object.keys(sb.tables)) delete sb.tables[k]; Object.assign(sb.tables, before); };
    try {
      const out = await work(withFifo(sb) as never);
      if (!out.ok) restore();
      return out;
    } catch (e) {
      restore();
      return { ok: false, reason: STOCK_TX_ROLLED_BACK, status: 503, rolledBack: true, detail: String(e) };
    }
  }) as unknown as StockTx;
}

const flipCancel = async (t: StockTxClient): Promise<PrFlipResult> => {
  const { data, error } = await (t as unknown as Sb).from('purchase_returns').update({ status: 'CANCELLED' })
    .eq('id', 'pr-1').eq('company_id', CO).neq('status', 'CANCELLED').neq('status', 'COMPLETED').select('id').maybeSingle();
  return { data: (data as { id: string } | null) ?? null, error: (error as { message: string } | null) ?? null };
};

const H = { id: 'pr-1', return_number: '2990-PRT-1' };
const lotsIn = (sb: Sb, wh: string) => sb.tables.inventory_lots!.filter((l) => l.warehouse_id === wh);
const value = (sb: Sb, wh: string) => lotsIn(sb, wh).reduce((s, l) => s + l.qty_remaining * l.unit_cost_sen, 0);
const repairIns = (sb: Sb) => sb.tables.inventory_movements!.filter((m) => m.source_doc_type === 'PURCHASE_RETURN' && m.movement_type === 'IN' && m.warehouse_id === 'w-svc');

async function post(sb: Sb) {
  return postCreatedPrAtomically(fakeTx(sb), sb, H, 'g-1', CO, 'u1', ['gi-1']);
}

describe('a REPAIR return mints the repair-warehouse lot at the cost the OUT consumed', () => {
  test('one lot: the repair lot and its IN carry the PO cost, not 0', async () => {
    const sb = fakeSb(tables('REPAIR', 1, [{ cost: 98750, qty: 3 }]));
    expect(await post(sb)).toMatchObject({ ok: true, wrote: true });
    expect(lotsIn(sb, 'w-svc')).toEqual([expect.objectContaining({ qty_remaining: 1, unit_cost_sen: 98750, batch_no: '2990-PO-1' })]);
    expect(repairIns(sb)).toEqual([expect.objectContaining({ qty: 1, unit_cost_sen: 98750 })]);
    expect(value(sb, 'w1') + value(sb, 'w-svc')).toBe(3 * 98750);
  });

  test('two lots at two costs: one repair lot per cost, so no lot gets a blended price', async () => {
    const sb = fakeSb(tables('REPAIR', 2, [{ cost: 98750, qty: 1 }, { cost: 100000, qty: 2 }]));
    expect(await post(sb)).toMatchObject({ ok: true });
    const svc = lotsIn(sb, 'w-svc').map((l) => [l.qty_remaining, l.unit_cost_sen]).sort();
    expect(svc).toEqual([[1, 100000], [1, 98750]].sort());
    expect(value(sb, 'w-svc')).toBe(98750 + 100000);
    expect(value(sb, 'w1') + value(sb, 'w-svc')).toBe(98750 + 2 * 100000);
  });

  test('a short OUT puts the residual in at the average of what it consumed, never 0', async () => {
    const sb = fakeSb(tables('REPAIR', 2, [{ cost: 98750, qty: 1 }]));
    expect(await post(sb)).toMatchObject({ ok: true });
    expect(repairIns(sb)).toEqual([expect.objectContaining({ qty: 2, unit_cost_sen: 98750 })]);
  });

  test('cancelling it puts every unit back in the source at its own cost and empties the repair warehouse', async () => {
    const sb = fakeSb(tables('REPAIR', 2, [{ cost: 98750, qty: 1 }, { cost: 100000, qty: 2 }]));
    expect(await post(sb)).toMatchObject({ ok: true });
    const res = await cancelPrAtomically(fakeTx(sb), 'pr-1', 'u1', flipCancel);
    expect(res).toMatchObject({ ok: true });
    expect(lotsIn(sb, 'w-svc').reduce((s, l) => s + l.qty_remaining, 0)).toBe(0);
    expect(lotsIn(sb, 'w1').reduce((s, l) => s + l.qty_remaining, 0)).toBe(3);
    expect(value(sb, 'w1')).toBe(98750 + 2 * 100000);
  });
});

describe('a CREDIT return is unchanged', () => {
  test('one OUT, no IN anywhere, nothing minted outside the source', async () => {
    const sb = fakeSb(tables('CREDIT', 1, [{ cost: 98750, qty: 3 }]));
    expect(await post(sb)).toMatchObject({ ok: true, wrote: true });
    const prMoves = sb.tables.inventory_movements!.filter((m) => m.source_doc_type === 'PURCHASE_RETURN');
    expect(prMoves.map((m) => [m.movement_type, m.warehouse_id, m.qty])).toEqual([['OUT', 'w1', 1]]);
    expect(lotsIn(sb, 'w-svc')).toEqual([]);
    expect(value(sb, 'w1')).toBe(2 * 98750);
  });
});

describe('repairInsAtConsumedCost', () => {
  const out = { id: 'o1', warehouse_id: 'w1', item_code: 'X', variant_key: '', product_name: 'X', qty: 3, batch_no: 'B1', source_doc_id: 'pr', source_doc_no: 'PRT' };
  test('groups consumptions by cost and keeps the batch', () => {
    const rows = repairInsAtConsumedCost([out], [
      { movement_id: 'o1', qty_consumed: 1, unit_cost_sen: 500 },
      { movement_id: 'o1', qty_consumed: 2, unit_cost_sen: 700 },
    ], 'svc', 'u');
    expect(rows.map((r) => [r.warehouse_id, r.qty, r.unit_cost_sen, r.batch_no])).toEqual([['svc', 1, 500, 'B1'], ['svc', 2, 700, 'B1']]);
  });
  test('nothing consumed leaves the full qty at 0: there is no cost to carry', () => {
    expect(repairInsAtConsumedCost([out], [], 'svc', 'u').map((r) => [r.qty, r.unit_cost_sen])).toEqual([[3, 0]]);
  });
});
