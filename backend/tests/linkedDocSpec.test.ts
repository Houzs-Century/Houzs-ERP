/* Owner 2026-12-03: changing a PO or SO line's spec asks about the linked
 * document, and says the goods will not match if it is not changed. These run
 * the real gate reads over the PostgREST fake. */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  amendmentSpecChangedLineIds,
  linkedPoGate,
  linkedPoLinesOfSoLines,
  linkedSoGate,
  linkedSoLinesDiffering,
  soVariantsFollowingPo,
  updateLinkedSoLines,
} from '../src/scm/lib/linked-doc-spec';
import { makeFakePostgrest, type Row } from './fakePostgrest';

const CO = 1;
const OTHER = 2;
const SO = 'HC-SO-2612-001';
const SKU = 'JAGER-3S';

const soLine = (id: string, variants: Row, extra: Partial<Row> = {}): Row => ({
  id, doc_no: SO, item_code: SKU, item_group: 'sofa', variants, description: 'Jager 3 seater',
  description2: null, cancelled: false, company_id: CO, ...extra,
});

function tables(over: Partial<Record<string, Row[]>> = {}): Record<string, Row[]> {
  return {
    mfg_sales_orders: [{ doc_no: SO, status: 'CONFIRMED', company_id: CO, linked_ac_docno: null }],
    mfg_sales_order_items: [soLine('si-1', { fabricCode: 'EZ-010', remark: 'keep me' })],
    purchase_orders: [{ id: 'po-1', po_number: 'HC-PO-2612-001', status: 'SUBMITTED', company_id: CO }],
    purchase_order_items: [{ id: 'poi-1', purchase_order_id: 'po-1', so_item_id: 'si-1', received_qty: 0, company_id: CO }],
    purchase_order_item_allocations: [],
    delivery_orders: [],
    delivery_order_items: [],
    sales_invoices: [],
    sales_invoice_items: [],
    grns: [],
    grn_items: [],
    mfg_so_audit_log: [],
    ...over,
  };
}

const sb = (t: Record<string, Row[]>) => makeFakePostgrest(t, []) as unknown as Parameters<typeof linkedSoLinesDiffering>[0];
const noLock = async () => null;
const newPo = { item_code: SKU, item_group: 'sofa', variants: { fabricCode: 'EZ-020' } };

