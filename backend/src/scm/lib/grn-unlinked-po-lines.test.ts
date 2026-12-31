// The receiving-side twin of do-unlinked-so-lines, which had ten tests while
// this file had none — and the gap is not academic. Owner, 2026-08-04, after
// 2990-DO-2607-005 and 2990-DO-2607-017 shipped the same six items: "包括 GR
// 那边也是". The same shape on the way IN moves stock the other way: a GRN line
// with no purchase_order_item_id still writes the inventory IN, but ticks
// nothing off the PO, so the same supplier delivery can be received twice.
//
// Every case here asserts a DECISION (refuse / allow), not that a line
// executed. Each has been inverted in the source and observed to fail.

import { describe, it, expect } from 'vitest';
import { fakeSb } from './fake-postgrest';
import { findUnlinkedPoLines, poMaterialCodesOf, unlinkedPoLinesResponse } from './grn-unlinked-po-lines';

const PO_ID = 'po-1';
const line = (lineRef: string, itemCode: string, qty: number, soItemId: string | null = null) => ({
  lineRef,
  itemCode,
  qty,
  soItemId,
});

const sbWith = (materials: string[], poNumber: string | null = 'HC-PO-2608-001', received = 0) =>
  fakeSb({
    purchase_orders: [{ id: PO_ID, po_number: poNumber }],
    purchase_order_items: materials.map((m, i) => ({ id: `poi-${i}`, purchase_order_id: PO_ID, item_code: m, qty: 12, received_qty: received })),
  });

describe('poMaterialCodesOf', () => {
  it('returns every material the named PO orders, upper-cased and trimmed', () => {
    return expect(poMaterialCodesOf(sbWith([' foam-40d ', 'Fabric-A']), PO_ID)).resolves.toEqual(
      { ok: true, codes: new Set(['FOAM-40D', 'FABRIC-A']) },
    );
  });

  it('is empty when the GRN names no PO — the legitimate free-receipt case', async () => {
    for (const id of [null, undefined, '', '   ']) {
      expect(await poMaterialCodesOf(sbWith(['FOAM-40D']), id)).toEqual({ ok: true, codes: new Set() });
    }
  });

  it('REPORTS a failed read instead of answering "the PO orders nothing"', async () => {
    const sb = fakeSb(
      { purchase_order_items: [{ id: 'poi-0', purchase_order_id: PO_ID, item_code: 'FOAM-40D' }] },
      { purchase_order_items: ['item_code'] },
    );
    expect(await poMaterialCodesOf(sb, PO_ID)).toEqual({ ok: false, reason: expect.stringContaining('item_code') });
  });
});

const offenders = async (...args: Parameters<typeof findUnlinkedPoLines>) => {
  const r = await findUnlinkedPoLines(...args);
  if (!r.ok) throw new Error(`scan failed: ${r.reason}`);
  return r.offenders;
};

