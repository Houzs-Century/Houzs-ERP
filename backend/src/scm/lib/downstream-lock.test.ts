// The owner's downstream rule, 2026-08-10, verbatim:
//   "已经转到下游的单据, AutoCount 不许取消/改动 ... 是的 我们也是要这样"
//
// AutoCount refuses to cancel or edit a document it has already transferred
// downstream. The ERP must refuse the same, or the first edit of a shipped
// order leaves the two systems permanently disagreeing — with the ERP wrong,
// because the stock has already moved.
//
// The rule had lived as four private copies inside four multi-thousand-line
// route files, where no test could reach it. These are the tests it never had.
import { describe, expect, test } from 'vitest';
import {
  downstreamVerdict,
  isEditable,
  soHasDownstream,
  readSoLineFreeze,
  poHasDownstream,
  doHasDownstream,
  grnHasDownstream,
  soDocNosWithDownstream,
} from './downstream-lock';

type Row = Record<string, unknown>;
function fakeSb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let wantCount = false;
    const rows = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
    const builder: Record<string, unknown> = {
      select(_cols?: string, opts?: { head?: boolean; count?: string }) {
        wantCount = !!opts?.count;
        return builder;
      },
      eq(col: string, val: unknown) { filters.push((r) => String(r[col]) === String(val)); return builder; },
      neq(col: string, val: unknown) { filters.push((r) => String(r[col]) !== String(val)); return builder; },
      in(col: string, vals: unknown[]) { filters.push((r) => vals.map(String).includes(String(r[col]))); return builder; },
      range() { return builder; },
      order() { return builder; },
      then(resolve: (v: unknown) => unknown) {
        const rs = rows();
        return Promise.resolve(
          wantCount ? { data: null, count: rs.length, error: null } : { data: rs, error: null },
        ).then(resolve);
      },
    };
    return builder;
  };
  return { from } as never;
}

describe('downstreamVerdict — the rule itself', () => {
  test('a document with nothing downstream is free to cancel and edit', () => {
    expect(downstreamVerdict('SO', {})).toBeNull();
    expect(downstreamVerdict('SO', { deliveryOrders: 0, salesInvoices: 0 })).toBeNull();
    expect(isEditable('PO', { grns: 0 })).toBe(true);
  });

  test('ONE live child is enough to lock — the rule is not a threshold', () => {
    expect(downstreamVerdict('SO', { deliveryOrders: 1 })?.error).toBe('so_has_downstream');
    expect(downstreamVerdict('SO', { salesInvoices: 1 })?.error).toBe('so_has_downstream');
    expect(downstreamVerdict('PO', { grns: 1 })?.error).toBe('po_has_downstream');
    expect(downstreamVerdict('DO', { salesInvoices: 1 })?.error).toBe('do_has_downstream');
    expect(downstreamVerdict('DO', { deliveryReturns: 1 })?.error).toBe('do_has_downstream');
    expect(downstreamVerdict('GRN', { purchaseInvoices: 1 })?.error).toBe('grn_has_downstream');
    expect(isEditable('SO', { deliveryOrders: 1 })).toBe(false);
  });

  test('the refusal carries a sentence a salesperson can act on', () => {
    expect(downstreamVerdict('SO', { deliveryOrders: 1 })?.message)
      .toBe('SO has a Delivery Order / Sales Invoice — delete or cancel it first to edit');
    expect(downstreamVerdict('PO', { grns: 2 })?.message)
      .toBe('PO has a Goods Receipt — delete or cancel it first to edit');
  });
});

describe('a shipped Sales Order can be neither cancelled nor edited', () => {
  test('a live Delivery Order locks the SO', async () => {
    const sb = fakeSb({
      delivery_orders: [{ id: 'do-1', so_doc_no: 'HC-SO-1', status: 'DELIVERED' }],
      sales_invoices: [],
    });
    const refusal = await soHasDownstream(sb, 'HC-SO-1');
    expect(refusal).not.toBeNull();
    expect(refusal?.error).toBe('so_has_downstream');
  });

  test('a live Sales Invoice locks the SO even with no DO', async () => {
    const sb = fakeSb({
      delivery_orders: [],
      sales_invoices: [{ id: 'si-1', so_doc_no: 'HC-SO-1', status: 'SENT' }],
    });
    expect((await soHasDownstream(sb, 'HC-SO-1'))?.error).toBe('so_has_downstream');
  });

  test('a CANCELLED child does not lock — the order is free again', async () => {
    const sb = fakeSb({
      delivery_orders: [{ id: 'do-1', so_doc_no: 'HC-SO-1', status: 'CANCELLED' }],
      sales_invoices: [{ id: 'si-1', so_doc_no: 'HC-SO-1', status: 'CANCELLED' }],
    });
    expect(await soHasDownstream(sb, 'HC-SO-1')).toBeNull();
  });

  test("another order's children do not lock this one", async () => {
    const sb = fakeSb({
      delivery_orders: [{ id: 'do-1', so_doc_no: 'HC-SO-2', status: 'DELIVERED' }],
      sales_invoices: [],
    });
    expect(await soHasDownstream(sb, 'HC-SO-1')).toBeNull();
  });
});

