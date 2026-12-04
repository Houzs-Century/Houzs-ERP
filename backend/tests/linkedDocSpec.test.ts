/* Owner 2026-12-03: changing a PO or SO line's spec asks about the linked
 * document, and says the goods will not match if it is not changed. A PO-side
 * "amend" raises an ordinary SO amendment (owner option A), never a direct SO
 * write. These run the real gate reads over the PostgREST fake. */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  amendmentSpecChangedLineIds,
  linkedPoGate,
  linkedPoLinesOfSoLines,
  linkedSoAmendmentRequests,
  linkedSoGate,
  linkedSoLinesDiffering,
  poAmendmentLinkedSoLines,
  soVariantsFollowingPo,
} from '../src/scm/lib/linked-doc-spec';
import { makeFakePostgrest, type Row } from './fakePostgrest';

const CO = 1;
const OTHER = 2;
const SO = 'HC-SO-2612-001';
const SKU = 'JAGER-3S';

const soLine = (id: string, variants: Row, extra: Partial<Row> = {}): Row => ({
  id, doc_no: SO, item_code: SKU, item_group: 'sofa', variants, description: 'Jager 3 seater',
  description2: null, qty: 1, unit_price_sen: 250_000, cancelled: false, company_id: CO, ...extra,
});

function tables(over: Partial<Record<string, Row[]>> = {}): Record<string, Row[]> {
  return {
    mfg_sales_orders: [{ doc_no: SO, status: 'CONFIRMED', company_id: CO, linked_ac_docno: null }],
    mfg_sales_order_items: [soLine('si-1', { fabricCode: 'EZ-010', remark: 'keep me' })],
    purchase_orders: [{ id: 'po-1', po_number: 'HC-PO-2612-001', status: 'SUBMITTED', company_id: CO }],
    purchase_order_items: [{
      id: 'poi-1', purchase_order_id: 'po-1', so_item_id: 'si-1', received_qty: 0, company_id: CO,
      item_code: SKU, item_group: 'sofa', variants: { fabricCode: 'EZ-010' },
    }],
    purchase_order_item_allocations: [],
    delivery_orders: [],
    delivery_order_items: [],
    sales_invoices: [],
    sales_invoice_items: [],
    grns: [],
    grn_items: [],
    ...over,
  };
}

const sb = (t: Record<string, Row[]>) => makeFakePostgrest(t, []) as unknown as Parameters<typeof linkedSoLinesDiffering>[0];
const noLock = async () => null;
const newPo = { item_code: SKU, item_group: 'sofa', variants: { fabricCode: 'EZ-020' } };

