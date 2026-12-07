import { describe, it, expect } from 'vitest';
import {
  buildConsignmentSoldRows, soldRowKey, splitByWeight, summarizeReceiveLines,
  type TraceConsumption, type TraceInput, type TraceLot, type TraceReceive,
} from './consignment-sold-trace';
import { isConsignmentLotSource, isConsignmentBatch } from './inventory-movements';
import { filterSoldRows } from '../routes/consignment-sold';

const RCV: TraceReceive = {
  id: 'rcv-1', receive_number: 'HC-PCR-2610-003', pc_order_id: 'pco-1', pc_order_no: 'HC-PCO-2610-002',
  supplier_id: 'sup-1', received_at: '2026-10-28', status: 'POSTED',
  items: [{ id: 'rcvi-1', item_code: 'JAGER-(Q)', pc_order_item_id: 'pcoi-1', qty_accepted: 2, variant_label: null }],
};

const lot = (over: Partial<TraceLot>): TraceLot => ({
  id: 'x', item_code: 'JAGER-(Q)', variant_key: '', batch_no: 'HC-PCO-2610-002',
  source_doc_type: 'PC_RECEIVE', source_doc_id: 'rcv-1', source_doc_no: 'HC-PCR-2610-003', received_at: '2026-10-28', ...over,
});

const con = (over: Partial<TraceConsumption>): TraceConsumption => ({
  lot_id: 'x', qty_consumed: 1, source_doc_type: 'DO', source_doc_id: 'do-1', item_code: 'JAGER-(Q)', variant_key: '',
  consumed_at: '2026-12-02T03:00:00Z', ...over,
});

const base = (over: Partial<TraceInput>): TraceInput => ({
  lots: [], consumptions: [], receives: [RCV],
  dos: [{ id: 'do-1', do_number: 'HC-DO-2612-001', so_doc_no: 'HC-SO-000001', customer_name: 'Customer A', status: 'DELIVERED' }],
  suppliers: [{ id: 'sup-1', code: 'S01', name: 'Supplier One' }],
  returnedByDoItem: new Map(), marks: [], ...over,
});

describe('consignment identity survives a stock transfer', () => {
  it('a lot opened by a transfer of consignment goods is still consignment (batch = PC Order number)', () => {
    expect(isConsignmentLotSource('STOCK_TRANSFER', 'HC-ST-2611-010', 'HC-PCO-2610-002')).toBe(true);
    expect(isConsignmentLotSource('DR', 'HC-DR-2612-001', '2990-PCO-2611-009')).toBe(true);
    expect(isConsignmentLotSource('STOCK_TRANSFER', 'HC-ST-2611-010', 'HC-PCR-2610-003')).toBe(true);
  });

  it('an owned batch never reads as consignment', () => {
    expect(isConsignmentLotSource('STOCK_TRANSFER', 'HC-ST-2611-010', 'HC-PO-2610-002')).toBe(false);
    expect(isConsignmentLotSource('GRN', 'HC-GRN-2611-001', 'HC-SA-2612-001')).toBe(false);
    expect(isConsignmentBatch('HC-PCT-2610-001')).toBe(false);
    expect(isConsignmentBatch(null)).toBe(false);
  });
});