describe('PO line edit: linked SO line gate', () => {
  test('a new PO spec that differs from the linked SO line asks for a decision', async () => {
    const read = await linkedSoLinesDiffering(sb(tables()), { companyId: CO, poItemId: 'poi-1', soItemId: 'si-1', nextPo: newPo, docLock: noLock });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.lines).toHaveLength(1);
    expect(read.lines[0]).toMatchObject({ soItemId: 'si-1', soDocNo: SO, link: 'direct', canUpdate: true, blockedReason: null });
    const gate = linkedSoGate(read.lines, null);
    expect(gate?.error).toBe('linked_so_variant_differs');
    expect(gate?.message).toContain('will not match');
    expect(gate?.lines[0]).not.toHaveProperty('row');
    expect(linkedSoGate(read.lines, 'keep')).toBeNull();
    expect(linkedSoGate(read.lines, 'update')).toBeNull();
  });

  test('an SO line already matching the new spec asks nothing', async () => {
    const read = await linkedSoLinesDiffering(sb(tables()), {
      companyId: CO, poItemId: 'poi-1', soItemId: 'si-1', docLock: noLock,
      nextPo: { item_code: SKU, item_group: 'sofa', variants: { fabricCode: 'ez 010', remark: 'other' } },
    });
    expect(read.ok && read.lines).toEqual([]);
  });

  test('a delivered SO line cannot follow, and "update" is refused', async () => {
    const t = tables({
      delivery_orders: [{ id: 'do-1', status: 'DELIVERED', so_doc_no: SO }],
      delivery_order_items: [{ so_item_id: 'si-1', delivery_order_id: 'do-1' }],
    });
    const read = await linkedSoLinesDiffering(sb(t), { companyId: CO, poItemId: 'poi-1', soItemId: 'si-1', nextPo: newPo, docLock: noLock });
    if (!read.ok) throw new Error(read.reason);
    expect(read.lines[0]?.canUpdate).toBe(false);
    expect(read.lines[0]?.blockedReason).toContain('Delivery Order');
    expect(linkedSoGate(read.lines, 'update')?.error).toBe('linked_so_not_updatable');
    expect(linkedSoGate(read.lines, 'keep')).toBeNull();
  });

  test('a read-only SO document cannot follow', async () => {
    const read = await linkedSoLinesDiffering(sb(tables()), {
      companyId: CO, poItemId: 'poi-1', soItemId: 'si-1', nextPo: newPo, docLock: async () => 'Read-only order.',
    });
    if (!read.ok) throw new Error(read.reason);
    expect(read.lines[0]).toMatchObject({ canUpdate: false, blockedReason: 'Read-only order.' });
  });

  test('an allocation slice counts as a link; another company and a cancelled SO do not', async () => {
    const t = tables({
      mfg_sales_orders: [
        { doc_no: SO, status: 'CONFIRMED', company_id: CO },
        { doc_no: 'HC-SO-X', status: 'CANCELLED', company_id: CO },
        { doc_no: 'OT-SO-1', status: 'CONFIRMED', company_id: OTHER },
      ],
      mfg_sales_order_items: [
        soLine('si-1', { fabricCode: 'EZ-010' }),
        soLine('si-dead', { fabricCode: 'EZ-010' }, { doc_no: 'HC-SO-X' }),
        soLine('si-other', { fabricCode: 'EZ-010' }, { doc_no: 'OT-SO-1', company_id: OTHER }),
      ],
      purchase_order_item_allocations: [
        { purchase_order_item_id: 'poi-1', so_item_id: 'si-1' },
        { purchase_order_item_id: 'poi-1', so_item_id: 'si-dead' },
        { purchase_order_item_id: 'poi-1', so_item_id: 'si-other' },
      ],
    });
    const read = await linkedSoLinesDiffering(sb(t), { companyId: CO, poItemId: 'poi-1', soItemId: null, nextPo: newPo, docLock: noLock });
    if (!read.ok) throw new Error(read.reason);
    expect(read.lines.map((l) => [l.soItemId, l.link])).toEqual([['si-1', 'allocation']]);
  });

  test('a failed read refuses instead of reading as "no links"', async () => {
    const db = makeFakePostgrest(tables(), []);
    const broken = {
      from: (table: string) => (table === 'purchase_order_item_allocations'
        ? { select: () => ({ eq: async () => ({ data: null, error: { message: 'boom' } }) }) }
        : db.from(table)),
    } as unknown as Parameters<typeof linkedSoLinesDiffering>[0];
    const read = await linkedSoLinesDiffering(broken, { companyId: CO, poItemId: 'poi-1', soItemId: 'si-1', nextPo: newPo, docLock: noLock });
    expect(read.ok).toBe(false);
  });

  test('"update" writes the PO spec onto the SO line, keeps its other keys, and audits it', async () => {
    const t = tables();
    const db = sb(t);
    const read = await linkedSoLinesDiffering(db, { companyId: CO, poItemId: 'poi-1', soItemId: 'si-1', nextPo: newPo, docLock: noLock });
    if (!read.ok) throw new Error(read.reason);
    const res = await updateLinkedSoLines(db, {
      companyId: CO, lines: read.lines, poVariants: newPo.variants, poNumber: 'HC-PO-2612-001', actorId: 'u-1', actorName: 'Purchaser',
    });
    expect(res).toEqual({ updated: [{ soDocNo: SO, soItemId: 'si-1' }], failed: [] });
    const row = t.mfg_sales_order_items!.find((r) => r.id === 'si-1')!;
    expect(row.variants).toEqual({ fabricCode: 'EZ-020', remark: 'keep me' });
    expect(String(row.description2)).toContain('EZ-020');
    const audit = t.mfg_so_audit_log!;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ so_doc_no: SO, action: 'UPDATE_LINE', actor_id: 'u-1', company_id: CO });
    expect(String(audit[0]!.note)).toContain('HC-PO-2612-001');
  });

  test('a cleared PO option is cleared on the SO line too', () => {
    expect(soVariantsFollowingPo({ fabricCode: 'A', legHeight: '6"', pwp: true }, { fabricCode: 'B' }, 'sofa'))
      .toEqual({ fabricCode: 'B', pwp: true });
  });
});

