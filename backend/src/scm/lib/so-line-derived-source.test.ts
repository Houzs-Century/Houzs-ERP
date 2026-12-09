import { describe, expect, test } from 'vitest';
import { assignReadyLots, pcReceiveAssignedSos, soLineReadySourcePos } from './source-po-trace';
import type { MrpResult } from '../routes/mrp';
import { assignmentsByReceiveLine } from '../routes/consignment-sold';

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const q: Record<string, unknown> = {};
    Object.assign(q, {
      select: () => q,
      eq: (col: string, v: unknown) => { rows = rows.filter((r) => r[col] === v); return q; },
      in: (col: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[col])); return q; },
      gt: (col: string, v: number) => { rows = rows.filter((r) => Number(r[col]) > v); return q; },
      order: () => q,
      range: (a: number, b: number) => { rows = rows.slice(a, b + 1); return q; },
      then: (ok: (v: { data: Row[]; error: null }) => unknown) => Promise.resolve(ok({ data: rows, error: null })),
    });
    return q;
  };
  return { from };
}

const CO = 2;
const KL = 'wh-kl';
const PJ = 'wh-pj';
const REGAL = 'REGAL-(K)';
const REGAL_VK = 'bedframe=BF-17|divan=8|leg=2|gap=14|totalheight=24';
const MATT = 'HAPPI.S PURECOOL MATT (K)';

function sku(itemCode: string, variantKey: string, lines: Array<{ soItemId: string; soDocNo: string; stockQty: number }>) {
  return { warehouseId: KL, warehouseCode: 'KL WAREHOUSE', warehouseName: 'BALAKONG WAREHOUSE', itemCode, variantKey, lines };
}

const lot = (r: Row): Row => ({ company_id: CO, received_at: '2026-12-01T00:00:00Z', ...r });