describe('an SO whose goods are on a document that names another SO (HC-DO-2612-363)', () => {
  const lines = { mfg_sales_order_items: [{ id: 'a-1', doc_no: 'HC-SO-1' }, { id: 'b-1', doc_no: 'HC-SO-2' }, { id: 'b-2', doc_no: 'HC-SO-2' }] };
  const onDo = (status: string) => fakeSb({
    ...lines,
    delivery_orders: [{ id: 'do-1', so_doc_no: 'HC-SO-1', status }],
    delivery_order_items: [{ delivery_order_id: 'do-1', so_item_id: 'a-1' }, { delivery_order_id: 'do-1', so_item_id: 'b-1' }],
  });

  test('a live DO locks the second SO too, and a cancelled one frees it', async () => {
    expect((await soHasDownstream(onDo('DRAFT'), 'HC-SO-2'))?.error).toBe('so_has_downstream');
    expect(await soHasDownstream(onDo('CANCELLED'), 'HC-SO-2')).toBeNull();
    expect(await readSoLineFreeze(onDo('DRAFT'), 'HC-SO-2')).toMatchObject({ onLiveDo: true, fullyFrozen: false });
  });

  test.each([[false, 'so_has_downstream'], [true, undefined]])('an invoice line locks it, unless the gift is still to follow (%s)', async (to_follow, error) => {
    const sb = fakeSb({
      ...lines,
      sales_invoices: [{ id: 'si-1', so_doc_no: 'HC-SO-1', status: 'SENT' }],
      sales_invoice_items: [{ sales_invoice_id: 'si-1', so_item_id: 'b-1', do_item_id: null, to_follow }],
    });
    expect((await soHasDownstream(sb, 'HC-SO-2'))?.error).toBe(error);
  });
});

describe('a received Purchase Order can be neither cancelled nor edited', () => {
  test('a live GRN locks the PO', async () => {
    const sb = fakeSb({ grns: [{ id: 'g1', purchase_order_id: 'po-1', status: 'POSTED' }] });
    expect((await poHasDownstream(sb, 'po-1'))?.error).toBe('po_has_downstream');
  });

  test('a cancelled GRN leaves the PO editable', async () => {
    const sb = fakeSb({ grns: [{ id: 'g1', purchase_order_id: 'po-1', status: 'CANCELLED' }] });
    expect(await poHasDownstream(sb, 'po-1')).toBeNull();
  });

  test('a live GRN whose header names ANOTHER PO still locks a PO whose line it received', async () => {
    const sb = fakeSb({
      grns: [{ id: 'g1', purchase_order_id: 'po-1', status: 'POSTED' }],
      purchase_order_items: [{ id: 'poi-1', purchase_order_id: 'po-1' }, { id: 'poi-2', purchase_order_id: 'po-2' }],
      grn_items: [{ id: 'gi-1', grn_id: 'g1', purchase_order_item_id: 'poi-1' }, { id: 'gi-2', grn_id: 'g1', purchase_order_item_id: 'poi-2' }],
    });
    expect((await poHasDownstream(sb, 'po-2'))?.error).toBe('po_has_downstream');
  });

  test('a cancelled line-linked GRN does not lock', async () => {
    const sb = fakeSb({
      grns: [{ id: 'g1', purchase_order_id: 'po-1', status: 'CANCELLED' }],
      purchase_order_items: [{ id: 'poi-2', purchase_order_id: 'po-2' }],
      grn_items: [{ id: 'gi-2', grn_id: 'g1', purchase_order_item_id: 'poi-2' }],
    });
    expect(await poHasDownstream(sb, 'po-2')).toBeNull();
  });
});

