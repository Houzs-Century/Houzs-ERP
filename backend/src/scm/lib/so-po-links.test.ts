import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';
import { soPoLockedMany } from './so-po-lock';
import { soConvertedPos } from './so-converted-po';

function board(docCount: number, linesPerDoc: number) {
  const docs = Array.from({ length: docCount }, (_, d) => `HC-SO-2611-${String(d).padStart(4, '0')}`);
  const lines: Row[] = [];
  const poLines: Row[] = [];
  const pos: Row[] = [];
  docs.forEach((doc, d) => {
    for (let l = 0; l < linesPerDoc; l++) {
      const id = `00000000-0000-4000-8000-${String(d * linesPerDoc + l).padStart(12, '0')}`;
      lines.push({ id, doc_no: doc, company_id: 1 });
      if (l === 0) {
        poLines.push({ id: `poi-${d}`, so_item_id: id, purchase_order_id: `po-${d}`, company_id: 1 });
        pos.push({ id: `po-${d}`, po_number: `HC-PO-${d}`, status: d % 10 === 0 ? 'CANCELLED' : 'SUBMITTED', company_id: 1 });
      }
    }
  });
  return { docs, tables: { mfg_sales_order_items: lines, purchase_order_items: poLines, purchase_orders: pos } as Record<string, Row[]> };
}

function counted(tables: Record<string, Row[]>) {
  const sb = fakeSb(tables, {}, [], [], 1000);
  const stats = { requests: 0, rows: 0, soLineRequests: 0 };
  const from = sb.from;
  sb.from = (t: string) => {
    stats.requests += 1;
    if (t === 'mfg_sales_order_items') stats.soLineRequests += 1;
    const b = from(t);
    const then = b.then;
    b.then = (resolve: (v: unknown) => unknown) => then((v: { data?: unknown[] | null }) => {
      stats.rows += v.data?.length ?? 0;
      return resolve(v);
    });
    return b;
  };
  return { sb, stats };
}

describe('SO -> PO link walks read once per doc batch (Supabase egress, 2 Dec 2026)', () => {
  const { docs, tables } = board(2000, 5);

  test('soPoLockedMany: same answer, no per-line-id reads', async () => {
    const { sb, stats } = counted(tables);
    const locked = await soPoLockedMany(sb, docs);
    expect(locked.size).toBe(1800);
    expect(locked.has(docs[0]!)).toBe(false);
    expect(locked.has(docs[1]!)).toBe(true);
    expect(stats.soLineRequests).toBe(0);
    expect(stats.requests).toBeLessThanOrEqual(Math.ceil(2000 / 160));
    expect(stats.rows).toBe(1800);
  });

  test('soConvertedPos: same answer, no per-line-id reads', async () => {
    const { sb, stats } = counted(tables);
    const out = await soConvertedPos(sb, docs, 1);
    expect(out.size).toBe(1800);
    expect(out.get(docs[1]!)).toEqual([{ id: 'po-1', po_number: 'HC-PO-1' }]);
    expect(stats.soLineRequests).toBe(0);
    expect(stats.requests).toBeLessThanOrEqual(Math.ceil(2000 / 160));
    expect(stats.rows).toBe(1800);
  });

  test('soConvertedPos keeps company scope on the PO line, the SO line and the PO', async () => {
    const t = {
      mfg_sales_order_items: [{ id: 'si-a', doc_no: 'SO-1', company_id: 1 }, { id: 'si-b', doc_no: 'SO-1', company_id: 2 }],
      purchase_order_items: [
        { id: 'p1', so_item_id: 'si-a', purchase_order_id: 'po-a', company_id: 1 },
        { id: 'p2', so_item_id: 'si-b', purchase_order_id: 'po-b', company_id: 2 },
        { id: 'p3', so_item_id: 'si-b', purchase_order_id: 'po-x', company_id: 1 },
        { id: 'p4', so_item_id: 'si-b', purchase_order_id: 'po-y', company_id: 2 },
      ],
      purchase_orders: [
        { id: 'po-a', po_number: 'PO-1-A', status: 'SUBMITTED', company_id: 1 },
        { id: 'po-b', po_number: 'PO-2-B', status: 'SUBMITTED', company_id: 2 },
        { id: 'po-x', po_number: 'PO-1-X', status: 'SUBMITTED', company_id: 2 },
        { id: 'po-y', po_number: 'PO-1-Y', status: 'SUBMITTED', company_id: 1 },
      ],
    };
    const out = await soConvertedPos(fakeSb(t), ['SO-1'], 2);
    expect(out.get('SO-1')).toEqual([{ id: 'po-b', po_number: 'PO-2-B' }]);
  });

  test('soPoLockedMany returns an empty set when the read fails (the write guards stay the control)', async () => {
    const failing = { from: () => ({ select() { return this; }, in() { return this; }, neq() { return this; }, order() { return this; },
      range: () => Promise.resolve({ data: null, error: { message: 'boom' } }) }) };
    expect((await soPoLockedMany(failing, ['SO-1'])).size).toBe(0);
  });
});
