import { describe, expect, it } from 'vitest';
import type { InventoryReservation } from '../../vendor/scm/lib/inventory-queries';
import { lineStockSourceText, lineStockSources, lotOriginText, lotRackText, stockGoesTo } from './mrp-stock-sources';

const lot = (over: Partial<InventoryReservation>): InventoryReservation => ({
  warehouse_id: 'kl', warehouse_code: 'KL', warehouse_name: 'KL WAREHOUSE', item_code: 'JAGER-(Q)', product_name: null,
  variant_key: '', batch_no: null, qty_remaining: 1, unit_cost_sen: 0, received_at: null, status: 'RESERVED',
  reserved_by: [], reserved_since: null, ...over,
});

describe('MRP stock sources', () => {
  it('a GRN lot names its GRN and PO; a PC Receive lot reads Consignment; a transfer is named', () => {
    expect(lotOriginText(lot({ origin_doc_type: 'GRN', origin_doc_no: 'HC-GRN-1', source_po_no: 'HC-PO-1' }))).toBe('HC-GRN-1 · HC-PO-1');
    expect(lotOriginText(lot({ is_consignment: true, origin_doc_no: '2990-PCR-1' }))).toBe('2990-PCR-1 · Consignment');
    expect(lotOriginText(lot({ origin_doc_type: 'GRN', origin_doc_no: 'HC-GRN-1', origin_via: ['HC-ST-9'] }))).toBe('HC-GRN-1 · via transfer HC-ST-9');
  });

  it('rack words: recorded, likely, or not recorded', () => {
    expect(lotRackText(lot({ racks: ['L4.1'] }))).toBe('rack L4.1');
    expect(lotRackText(lot({ racks: ['L4.1'], rack_guess: true }))).toBe('rack L4.1 (likely)');
    expect(lotRackText(lot({}))).toBe('rack not recorded');
  });

  it('the Stock number lists SO · qty · warehouse, only for the row\'s orders', () => {
    const lots = [
      lot({ mrp_assigned_to: [{ doc_no: 'SO-1', delivery_date: null, qty: 1 }, { doc_no: 'SO-9', delivery_date: null, qty: 2 }] }),
      lot({ mrp_assigned_to: [{ doc_no: 'SO-1', delivery_date: null, qty: 1 }] }),
    ];
    expect(stockGoesTo(lots, new Set(['SO-1']))).toEqual([{ soDocNo: 'SO-1', qty: 2, warehouse: 'KL WAREHOUSE' }]);
  });

  it('the stock chip names warehouse, origin, rack, qty and the draft DO holding it', () => {
    const lots = [lot({ origin_doc_type: 'GRN', origin_doc_no: 'HC-GRN-1', source_po_no: 'HC-PO-1', racks: ['A1'],
      mrp_assigned_to: [{ doc_no: 'SO-1', delivery_date: null, qty: 1, draft_do_nos: ['HC-DO-7'] }] })];
    const [s] = lineStockSources(lots, 'SO-1');
    expect(s && lineStockSourceText(s)).toBe('1 · KL WAREHOUSE · HC-GRN-1 · HC-PO-1 · rack A1 · held by draft HC-DO-7');
    expect(lineStockSources(lots, 'SO-2')).toEqual([]);
  });
});