describe('DO and GRN', () => {
  test('an invoiced DO is locked', async () => {
    const sb = fakeSb({
      delivery_returns: [],
      sales_invoices: [{ id: 'si-1', delivery_order_id: 'do-1', status: 'SENT' }],
    });
    expect((await doHasDownstream(sb, 'do-1'))?.error).toBe('do_has_downstream');
  });

  test('an untouched DO is free', async () => {
    const sb = fakeSb({ delivery_returns: [], sales_invoices: [] });
    expect(await doHasDownstream(sb, 'do-1')).toBeNull();
  });

  /* HC-0004 T2. An SI raised from DO-A and DO-B stamps only DO-A on its header
     (si-from-do.ts), so the header read alone let DO-B be cancelled while a
     live invoice still bills its lines. */
  test('an SI built from 2 DOs locks the SECOND DO through its lines', async () => {
    const tables = {
      delivery_returns: [],
      sales_invoices: [{ id: 'si-1', delivery_order_id: 'do-a', status: 'SENT' }],
      delivery_order_items: [
        { id: 'dl-a1', delivery_order_id: 'do-a' },
        { id: 'dl-b1', delivery_order_id: 'do-b' },
      ],
      sales_invoice_items: [
        { id: 'sl-1', sales_invoice_id: 'si-1', do_item_id: 'dl-a1' },
        { id: 'sl-2', sales_invoice_id: 'si-1', do_item_id: 'dl-b1' },
      ],
    };
    expect((await doHasDownstream(fakeSb(tables), 'do-a'))?.error).toBe('do_has_downstream');
    expect((await doHasDownstream(fakeSb(tables), 'do-b'))?.error).toBe('do_has_downstream');

    tables.sales_invoices[0]!.status = 'CANCELLED';
    expect(await doHasDownstream(fakeSb(tables), 'do-b')).toBeNull();
  });

  test('a DR built from 2 DOs locks the SECOND DO through its lines', async () => {
    const tables = {
      sales_invoices: [],
      delivery_returns: [{ id: 'dr-1', delivery_order_id: 'do-a', status: 'RECEIVED' }],
      delivery_order_items: [
        { id: 'dl-a1', delivery_order_id: 'do-a' },
        { id: 'dl-b1', delivery_order_id: 'do-b' },
      ],
      delivery_return_items: [
        { id: 'rl-1', delivery_return_id: 'dr-1', do_item_id: 'dl-a1' },
        { id: 'rl-2', delivery_return_id: 'dr-1', do_item_id: 'dl-b1' },
      ],
    };
    expect((await doHasDownstream(fakeSb(tables), 'do-a'))?.error).toBe('do_has_downstream');
    expect((await doHasDownstream(fakeSb(tables), 'do-b'))?.error).toBe('do_has_downstream');

    tables.delivery_returns[0]!.status = 'CANCELLED';
    expect(await doHasDownstream(fakeSb(tables), 'do-b')).toBeNull();
  });

  test('a GRN line with invoiced_qty > 0 locks the GRN', async () => {
    const sb = fakeSb({ grn_items: [{ grn_id: 'g1', invoiced_qty: 2, returned_qty: 0 }] });
    expect((await grnHasDownstream(sb, 'g1'))?.error).toBe('grn_has_downstream');
  });

  test('a GRN line with returned_qty > 0 locks the GRN', async () => {
    const sb = fakeSb({ grn_items: [{ grn_id: 'g1', invoiced_qty: 0, returned_qty: 1 }] });
    expect((await grnHasDownstream(sb, 'g1'))?.error).toBe('grn_has_downstream');
  });

  test('a GRN nothing has been drawn from stays editable', async () => {
    const sb = fakeSb({
      grn_items: [
        { grn_id: 'g1', invoiced_qty: 0, returned_qty: 0 },
        { grn_id: 'g1', invoiced_qty: 0, returned_qty: 0 },
      ],
    });
    expect(await grnHasDownstream(sb, 'g1')).toBeNull();
  });
});

describe('a read that failed is not an absence', () => {
  const brokenSb = () => ({
    from: () => {
      const b: Record<string, unknown> = {
        select() { return b; },
        eq() { return b; },
        neq() { return b; },
        in() { return b; },
        order() { return b; },
        range() { return b; },
        then(resolve: (v: unknown) => unknown) {
          return Promise.resolve({ data: null, count: null, error: { message: 'connection reset' } }).then(resolve);
        },
      };
      return b;
    },
  }) as never;

  test('an SO whose child count could not be read stays locked', async () => {
    const refusal = await soHasDownstream(brokenSb(), 'HC-SO-1');
    expect(refusal?.error).toBe('downstream_check_failed');
    expect(refusal?.message).toContain('connection reset');
  });

  test('PO, DO and GRN refuse on an unreadable read too', async () => {
    expect((await poHasDownstream(brokenSb(), 'po-1'))?.error).toBe('downstream_check_failed');
    expect((await doHasDownstream(brokenSb(), 'do-1'))?.error).toBe('downstream_check_failed');
    expect((await grnHasDownstream(brokenSb(), 'g1'))?.error).toBe('downstream_check_failed');
  });
});

describe('soDocNosWithDownstream', () => {
  test('an order locks on a DO or an SI, and each is counted once', () => {
    const locked = soDocNosWithDownstream(
      [{ so_doc_no: 'SO-1' }, { so_doc_no: 'SO-1' }, { so_doc_no: 'SO-2' }],
      [{ so_doc_no: 'SO-3' }, { so_doc_no: 'SO-1' }],
    );
    expect([...locked].sort()).toEqual(['SO-1', 'SO-2', 'SO-3']);
  });

  test('rows with no sales order, and an empty page, lock nothing', () => {
    expect(soDocNosWithDownstream([{ so_doc_no: null }], []).size).toBe(0);
    expect(soDocNosWithDownstream([], []).size).toBe(0);
    expect(soDocNosWithDownstream().size).toBe(0);
  });
});