describe('PO line edit: linked SO line gate', () => {
  test('a new PO spec that differs from the linked SO line asks for a decision', async () => {
    const read = await linkedSoLinesDiffering(sb(tables()), { companyId: CO, poItemId: 'poi-1', soItemId: 'si-1', nextPo: newPo, docLock: noLock });
    if (!read.ok) throw new Error(read.reason);
    expect(read.lines).toHaveLength(1);
    expect(read.lines[0]).toMatchObject({ soItemId: 'si-1', soDocNo: SO, link: 'direct', canUpdate: true, blockedReason: null });
    const gate = linkedSoGate(read.lines, null);
    expect(gate?.error).toBe('linked_so_variant_differs');
    expect(gate?.message).toContain('will not match');
    expect(gate?.message).toContain('Sales Order amendment');
    expect(gate?.lines[0]).not.toHaveProperty('row');
    expect(linkedSoGate(read.lines, 'keep')).toBeNull();
    expect(linkedSoGate(read.lines, 'amend')).toBeNull();
  });

  test('an SO line already matching the new spec asks nothing', async () => {
    const read = await linkedSoLinesDiffering(sb(tables()), {
      companyId: CO, poItemId: 'poi-1', soItemId: 'si-1', docLock: noLock,
      nextPo: { item_code: SKU, item_group: 'sofa', variants: { fabricCode: 'ez 010', remark: 'other' } },
    });
    expect(read.ok && read.lines).toEqual([]);
  });

  test('a delivered SO line cannot follow, and "amend" is refused', async () => {
    const t = tables({
      delivery_orders: [{ id: 'do-1', status: 'DELIVERED', so_doc_no: SO }],
      delivery_order_items: [{ so_item_id: 'si-1', delivery_order_id: 'do-1' }],
    });
    const read = await linkedSoLinesDiffering(sb(t), { companyId: CO, poItemId: 'poi-1', soItemId: 'si-1', nextPo: newPo, docLock: noLock });
    if (!read.ok) throw new Error(read.reason);
    expect(read.lines[0]?.canUpdate).toBe(false);
    expect(read.lines[0]?.blockedReason).toContain('Delivery Order');
    expect(linkedSoGate(read.lines, 'amend')?.error).toBe('linked_so_not_updatable');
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
        { purchase_order_item_id: 'poi-1', so_item_id: 'si-1', company_id: CO },
        { purchase_order_item_id: 'poi-1', so_item_id: 'si-dead', company_id: CO },
        { purchase_order_item_id: 'poi-1', so_item_id: 'si-other', company_id: CO },
      ],
    });
    const read = await linkedSoLinesDiffering(sb(t), { companyId: CO, poItemId: 'poi-1', soItemId: null, nextPo: newPo, docLock: noLock });
    if (!read.ok) throw new Error(read.reason);
    expect(read.lines.map((l) => [l.soItemId, l.link])).toEqual([['si-1', 'allocation']]);
  });

  test('an allocation slice of another company is not read', async () => {
    const t = tables({ purchase_order_item_allocations: [{ purchase_order_item_id: 'poi-1', so_item_id: 'si-1', company_id: OTHER }] });
    const read = await linkedSoLinesDiffering(sb(t), { companyId: CO, poItemId: 'poi-1', soItemId: null, nextPo: newPo, docLock: noLock });
    expect(read.ok && read.lines).toEqual([]);
  });

  test('a failed read refuses instead of reading as "no links"', async () => {
    const db = makeFakePostgrest(tables(), []);
    const broken = {
      from: (table: string) => (table === 'purchase_order_item_allocations'
        ? { select: () => ({ eq: () => ({ eq: async () => ({ data: null, error: { message: 'boom' } }) }) }) }
        : db.from(table)),
    } as unknown as Parameters<typeof linkedSoLinesDiffering>[0];
    const read = await linkedSoLinesDiffering(broken, { companyId: CO, poItemId: 'poi-1', soItemId: 'si-1', nextPo: newPo, docLock: noLock });
    expect(read.ok).toBe(false);
  });

  test('"amend" builds one SO amendment request per order with the PO spec, keeping other SO keys', async () => {
    const read = await linkedSoLinesDiffering(sb(tables()), { companyId: CO, poItemId: 'poi-1', soItemId: 'si-1', nextPo: newPo, docLock: noLock });
    if (!read.ok) throw new Error(read.reason);
    const reqs = linkedSoAmendmentRequests(read.lines.map((line) => ({ line, poVariants: newPo.variants })), 'HC-PO-2612-001');
    expect(reqs).toHaveLength(1);
    expect(reqs[0]?.soDocNo).toBe(SO);
    expect(reqs[0]?.reason).toContain('Purchase order HC-PO-2612-001');
    expect(reqs[0]?.lines).toEqual([{
      salesOrderItemId: 'si-1', changeType: 'SPEC',
      newVariants: { fabricCode: 'EZ-020', remark: 'keep me' },
      oldSnapshot: { itemCode: SKU, variants: { fabricCode: 'EZ-010', remark: 'keep me' }, description2: null, qty: 1, unitPriceSen: 250_000 },
    }]);
  });

  test('a cleared PO option is cleared on the SO line too', () => {
    expect(soVariantsFollowingPo({ fabricCode: 'A', legHeight: '6"', pwp: true }, { fabricCode: 'B' }, 'sofa'))
      .toEqual({ fabricCode: 'B', pwp: true });
  });
});

