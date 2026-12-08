import { describe, it, expect } from 'vitest';
import { buildConsignmentSoldRows, type TraceInput, type TraceReceive } from './consignment-sold-trace';
import { planOutConsume, type OutLot } from './fifo-out-consume';

const VK = 'fabriccode=bf-17|gap=14"|divanheight=8"|legheight=2"|totalheight=24"';

const PCR_2612_004: TraceReceive = {
  id: 'bb6df66f', receive_number: '2990-PCR-2612-004', pc_order_id: 'bd6b4b4a', pc_order_no: '2990-PCO-2612-001',
  supplier_id: 'hookka', received_at: '2026-12-08', status: 'POSTED',
  items: [{ id: '51040dc6', item_code: 'REGAL-(K)', pc_order_item_id: '1316d032', qty_accepted: 1, variant_label: null }],
};

describe('2990-SO-2612-005 REGAL-(K): the unit received on 2990-PCR-2612-004 and moved to KL by 2990-ST-2612-005', () => {
  it('posting 2990-DO-2612-021 (line with no batch) draws the transferred consignment lot, the only lot of that variant at KL', () => {
    const klSameVariant: OutLot[] = [
      { lotId: '704f3a7b', receivedAt: '2026-12-08T11:36:50Z', qtyRemaining: 1, unitCostSen: 70000, batchNo: '2990-PCO-2612-001' },
    ];
    const out = planOutConsume(1, null, klSameVariant, null);
    expect(out.qtyConsumed).toBe(1);
    expect(out.qtyShort).toBe(0);
    expect(out.lotsAfter[0]!.qtyRemaining).toBe(0);
  });

  it('once the DO consumes that lot, PCR-2612-004 reads Sold 1, Sold To SO-2612-005, Sold Date = the DO date', () => {
    const input: TraceInput = {
      lots: [
        { id: '2856b655', item_code: 'REGAL-(K)', variant_key: VK, batch_no: '2990-PCO-2612-001', source_doc_type: 'PC_RECEIVE', source_doc_id: 'bb6df66f', source_doc_no: '2990-PCR-2612-004', received_at: '2026-12-08T11:36:19Z' },
        { id: '704f3a7b', item_code: 'REGAL-(K)', variant_key: VK, batch_no: '2990-PCO-2612-001', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-005', source_doc_no: '2990-ST-2612-005', received_at: '2026-12-08T11:36:50Z' },
      ],
      consumptions: [
        { lot_id: '2856b655', qty_consumed: 1, source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-005', item_code: 'REGAL-(K)', variant_key: VK, consumed_at: '2026-12-08T11:36:50Z' },
        { lot_id: '704f3a7b', qty_consumed: 1, source_doc_type: 'DO', source_doc_id: '04981dea', item_code: 'REGAL-(K)', variant_key: VK, consumed_at: '2026-12-09T02:00:00Z' },
      ],
      receives: [PCR_2612_004],
      dos: [{ id: '04981dea', do_number: '2990-DO-2612-021', so_doc_no: '2990-SO-2612-005', customer_name: null, status: 'DELIVERED', do_date: '2026-12-08' }],
      suppliers: [{ id: 'hookka', code: '400-H004', name: 'HOOKKA INDUSTRIES SDN. BHD.' }],
      returnedByDoItem: new Map(),
      marks: [],
    };
    const rows = buildConsignmentSoldRows(input);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      receiveNumber: '2990-PCR-2612-004', pcOrderNo: '2990-PCO-2612-001', soDocNo: '2990-SO-2612-005',
      doNumber: '2990-DO-2612-021', shippedAt: '2026-12-08', qtySold: 1, status: 'TO_BILL',
    });
  });

  it('a DO still in DRAFT has consumed nothing, so the receive is not yet sold', () => {
    const rows = buildConsignmentSoldRows({
      lots: [], consumptions: [], receives: [PCR_2612_004],
      dos: [{ id: '04981dea', do_number: '2990-DO-2612-021', so_doc_no: '2990-SO-2612-005', customer_name: null, status: 'DRAFT', do_date: '2026-12-08' }],
      suppliers: [], returnedByDoItem: new Map(), marks: [],
    });
    expect(rows).toHaveLength(0);
  });
});