describe('findUnlinkedPoLines', () => {
  it('REFUSES an unlinked line receiving a material the named PO already orders', async () => {
    const out = await offenders(sbWith(['FOAM-40D']), PO_ID, 'HC-PO-2608-001', [line('0', 'FOAM-40D', 12)]);
    expect(out).toEqual([
      { lineRef: '0', itemCode: 'FOAM-40D', qty: 12, poNumber: 'HC-PO-2608-001', fullyReceived: false },
    ]);
  });

  it('REFUSES across a case / whitespace difference on EITHER side', async () => {
    const out = await offenders(sbWith([' foam-40d ']), PO_ID, 'HC-PO-2608-001', [
      line('0', '  FOAM-40D', 12),
    ]);
    expect(out).toHaveLength(1);
  });

  it('ALLOWS an unlinked line for a material the PO does not order', async () => {
    const out = await offenders(sbWith(['FOAM-40D']), PO_ID, 'HC-PO-2608-001', [line('0', 'SAMPLE-SWATCH', 1)]);
    expect(out).toEqual([]);
  });

  it('ALLOWS a LINKED line — the received-qty ceiling already governs it', async () => {
    const out = await offenders(sbWith(['FOAM-40D']), PO_ID, 'HC-PO-2608-001', [
      line('0', 'FOAM-40D', 12, 'poi-0'),
    ]);
    expect(out).toEqual([]);
  });

  it('ALLOWS everything when the GRN header names no PO', async () => {
    for (const id of [null, undefined, '', '   ']) {
      expect(await offenders(sbWith(['FOAM-40D']), id, 'HC-PO-2608-001', [line('0', 'FOAM-40D', 12)])).toEqual([]);
    }
  });

  it('queries NOTHING when every line is already linked', async () => {
    const inner = sbWith(['FOAM-40D']);
    let queries = 0;
    const sb = { from: (t: string) => { queries += 1; return inner.from(t); } };
    const out = await offenders(sb, PO_ID, null, [line('0', 'FOAM-40D', 12, 'poi-0')]);
    expect(out).toEqual([]);
    expect(queries).toBe(0);
  });

  it('still REFUSES when the PO row carries no po_number — the id is the last resort', async () => {
    const noNumber = await offenders(sbWith(['FOAM-40D'], null), PO_ID, null, [line('0', 'FOAM-40D', 12)]);
    expect(noNumber).toEqual([{ lineRef: '0', itemCode: 'FOAM-40D', qty: 12, poNumber: PO_ID, fullyReceived: false }]);

    const noHeaderRow = fakeSb({
      purchase_orders: [],
      purchase_order_items: [{ id: 'poi-0', purchase_order_id: PO_ID, item_code: 'FOAM-40D', qty: 12, received_qty: 0 }],
    });
    expect(await offenders(noHeaderRow, PO_ID, null, [line('0', 'FOAM-40D', 12)])).toEqual([
      { lineRef: '0', itemCode: 'FOAM-40D', qty: 12, poNumber: PO_ID, fullyReceived: false },
    ]);
  });

  it('uses the caller-supplied PO number without re-reading the header', async () => {
    const sb = fakeSb({
      purchase_orders: [],
      purchase_order_items: [{ id: 'poi-0', purchase_order_id: PO_ID, item_code: 'FOAM-40D', qty: 12, received_qty: 0 }],
    });
    const out = await offenders(sb, PO_ID, 'HC-PO-2608-009', [line('0', 'foam-40d', 12)]);
    expect(out[0]?.poNumber).toBe('HC-PO-2608-009');
  });

  it('reports every offending line, and only those', async () => {
    const out = await offenders(sbWith(['FOAM-40D', 'FABRIC-A', 'LEG-SET']), PO_ID, 'HC-PO-2608-001', [
      line('0', 'FOAM-40D', 12),
      line('1', 'FABRIC-A', 30, 'poi-1'),
      line('2', 'SAMPLE-SWATCH', 1),
      line('3', 'LEG-SET', 4),
    ]);
    expect(out.map((o) => o.lineRef)).toEqual(['0', '3']);
  });
});

describe('unlinkedPoLinesResponse', () => {
  const PO = 'HC-PO-2612-347';
  const LONG = 'DUNLOPILLO COOLSILK 2.0 PURE BREEZE MATT (K)';
  const off = (itemCode: string, fullyReceived: boolean) => ({ lineRef: '0', itemCode, qty: 1, poNumber: PO, fullyReceived });

  it('HC-0311: names the item, the PO and the button to use', () => {
    const body = unlinkedPoLinesResponse([off('DL-MP(K)', false)]);
    expect(body.error).toBe('unlinked_po_lines');
    expect(body.poNumber).toBe(PO);
    expect(body.message).toBe('DL-MP(K) is on HC-PO-2612-347. Use "From Purchase Order" to add it.');
  });

  it('does not send the operator to a picker that has nothing left to offer', () => {
    expect(unlinkedPoLinesResponse([off('DL-MP(K)', true)]).message).toBe(
      'DL-MP(K) on HC-PO-2612-347 is already fully received. For extra units, raise a PO Amendment or create a separate GRN without a PO.',
    );
  });

  it('counts each item once and keeps every offender', () => {
    const body = unlinkedPoLinesResponse([off('A', false), off('A', false), off('B', false), off('C', true)]);
    expect(body.message).toBe('A and 1 more are on HC-PO-2612-347. Use "From Purchase Order" to add them.');
    expect(body.offenders).toHaveLength(4);
  });

  it('stays under the 200 characters the screen will show', () => {
    for (const full of [true, false]) {
      expect(unlinkedPoLinesResponse([off(LONG, full), off('B', full)]).message.length).toBeLessThan(200);
    }
  });
});

describe('fullyReceived', () => {
  it('is true only when the PO has nothing left of that item', async () => {
    const at = async (received: number) =>
      (await offenders(sbWith(['FOAM-40D'], 'HC-PO-2608-001', received), PO_ID, null, [line('0', 'foam-40d', 1)]))[0]?.fullyReceived;
    expect(await at(11)).toBe(false);
    expect(await at(12)).toBe(true);
  });
});