describe('SO amendment: linked PO line gate', () => {
  const change = [{ salesOrderItemId: 'si-1', changeType: 'CHANGE', newVariants: { fabricCode: 'EZ-020' } }];

  test('a not-yet-received PO line follows: the gate names it without a mismatch', async () => {
    const db = sb(tables());
    const ids = await amendmentSpecChangedLineIds(db, CO, SO, change);
    expect(ids).toEqual({ ok: true, ids: ['si-1'] });
    const linked = await linkedPoLinesOfSoLines(db, CO, ['si-1']);
    if (!linked.ok) throw new Error(linked.reason);
    const gate = linkedPoGate(linked.lines, false);
    expect(gate).toMatchObject({ error: 'linked_po_lines_affected', mismatch: false });
    expect(gate?.lines[0]).toMatchObject({ poNumber: 'HC-PO-2612-001', willFollow: true, receivedQty: 0 });
    expect(linkedPoGate(linked.lines, true)).toBeNull();
  });

  test('a received PO line is a mismatch naming its GRN; a cancelled GRN is not named', async () => {
    const t = tables({
      purchase_order_items: [{ id: 'poi-1', purchase_order_id: 'po-1', so_item_id: 'si-1', received_qty: 1, company_id: CO }],
      grn_items: [{ grn_id: 'g-1', purchase_order_item_id: 'poi-1' }, { grn_id: 'g-0', purchase_order_item_id: 'poi-1' }],
      grns: [{ id: 'g-1', grn_number: 'HC-GRN-2612-007', status: 'POSTED' }, { id: 'g-0', grn_number: 'HC-GRN-OLD', status: 'CANCELLED' }],
    });
    const linked = await linkedPoLinesOfSoLines(sb(t), CO, ['si-1']);
    if (!linked.ok) throw new Error(linked.reason);
    const gate = linkedPoGate(linked.lines, false);
    expect(gate?.mismatch).toBe(true);
    expect(gate?.message).toContain('will not match');
    expect(gate?.lines[0]).toMatchObject({ willFollow: false, receivedQty: 1, grnNumbers: ['HC-GRN-2612-007'] });
    expect(linkedPoGate(linked.lines, true)).toBeNull();
  });

  test('an allocation-only link will not follow, so it is a mismatch', async () => {
    const t = tables({
      purchase_order_items: [{ id: 'poi-9', purchase_order_id: 'po-1', so_item_id: null, received_qty: 0, company_id: CO }],
      purchase_order_item_allocations: [{ purchase_order_item_id: 'poi-9', so_item_id: 'si-1' }],
    });
    const linked = await linkedPoLinesOfSoLines(sb(t), CO, ['si-1']);
    if (!linked.ok) throw new Error(linked.reason);
    expect(linked.lines).toMatchObject([{ poItemId: 'poi-9', link: 'allocation', willFollow: false }]);
    expect(linkedPoGate(linked.lines, false)?.mismatch).toBe(true);
  });

  test('a cancelled PO and another company PO are not linked', async () => {
    const t = tables({
      purchase_orders: [
        { id: 'po-1', po_number: 'HC-PO-2612-001', status: 'CANCELLED', company_id: CO },
        { id: 'po-2', po_number: 'OT-PO-1', status: 'SUBMITTED', company_id: OTHER },
      ],
      purchase_order_items: [
        { id: 'poi-1', purchase_order_id: 'po-1', so_item_id: 'si-1', received_qty: 0, company_id: CO },
        { id: 'poi-2', purchase_order_id: 'po-2', so_item_id: 'si-1', received_qty: 3, company_id: OTHER },
      ],
    });
    const linked = await linkedPoLinesOfSoLines(sb(t), CO, ['si-1']);
    expect(linked.ok && linked.lines).toEqual([]);
  });

  test('a change that leaves the variant key alone (remark only, qty only) names nothing', async () => {
    const db = sb(tables());
    const ids = await amendmentSpecChangedLineIds(db, CO, SO, [
      { salesOrderItemId: 'si-1', changeType: 'CHANGE', newVariants: { fabricCode: 'EZ-010', remark: 'new' } },
      { salesOrderItemId: 'si-1', changeType: 'CHANGE' },
      { changeType: 'ADD', newItemCode: SKU },
    ]);
    expect(ids).toEqual({ ok: true, ids: [] });
  });
});

describe('route wiring', () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

  test('the PO line PATCH gates before it writes, and follows only on "update"', () => {
    const src = read('../src/scm/routes/mfg-purchase-orders.ts');
    const start = src.indexOf("mfgPurchaseOrders.patch('/:id/items/:itemId'");
    const handler = src.slice(start, src.indexOf('mfgPurchaseOrders.delete(', start));
    const gate = handler.indexOf('linkedSoGate(');
    const write = handler.indexOf(".from('purchase_order_items').update(");
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(write);
    expect(handler).toContain("linkedSoDecision === 'update'");
    expect(handler.indexOf('updateLinkedSoLines(')).toBeGreaterThan(write);
  });

  test('the amendment submit gates before it inserts and releases the idempotency claim', () => {
    const src = read('../src/scm/routes/mfg-sales-orders.ts');
    const start = src.indexOf("mfgSalesOrders.post('/:docNo/amendments'");
    const handler = src.slice(start, start + 30000);
    const gate = handler.indexOf('linkedPoGate(');
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(handler.indexOf("from('so_amendments').insert("));
    expect(handler.slice(gate, gate + 200)).toContain('markIdempotencyNoWrite(c)');
  });
});
