/* Owner 2026-12-02: every screen that shows a line's stock status labels it hard
   binding ('po', own PO) or soft binding ('stock', pooled stock). The SO detail,
   SO coverage, DO picker and reservations endpoints all answer through
   soLineBindingKinds; the PO Assigned SO chips through markBindingKinds. */
import { describe, expect, test } from 'vitest';
import { bindingKindOf } from './hard-bound-batch-binding';
import { soLineBindingKinds, soLineBindingKindsByIds } from './so-line-binding-kind';
import { markBindingKinds } from '../routes/po-so-coverage';

type Row = Record<string, any>;
function fakeSb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    const builder: any = {
      select: () => builder,
      eq: (c: string, v: unknown) => { filters.push((r) => String(r[c]) === String(v)); return builder; },
      in: (c: string, vs: unknown[]) => { const s = new Set(vs.map(String)); filters.push((r) => s.has(String(r[c]))); return builder; },
      gt: (c: string, v: number) => { filters.push((r) => Number(r[c] ?? 0) > v); return builder; },
      order: () => builder,
      range: () => builder,
      then: (res: (v: unknown) => unknown) => Promise.resolve({ data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null }).then(res),
    };
    return builder;
  };
  return { from } as any;
}

const bf = (id: string, over: Row = {}): Row & { id: string; c2_order_bound: boolean | null } => ({ id, company_id: 1, item_group: 'bedframe', item_code: 'JAGER-(Q)', stock_status: 'READY', allocated_batch_no: null, c2_order_bound: null, ...over });

describe('bindingKindOf', () => {
  test('company 1: own received PO = po; foreign batch = stock; neither = stock with no batch', () => {
    const base = { companyId: 1, hardBound: true, stockStatus: 'READY', allocatedBatchNo: null };
    expect(bindingKindOf(base, ['HC-PO-1'])).toEqual({ binding_kind: 'po', binding_ref: 'HC-PO-1' });
    expect(bindingKindOf({ ...base, allocatedBatchNo: 'HC-PO-9' }, ['HC-PO-1'])).toEqual({ binding_kind: 'stock', binding_ref: 'HC-PO-9' });
    expect(bindingKindOf(base, [])).toEqual({ binding_kind: 'stock', binding_ref: null });
  });
  test('2990 pooled lines are stock, 2990 dining reads like company 1; PENDING and company-1 unbound groups carry none', () => {
    expect(bindingKindOf({ companyId: 2, hardBound: false, stockStatus: 'READY', allocatedBatchNo: null }, ['X'])).toEqual({ binding_kind: 'stock', binding_ref: null });
    expect(bindingKindOf({ companyId: 2, hardBound: true, stockStatus: 'READY', allocatedBatchNo: null }, ['2990-PO-1'])).toEqual({ binding_kind: 'po', binding_ref: '2990-PO-1' });
    expect(bindingKindOf({ companyId: 1, hardBound: true, stockStatus: 'PENDING', allocatedBatchNo: null }, ['X']).binding_kind).toBeNull();
    expect(bindingKindOf({ companyId: 1, hardBound: false, stockStatus: 'READY', allocatedBatchNo: null }, []).binding_kind).toBeNull();
  });
});

describe('soLineBindingKinds (the endpoints\' read)', () => {
  const sb = fakeSb({
    purchase_order_items: [
      { id: 'poi-1', company_id: 1, so_item_id: 'hard', received_qty: 1, po: { po_number: 'HC-PO-1' } },
      { id: 'poi-x', company_id: 2, so_item_id: 'soft', received_qty: 1, po: { po_number: 'OTHER-CO' } },
    ],
    mfg_sales_order_items: [bf('hard'), bf('soft', { allocated_batch_no: 'HC-PO-STK' })],
  });
  test('labels each line from its own PO and its stored batch, inside company 1', async () => {
    const out = await soLineBindingKinds(sb, 1, [bf('hard'), bf('soft', { allocated_batch_no: 'HC-PO-STK' }), bf('loose')]);
    expect(out.get('hard')).toEqual({ binding_kind: 'po', binding_ref: 'HC-PO-1' });
    expect(out.get('soft')).toEqual({ binding_kind: 'stock', binding_ref: 'HC-PO-STK' });
    expect(out.get('loose')).toEqual({ binding_kind: 'stock', binding_ref: null });
  });
  test('the DO picker form reads the lines by id', async () => {
    const out = await soLineBindingKindsByIds(sb, 1, ['hard', 'soft']);
    expect(out.get('hard')?.binding_kind).toBe('po');
    expect(out.get('soft')?.binding_kind).toBe('stock');
  });
});

describe('markBindingKinds (PO Assigned SO chips)', () => {
  test('company 1: the order the PO was raised for is po, any other holder stock; 2990 holders are stock', () => {
    const origins = () => [{
      itemCode: 'JAGER-(Q)', storedLink: true,
      provenance: [{ soDocNo: 'SO-RAISED', deliveryDate: null }],
      assignments: [
        { soDocNo: 'SO-RAISED', deliveryDate: null, source: 'reserved' as const },
        { soDocNo: 'SO-OTHER', deliveryDate: null, source: 'reserved' as const },
        { soDocNo: 'SO-MRP', deliveryDate: null, source: 'mrp' as const },
      ],
    }];
    const c1 = markBindingKinds(origins(), 1)[0]!.assignments.map((a) => a.bindingKind);
    expect(c1).toEqual(['po', 'stock', undefined]);
    const c2 = markBindingKinds(origins(), 2)[0]!.assignments.map((a) => a.bindingKind);
    expect(c2).toEqual(['stock', 'stock', undefined]);
  });
});