function so2612005(extraRegalClaims: Array<{ soItemId: string; soDocNo: string; stockQty: number }> = [], withConsumption = true) {
  const db = fakeDb({
    inventory_lots: [
      lot({ id: 'lot-kl-regal', warehouse_id: KL, item_code: REGAL, variant_key: REGAL_VK, qty_remaining: 1, batch_no: '2990-PCO-2612-001',
        source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-005', source_doc_no: '2990-ST-2612-005' }),
      lot({ id: 'lot-pj-regal', warehouse_id: PJ, item_code: REGAL, variant_key: REGAL_VK, qty_remaining: 0, batch_no: '2990-PCO-2612-001',
        source_doc_type: 'PC_RECEIVE', source_doc_id: 'pcr-004', source_doc_no: '2990-PCR-2612-004' }),
      lot({ id: 'lot-kl-matt', warehouse_id: KL, item_code: MATT, variant_key: null, qty_remaining: 1, batch_no: null,
        source_doc_type: null, source_doc_id: null, source_doc_no: null }),
    ],
    inventory_lot_consumptions: withConsumption ? [
      { company_id: CO, id: 'c1', lot_id: 'lot-pj-regal', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-005', item_code: REGAL, variant_key: REGAL_VK, qty_consumed: 1 },
    ] : [],
    purchase_consignment_receives: [
      { company_id: CO, id: 'pcr-003', receive_number: '2990-PCR-2612-003', pc_order_no: '2990-PCO-2612-001', received_at: '2026-12-07T00:00:00Z', status: 'CANCELLED' },
      { company_id: CO, id: 'pcr-004', receive_number: '2990-PCR-2612-004', pc_order_no: '2990-PCO-2612-001', received_at: '2026-12-08T00:00:00Z', status: 'POSTED' },
      { company_id: 1, id: 'pcr-other-co', receive_number: 'HC-PCR-2612-001', pc_order_no: '2990-PCO-2612-001', received_at: '2026-12-01T00:00:00Z', status: 'POSTED' },
    ],
    purchase_consignment_receive_items: [
      { pc_receive_id: 'pcr-003', item_code: REGAL },
      { pc_receive_id: 'pcr-004', item_code: REGAL },
      { pc_receive_id: 'pcr-other-co', item_code: REGAL },
    ],
  });
  const mrp = {
    skus: [
      sku(REGAL, REGAL_VK, [...extraRegalClaims, { soItemId: 'so5-regal', soDocNo: '2990-SO-2612-005', stockQty: 1 }]),
      sku(MATT, '', [{ soItemId: 'so5-matt', soDocNo: '2990-SO-2612-005', stockQty: 1 }]),
    ],
  } as unknown as MrpResult;
  return { db, mrp };
}

describe('SO line Source and PC Receive "Assigned to" read one projection', () => {
  test('SO-2612-005: bedframe is PCR-2612-004 consignment, mattress is stock in KL WAREHOUSE', async () => {
    const { db, mrp } = so2612005();
    const out = await soLineReadySourcePos(db, CO, mrp, [
      { id: 'so5-regal', item_group: 'BEDFRAME', qty: 1, stock_status: 'READY' },
      { id: 'so5-matt', item_group: 'MATTRESS', qty: 1, stock_status: 'READY' },
    ]);
    expect(out.get('so5-regal')).toMatchObject([{ po: null, kind: 'consignment', doc: '2990-PCR-2612-004', qty: 1 }]);
    expect(out.get('so5-regal')?.[0]?.placed?.map((p) => p.docNo)).toEqual(['2990-ST-2612-005']);
    expect(out.get('so5-matt')).toMatchObject([{ po: null, kind: 'stock', warehouse: 'KL WAREHOUSE', qty: 1 }]);
  });

  test('production shape: the transfer drew no recorded lot, the PC Order batch still names PCR-2612-004', async () => {
    const { db, mrp } = so2612005([], false);
    const out = await soLineReadySourcePos(db, CO, mrp, [{ id: 'so5-regal', item_group: 'BEDFRAME', qty: 1, stock_status: 'READY' }]);
    expect(out.get('so5-regal')).toMatchObject([{ po: null, kind: 'consignment', doc: '2990-PCR-2612-004', qty: 1 }]);
    const assigned = await pcReceiveAssignedSos(db, CO, mrp, { receiveNumber: '2990-PCR-2612-004', itemCodes: [REGAL] });
    expect(assigned.map((a) => a.soDocNo)).toEqual(['2990-SO-2612-005']);
  });

  test('PCR-2612-004 reads as assigned to SO-2612-005 before the DO posts', async () => {
    const { db, mrp } = so2612005();
    const out = await pcReceiveAssignedSos(db, CO, mrp, { receiveNumber: '2990-PCR-2612-004', itemCodes: [REGAL] });
    expect(out).toEqual([{ itemCode: REGAL, variantKey: REGAL_VK, soDocNo: '2990-SO-2612-005', soItemId: 'so5-regal', qty: 1 }]);
  });

  test('two READY lines on one lot: the earlier claim in queue order takes it, on both screens', async () => {
    const { db, mrp } = so2612005([{ soItemId: 'so9-regal', soDocNo: '2990-SO-2612-009', stockQty: 1 }]);
    const src = await soLineReadySourcePos(db, CO, mrp, [{ id: 'so5-regal', qty: 1, stock_status: 'READY' }, { id: 'so9-regal', qty: 1, stock_status: 'READY' }]);
    expect(src.get('so9-regal')?.[0]?.kind).toBe('consignment');
    expect(src.has('so5-regal')).toBe(false);
    const assigned = await pcReceiveAssignedSos(db, CO, mrp, { receiveNumber: '2990-PCR-2612-004', itemCodes: [REGAL] });
    expect(assigned.map((a) => a.soDocNo)).toEqual(['2990-SO-2612-009']);
  });

  test('another receive is never assigned these goods', async () => {
    const { db, mrp } = so2612005();
    expect(await pcReceiveAssignedSos(db, CO, mrp, { receiveNumber: '2990-PCR-2612-003', itemCodes: [REGAL] })).toEqual([]);
  });

  test('no company, no read', async () => {
    const { db, mrp } = so2612005();
    expect(await pcReceiveAssignedSos(db, null, mrp, { receiveNumber: '2990-PCR-2612-004', itemCodes: [REGAL] })).toEqual([]);
  });

  test('assignReadyLots walks claims in order over lots in order', () => {
    expect(assignReadyLots([{ stockQty: 2 }, { stockQty: 2 }], [1, 2, 5])).toEqual([
      { claimIdx: 0, lotIdx: 0, qty: 1 }, { claimIdx: 0, lotIdx: 1, qty: 1 },
      { claimIdx: 1, lotIdx: 1, qty: 1 }, { claimIdx: 1, lotIdx: 2, qty: 1 },
    ]);
  });

  test('an assignment lands on the receive line of its item; another item never takes it', () => {
    const a = { itemCode: REGAL, variantKey: REGAL_VK, soDocNo: '2990-SO-2612-005', soItemId: 'so5-regal', qty: 1 };
    const lines = [
      { id: 'pcr4-l1', item_code: REGAL, item_group: 'BEDFRAME', variants: null },
      { id: 'pcr4-l2', item_code: 'OTHER', item_group: 'BEDFRAME', variants: null },
    ];
    expect(assignmentsByReceiveLine(lines, [a])).toEqual([{ receiveItemId: 'pcr4-l1', soDocNo: '2990-SO-2612-005', soItemId: 'so5-regal', qty: 1 }]);
    expect(assignmentsByReceiveLine([lines[1]!], [a])).toEqual([]);
  });
});