describe('PO amendment: linked SO line gate', () => {
  test('a requested spec change finds the linked SO line; a qty-only line does not', async () => {
    const db = sb(tables());
    const hit = await poAmendmentLinkedSoLines(db, CO, 'po-1', [{ purchaseOrderItemId: 'poi-1', changeType: 'SPEC', newVariants: { fabricCode: 'EZ-020' } }], noLock);
    if (!hit.ok) throw new Error(hit.reason);
    expect(hit.picks.map((p) => [p.line.soItemId, p.poVariants])).toEqual([['si-1', { fabricCode: 'EZ-020' }]]);
    const qty = await poAmendmentLinkedSoLines(db, CO, 'po-1', [{ purchaseOrderItemId: 'poi-1', changeType: 'QTY' }], noLock);
    expect(qty.ok && qty.picks).toEqual([]);
  });

  test('a PO line of another company is not read', async () => {
    const hit = await poAmendmentLinkedSoLines(sb(tables()), OTHER, 'po-1', [{ purchaseOrderItemId: 'poi-1', changeType: 'SPEC', newVariants: { fabricCode: 'EZ-020' } }], noLock);
    expect(hit.ok && hit.picks).toEqual([]);
  });
});

describe('SO amendment: linked PO line gate', () => {
  const change = [{ salesOrderItemId: 'si-1', changeType: 'CHANGE', newVariants: { fabricCode: 'EZ-020' } }];

  test('a not-yet-received PO line follows by a follow-up PO amendment: named without a mismatch', async () => {
    const db = sb(tables());
    const ids = await amendmentSpecChangedLineIds(db, CO, SO, change);
    expect(ids).toEqual({ ok: true, ids: ['si-1'] });
    const linked = await linkedPoLinesOfSoLines(db, CO, ['si-1']);
    if (!linked.ok) throw new Error(linked.reason);
    const gate = linkedPoGate(linked.lines, false);
    expect(gate).toMatchObject({ error: 'linked_po_lines_affected', mismatch: false });
    expect(gate?.message).toContain('follow-up purchase order amendment');
    expect(gate?.lines[0]).toMatchObject({ poNumber: 'HC-PO-2612-001', willFollow: true, receivedQty: 0 });
    expect(linkedPoGate(linked.lines, true)).toBeNull();
  });

  test('a received PO line is a mismatch naming its GRN; a cancelled or other-company GRN is not named', async () => {
    const t = tables({
      purchase_order_items: [{ id: 'poi-1', purchase_order_id: 'po-1', so_item_id: 'si-1', received_qty: 1, company_id: CO }],
      grn_items: [
        { grn_id: 'g-1', purchase_order_item_id: 'poi-1', company_id: CO },
        { grn_id: 'g-0', purchase_order_item_id: 'poi-1', company_id: CO },
        { grn_id: 'g-x', purchase_order_item_id: 'poi-1', company_id: OTHER },
      ],
      grns: [
        { id: 'g-1', grn_number: 'HC-GRN-2612-007', status: 'POSTED', company_id: CO },
        { id: 'g-0', grn_number: 'HC-GRN-OLD', status: 'CANCELLED', company_id: CO },
        { id: 'g-x', grn_number: 'OT-GRN-1', status: 'POSTED', company_id: OTHER },
      ],
    });
    const linked = await linkedPoLinesOfSoLines(sb(t), CO, ['si-1']);
    if (!linked.ok) throw new Error(linked.reason);
    const gate = linkedPoGate(linked.lines, false);
    expect(gate?.mismatch).toBe(true);
    expect(gate?.message).toContain('will not match');
    expect(gate?.lines[0]).toMatchObject({ willFollow: false, receivedQty: 1, grnNumbers: ['HC-GRN-2612-007'] });
  });

  test('an allocation-only link will not follow, so it is a mismatch', async () => {
    const t = tables({
      purchase_order_items: [{ id: 'poi-9', purchase_order_id: 'po-1', so_item_id: null, received_qty: 0, company_id: CO }],
      purchase_order_item_allocations: [{ purchase_order_item_id: 'poi-9', so_item_id: 'si-1', company_id: CO }],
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
    const ids = await amendmentSpecChangedLineIds(sb(tables()), CO, SO, [
      { salesOrderItemId: 'si-1', changeType: 'CHANGE', newVariants: { fabricCode: 'EZ-010', remark: 'new' } },
      { salesOrderItemId: 'si-1', changeType: 'CHANGE' },
      { changeType: 'ADD', newItemCode: SKU },
    ]);
    expect(ids).toEqual({ ok: true, ids: [] });
  });
});

describe('route wiring', () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

  test('the PO line PATCH gates, then raises the SO amendment, before it writes, and never writes the SO line', () => {
    const src = read('../src/scm/routes/mfg-purchase-orders.ts');
    const start = src.indexOf("mfgPurchaseOrders.patch('/:id/items/:itemId'");
    const handler = src.slice(start, src.indexOf('mfgPurchaseOrders.delete(', start));
    const gate = handler.indexOf('linkedSoGate(');
    const raise = handler.indexOf('raiseLinkedSoAmendments(');
    const write = handler.indexOf(".from('purchase_order_items').update(");
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(raise);
    expect(raise).toBeLessThan(write);
    expect(handler).not.toContain("from('mfg_sales_order_items').update(");
    expect(handler.slice(write, write + 400)).toContain('withdrawRaisedSoAmendments(');
  });

  test('the PO amendment submit gates and raises before it inserts', () => {
    const src = read('../src/scm/routes/po-amendments.ts');
    const start = src.indexOf("poAmendments.post('/'");
    const handler = src.slice(start, src.indexOf('export async function approvePoAmendmentHandler', start));
    const gate = handler.indexOf('linkedSoGate(');
    const raise = handler.indexOf('raiseLinkedSoAmendments(');
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(raise);
    expect(raise).toBeLessThan(handler.indexOf("from('po_amendments').insert("));
  });

  test('linked SO amendments go through the ordinary submit, with the PO question already answered', () => {
    const src = read('../src/scm/routes/linked-so-amendments.ts');
    expect(src).toContain('submitSoAmendment(c, req.soDocNo, { reason: req.reason, lines: req.lines, linkedPoConfirmed: true })');
    const so = read('../src/scm/routes/mfg-sales-orders.ts');
    expect(so).toContain("return submitSoAmendment(c, c.req.param('docNo'), body);");
  });

  test('the amendment submit gates before it inserts and releases the idempotency claim', () => {
    const src = read('../src/scm/routes/mfg-sales-orders.ts');
    const start = src.indexOf('export async function submitSoAmendment(');
    const handler = src.slice(start, start + 40000);
    const gate = handler.indexOf('linkedPoGate(');
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(handler.indexOf("from('so_amendments').insert("));
    expect(handler.slice(gate, gate + 200)).toContain('markIdempotencyNoWrite(c)');
  });
});

describe('linked SO amendments need Sales Order edit access', () => {
  test('a caller with Sales Orders at view is refused before any amendment is raised', async () => {
    const { raiseLinkedSoAmendments } = await import('../src/scm/routes/linked-so-amendments');
    const user = { id: 'u-1', permissions: [], permissions_set: new Set<string>(), scm_l2_configured: true, page_access: { 'scm.sales.orders': 'view' } };
    const c = {
      get: (k: string) => (k === 'user' ? user : undefined),
      req: { method: 'PATCH', path: '/api/scm/mfg-purchase-orders/po-1/items/poi-1' },
      json: (b: unknown, s: number) => Response.json(b, { status: s }),
    } as unknown as Parameters<typeof raiseLinkedSoAmendments>[0];
    const out = await raiseLinkedSoAmendments(c, CO, [{ soDocNo: SO, reason: 'r', lines: [] }]);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.failure).toMatchObject({ error: 'linked_so_amendment_failed', cause: 'so_area_denied', soDocNo: SO });
    expect(out.failure.message).toContain('nothing was saved');
    expect(out.failure.message).toContain('edit access to scm.sales.orders');
  }, 60_000);
});