describe('buildConsignmentSoldRows', () => {
  it('a DO that ships straight from the PC Receive lot names the receive, order, supplier and customer', () => {
    const rows = buildConsignmentSoldRows(base({ lots: [lot({ id: 'L1' })], consumptions: [con({ lot_id: 'L1' })] }));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      doNumber: 'HC-DO-2612-001', soDocNo: 'HC-SO-000001', customerName: 'Customer A', shippedAt: '2026-12-02',
      receiveNumber: 'HC-PCR-2610-003', pcOrderNo: 'HC-PCO-2610-002', receiveItemId: 'rcvi-1', pcOrderItemId: 'pcoi-1',
      supplierName: 'Supplier One', qtySold: 1, status: 'TO_BILL',
    });
  });

  it('follows two stock transfers back to the PC Receive', () => {
    const lots = [
      lot({ id: 'L1' }),
      lot({ id: 'L2', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', source_doc_no: 'HC-ST-2611-001' }),
      lot({ id: 'L3', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-2', source_doc_no: 'HC-ST-2611-002' }),
    ];
    const consumptions = [
      con({ lot_id: 'L1', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1' }),
      con({ lot_id: 'L2', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-2' }),
      con({ lot_id: 'L3' }),
    ];
    const rows = buildConsignmentSoldRows(base({ lots, consumptions }));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.receiveId).toBe('rcv-1');
    expect(rows[0]!.key).toBe(soldRowKey('do-1', 'JAGER-(Q)', '', 'rcv-1'));
  });

  it('a transfer that mixed two receives splits the shipped units by what each gave', () => {
    const rcv2: TraceReceive = { ...RCV, id: 'rcv-2', receive_number: 'HC-PCR-2611-001', items: [{ ...RCV.items[0]!, id: 'rcvi-2' }] };
    const lots = [
      lot({ id: 'A' }),
      lot({ id: 'B', source_doc_id: 'rcv-2', source_doc_no: 'HC-PCR-2611-001' }),
      lot({ id: 'T', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', source_doc_no: 'HC-ST-2611-001' }),
    ];
    const consumptions = [
      con({ lot_id: 'A', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', qty_consumed: 1 }),
      con({ lot_id: 'B', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', qty_consumed: 1 }),
      con({ lot_id: 'T', qty_consumed: 2 }),
    ];
    const rows = buildConsignmentSoldRows(base({ lots, consumptions, receives: [RCV, rcv2] }));
    expect(rows.map((r) => [r.receiveNumber, r.qtySold]).sort()).toEqual([['HC-PCR-2610-003', 1], ['HC-PCR-2611-001', 1]]);
  });

  it('owned stock shipped on the same DO is not listed', () => {
    const rows = buildConsignmentSoldRows(base({
      lots: [lot({ id: 'own', batch_no: 'HC-PO-2610-001', source_doc_type: 'GRN', source_doc_id: 'grn-1', source_doc_no: 'HC-GRN-2610-001' })],
      consumptions: [con({ lot_id: 'own' })],
    }));
    expect(rows).toHaveLength(0);
  });

  it('a delivery return puts the unit back to unsold', () => {
    const rows = buildConsignmentSoldRows(base({
      lots: [lot({ id: 'L1' })], consumptions: [con({ lot_id: 'L1' })],
      returnedByDoItem: new Map([['do-1|JAGER-(Q)', 1]]),
    }));
    expect(rows[0]).toMatchObject({ qtyShipped: 1, qtyReturned: 1, qtySold: 0, status: 'RETURNED' });
    expect(filterSoldRows(rows, { supplierId: null, status: null, from: null, to: null, q: null })).toHaveLength(0);
    expect(filterSoldRows(rows, { supplierId: null, status: 'RETURNED', from: null, to: null, q: null })).toHaveLength(1);
  });

  it('a supplier invoice mark turns the row to Supplier invoiced', () => {
    const key = soldRowKey('do-1', 'JAGER-(Q)', '', 'rcv-1');
    const rows = buildConsignmentSoldRows(base({
      lots: [lot({ id: 'L1' })], consumptions: [con({ lot_id: 'L1' })],
      marks: [{ row_key: key, supplier_invoice_no: 'INV-77', invoiced_at: '2026-12-07T00:00:00Z', qty: 1 }],
    }));
    expect(rows[0]).toMatchObject({ status: 'INVOICED', supplierInvoiceNo: 'INV-77' });
  });

  it('a customer-returned lot sold again falls back to the receive of its PC Order', () => {
    const rows = buildConsignmentSoldRows(base({
      lots: [lot({ id: 'R', source_doc_type: 'DR', source_doc_id: 'dr-1', source_doc_no: 'HC-DR-2612-001' })],
      consumptions: [con({ lot_id: 'R' })],
    }));
    expect(rows[0]!.receiveNumber).toBe('HC-PCR-2610-003');
  });
});

describe('summarizeReceiveLines', () => {
  it('received minus sold minus sent back to the supplier is still with us', () => {
    const rows = buildConsignmentSoldRows(base({ lots: [lot({ id: 'L1' })], consumptions: [con({ lot_id: 'L1' })] }));
    expect(summarizeReceiveLines([RCV], rows, new Map())).toEqual([
      { receiveItemId: 'rcvi-1', receiveId: 'rcv-1', pcOrderItemId: 'pcoi-1', itemCode: 'JAGER-(Q)', received: 2, sold: 1, returnedToSupplier: 0, withUs: 1 },
    ]);
    expect(summarizeReceiveLines([RCV], rows, new Map([['rcvi-1', 1]]))[0]).toMatchObject({ sold: 1, returnedToSupplier: 1, withUs: 0 });
  });
});

describe('splitByWeight', () => {
  it('always adds up to the quantity', () => {
    expect(splitByWeight(3, [1, 1])).toEqual([2, 1]);
    expect(splitByWeight(1, [1, 2])).toEqual([0, 1]);
    expect(splitByWeight(0, [1])).toEqual([0]);
  });
});
