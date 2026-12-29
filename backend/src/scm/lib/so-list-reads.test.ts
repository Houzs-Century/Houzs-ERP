import { describe, expect, it } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';
import { buildSoListRows, type SoListRow } from './so-list-rows';
import { attachSoLines } from './so-list-lines';

const day = '2026-12-02';
const world = (): Record<string, Row[]> => ({
  mfg_sales_orders: [
    { doc_no: 'SO-1', company_id: 1, status: 'CONFIRMED', linked_ac_docno: 'AC-1', on_hold: true, hold_reason: 'wait', salesperson_id: 'st1' },
    { doc_no: 'SO-2', company_id: 1, status: 'CONFIRMED', linked_ac_docno: null, salesperson_id: null },
  ],
  mfg_sales_order_items: [
    { id: 'l1', doc_no: 'SO-1', company_id: 1, line_no: 1, item_code: 'SOFA-A', item_group: 'SOFA', qty: 2, cancelled: false, stock_status: 'READY', warehouse_id: 'w1', created_at: day },
    { id: 'l2', doc_no: 'SO-1', company_id: 1, line_no: 2, item_code: 'FEE', item_group: 'SERVICE', qty: 1, cancelled: false, stock_status: 'READY', warehouse_id: 'w1', created_at: day },
    { id: 'l3', doc_no: 'SO-1', company_id: 1, line_no: 3, item_code: 'OLD', item_group: 'SOFA', qty: 1, cancelled: true, stock_status: 'PENDING', warehouse_id: 'w1', created_at: day },
    { id: 'l4', doc_no: 'SO-2', company_id: 1, line_no: 1, item_code: 'BED-A', item_group: 'BEDFRAME', qty: 1, cancelled: false, stock_status: 'PENDING', warehouse_id: 'w1', created_at: day },
  ],
  delivery_orders: [
    { id: 'd1', so_doc_no: 'SO-1', do_number: 'DO-1', status: 'DELIVERED', company_id: 1, do_date: day, created_at: day },
    { id: 'd2', so_doc_no: 'SO-1', do_number: 'DO-2', status: 'CANCELLED', company_id: 1, do_date: day, created_at: day },
    { id: 'd3', so_doc_no: 'SO-9', do_number: 'DO-3', status: 'DRAFT', company_id: 1, do_date: day, created_at: day },
  ],
  delivery_order_items: [
    { id: 'di1', so_item_id: 'l1', delivery_order_id: 'd1', qty: 1, item_code: 'SOFA-A', item_group: 'SOFA', company_id: 1, parent: { status: 'DELIVERED' } },
    { id: 'di2', so_item_id: 'l2', delivery_order_id: 'd1', qty: 1, item_code: 'FEE', item_group: 'SERVICE', company_id: 1, parent: { status: 'DELIVERED' } },
    { id: 'di3', so_item_id: 'l1', delivery_order_id: 'd2', qty: 1, item_code: 'SOFA-A', item_group: 'SOFA', company_id: 1, parent: { status: 'CANCELLED' } },
    { id: 'di4', so_item_id: 'l4', delivery_order_id: 'd3', qty: 1, item_code: 'BED-A', item_group: 'BEDFRAME', company_id: 1, parent: { status: 'DRAFT' } },
  ],
  delivery_returns: [{ id: 'r1', delivery_order_id: 'd1', return_number: 'DR-1', return_date: day, created_at: day, status: 'CANCELLED', company_id: 1 }],
  sales_invoices: [{ id: 'si1', so_doc_no: 'SO-1', invoice_number: 'SI-1', invoice_date: '2026-12-03', created_at: day, status: 'POSTED', company_id: 1 }],
  purchase_order_items: [
    { id: 'pi1', so_item_id: 'l1', purchase_order_id: 'p1', delivery_date: day, company_id: 1 },
    { id: 'pi2', so_item_id: 'l1', purchase_order_id: 'p2', delivery_date: '2026-12-01', company_id: 1 },
  ],
  purchase_orders: [{ id: 'p1', po_number: 'PO-1', status: 'SUBMITTED', company_id: 1 }, { id: 'p2', po_number: 'PO-2', status: 'CANCELLED', company_id: 1 }],
  warehouses: [{ id: 'w1', code: 'KL', name: 'KL' }],
  staff: [{ id: 'st1', name: 'Ann' }],
  mfg_sales_order_payments: [], delivery_return_items: [], supplier_material_bindings: [], mfg_products: [], inventory_movements: [],
  inventory_lot_consumptions: [], inventory_lots: [], document_cancel_requests: [], sales_orders: [], app_config: [],
});

function setup() {
  const base = fakeSb(world());
  const reads: string[] = [];
  const sb = { from: (t: string) => { reads.push(t); return base.from(t); }, schema: () => sb, rpc: base.rpc } as unknown as Parameters<typeof buildSoListRows>[0];
  const vars: Record<string, unknown> = { companyId: 1, supabase: sb, houzsUser: { id: 7, permissions_set: new Set(['*']) } };
  const c = { env: {}, get: (k: string) => vars[k] } as unknown as Parameters<typeof buildSoListRows>[1];
  const rows = world().mfg_sales_orders!.map((r) => ({ ...r })) as SoListRow[];
  return { sb, c, rows, times: (t: string) => reads.filter((x) => x === t).length };
}

describe('the sales order list reads each document once', () => {
  it('asks for the orders\' invoices, returns, headers and staff one time each', async () => {
    const { sb, c, rows, times } = setup();
    expect((await attachSoLines(sb, c, rows, await buildSoListRows(sb, c, rows, { lines: true }))).error).toBeNull();
    for (const t of ['sales_invoices', 'delivery_returns', 'mfg_sales_orders', 'staff', 'supplier_material_bindings']) expect([t, times(t)]).toEqual([t, 1]);
    expect(times('purchase_orders')).toBe(0);
  });

  it('shows the same row and lines as reading every part on its own', async () => {
    const a = setup();
    const prior = await buildSoListRows(a.sb, a.c, a.rows, { lines: true });
    expect((await attachSoLines(a.sb, a.c, a.rows, prior)).error).toBeNull();
    const b = setup();
    await buildSoListRows(b.sb, b.c, b.rows, { lines: false });
    expect((await attachSoLines(b.sb, b.c, b.rows, null)).error).toBeNull();
    expect(a.rows).toEqual(b.rows);
    const [first, second] = a.rows as Array<SoListRow & { lines: Row[]; card_facts: Row }>;
    expect(first).toMatchObject({ lifecycle_state: 'invoiced', current_doc_no: 'SI-1', do_nos: ['DO-1'], converted_po_nos: ['PO-1'], has_children: true });
    expect(first!.card_facts).toMatchObject({ on_hold: true, hold_reason: 'wait', returned: false, last_do: { number: 'DO-1' }, service_lines: [{ item_code: 'FEE', done: true }] });
    expect(first!.lines.map((l) => l.id)).toEqual(['l1', 'l2', 'l3']);
    expect(first!.lines[0]).toMatchObject({ do_nos: ['DO-1'], po_nos: ['PO-1'], po_delivery_date: day, delivered_qty: 1, remaining_qty: 1 });
    expect(second!.lines[0]).toMatchObject({ do_nos: ['DO-3'], on_delivery_order_qty: 1 });
  });
});
