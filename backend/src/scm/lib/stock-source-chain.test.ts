import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';
import { resolveDoLineSourceChains, resolveSoLineSourceChains } from './stock-source-chain';
import { readyChipToChains, resolveDoSourceChains } from './do-line-source';
import { docBatchKind, poOfBatch, stampDocBatch, stampsDocBatch } from './stock-source-doc';

const CO = 1;
const lot = (id: string, o: Partial<Row>): Row => ({
  id, company_id: CO, item_code: 'BED-1', variant_key: '', batch_no: null,
  source_doc_type: null, source_doc_id: null, source_doc_no: null, ...o,
});
const cons = (id: string, lotId: string, docType: string, docId: string, qty: number, o: Partial<Row> = {}): Row => ({
  id, company_id: CO, lot_id: lotId, source_doc_type: docType, source_doc_id: docId,
  item_code: 'BED-1', variant_key: '', qty_consumed: qty, ...o,
});
const doLine = (id: string, doId: string, o: Partial<Row> = {}) => ({
  id, delivery_order_id: doId, item_code: 'BED-1', item_group: null, variants: null, so_item_id: null, ...o,
} as { id: string; delivery_order_id: string; item_code: string | null; item_group: string | null; variants: null; so_item_id: string | null });

const base = (): Record<string, Row[]> => ({
  inventory_lots: [], inventory_lot_consumptions: [], delivery_returns: [],
  grns: [{ id: 'grn-1', purchase_order_id: 'po-1' }],
  purchase_orders: [{ id: 'po-1', po_number: 'HC-PO-2607-018', company_id: CO }],
  stock_adjustments: [{ id: 'sa-1', adjustment_no: 'HC-SA-2612-003', company_id: CO }],
  stock_takes: [{ id: 'stk-1', take_no: 'HC-STK-2612-001', company_id: CO }],
  mfg_sales_order_items: [], delivery_order_items: [],
});

describe('resolveDoLineSourceChains', () => {
  test('PO via GRN: an un-batched GRN lot names its PO and the GRN', async () => {
    const t = base();
    t.inventory_lots.push(lot('L1', { source_doc_type: 'GRN', source_doc_id: 'grn-1', source_doc_no: 'HC-GRN-2607-004' }));
    t.inventory_lot_consumptions.push(cons('c1', 'L1', 'DO', 'do-1', 2));
    const out = await resolveDoLineSourceChains(fakeSb(t), CO, [doLine('dl1', 'do-1')]);
    expect(out.get('dl1')).toEqual([{
      origin: { kind: 'PO', docNo: 'HC-PO-2607-018', docId: 'po-1', label: null },
      grn: { docNo: 'HC-GRN-2607-004', docId: 'grn-1' },
      via: [], qty: 2, state: 'shipped',
    }]);
  });

  test('adjustment: the SA number (the lot batch) is the origin, linked to the adjustment', async () => {
    const t = base();
    t.inventory_lots.push(lot('L1', { batch_no: 'HC-SA-2612-003', source_doc_type: 'ADJUSTMENT', source_doc_id: 'sa-1', source_doc_no: 'HC-SA-2612-003' }));
    t.inventory_lot_consumptions.push(cons('c1', 'L1', 'DO', 'do-1', 1));
    const [chain] = (await resolveDoLineSourceChains(fakeSb(t), CO, [doLine('dl1', 'do-1')])).get('dl1') ?? [];
    expect(chain.origin).toEqual({ kind: 'ADJUSTMENT', docNo: 'HC-SA-2612-003', docId: 'sa-1', label: null });
    expect(chain.grn).toBeNull();
  });

  test('old un-batched adjustment lot: its recorded source document is the origin', async () => {
    const t = base();
    t.inventory_lots.push(lot('L1', { source_doc_type: 'ADJUSTMENT', source_doc_id: 'sa-1', source_doc_no: 'HC-SA-2612-003' }));
    t.inventory_lot_consumptions.push(cons('c1', 'L1', 'DO', 'do-1', 1));
    const [chain] = (await resolveDoLineSourceChains(fakeSb(t), CO, [doLine('dl1', 'do-1')])).get('dl1') ?? [];
    expect(chain.origin).toMatchObject({ kind: 'ADJUSTMENT', docNo: 'HC-SA-2612-003', docId: 'sa-1' });
  });

  test('stock take gain: the STK number is the origin', async () => {
    const t = base();
    t.inventory_lots.push(lot('L1', { batch_no: 'HC-STK-2612-001', source_doc_type: 'STOCK_TAKE', source_doc_id: 'stk-1', source_doc_no: 'HC-STK-2612-001' }));
    t.inventory_lot_consumptions.push(cons('c1', 'L1', 'DO', 'do-1', 3));
    const [chain] = (await resolveDoLineSourceChains(fakeSb(t), CO, [doLine('dl1', 'do-1')])).get('dl1') ?? [];
    expect(chain).toMatchObject({ origin: { kind: 'STOCK_TAKE', docNo: 'HC-STK-2612-001', docId: 'stk-1' }, qty: 3 });
  });

  test('transfer keeps the original PO batch, adds the transfer, and walks back to the GRN', async () => {
    const t = base();
    t.inventory_lots.push(
      lot('SRC', { batch_no: 'HC-PO-2607-018', source_doc_type: 'GRN', source_doc_id: 'grn-1', source_doc_no: 'HC-GRN-2607-004' }),
      lot('DST', { batch_no: 'HC-PO-2607-018', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', source_doc_no: 'HC-ST-2612-004' }),
    );
    t.inventory_lot_consumptions.push(cons('c0', 'SRC', 'STOCK_TRANSFER', 'st-1', 5), cons('c1', 'DST', 'DO', 'do-1', 1));
    const [chain] = (await resolveDoLineSourceChains(fakeSb(t), CO, [doLine('dl1', 'do-1')])).get('dl1') ?? [];
    expect(chain).toMatchObject({
      origin: { kind: 'PO', docNo: 'HC-PO-2607-018', docId: 'po-1' },
      grn: { docNo: 'HC-GRN-2607-004', docId: 'grn-1' },
      via: [{ kind: 'STOCK_TRANSFER', docNo: 'HC-ST-2612-004', docId: 'st-1' }],
    });
  });

  test('transfer of adjustment stock keeps the SA number as origin', async () => {
    const t = base();
    t.inventory_lots.push(
      lot('SRC', { batch_no: 'HC-SA-2612-003', source_doc_type: 'ADJUSTMENT', source_doc_id: 'sa-1', source_doc_no: 'HC-SA-2612-003' }),
      lot('DST', { batch_no: 'HC-SA-2612-003', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-1', source_doc_no: 'HC-ST-2612-004' }),
    );
    t.inventory_lot_consumptions.push(cons('c0', 'SRC', 'STOCK_TRANSFER', 'st-1', 1), cons('c1', 'DST', 'DO', 'do-1', 1));
    const [chain] = (await resolveDoLineSourceChains(fakeSb(t), CO, [doLine('dl1', 'do-1')])).get('dl1') ?? [];
    expect(chain.origin).toMatchObject({ kind: 'ADJUSTMENT', docNo: 'HC-SA-2612-003', docId: 'sa-1' });
    expect(chain.via.map((v) => v.docNo)).toEqual(['HC-ST-2612-004']);
  });

  test('delivery return: an un-batched returned lot walks back through the first DO to its PO, return recorded', async () => {
    const t = base();
    t.inventory_lots.push(
      lot('GRNLOT', { source_doc_type: 'GRN', source_doc_id: 'grn-1', source_doc_no: 'HC-GRN-2607-004' }),
      lot('RET', { source_doc_type: 'DR', source_doc_id: 'dr-1', source_doc_no: 'HC-DR-2612-002' }),
    );
    t.delivery_returns.push({ id: 'dr-1', delivery_order_id: 'do-0', company_id: CO });
    t.inventory_lot_consumptions.push(cons('c0', 'GRNLOT', 'DO', 'do-0', 1), cons('c1', 'RET', 'DO', 'do-1', 1));
    const [chain] = (await resolveDoLineSourceChains(fakeSb(t), CO, [doLine('dl1', 'do-1')])).get('dl1') ?? [];
    expect(chain).toMatchObject({
      origin: { kind: 'PO', docNo: 'HC-PO-2607-018' },
      grn: { docNo: 'HC-GRN-2607-004' },
      via: [{ kind: 'DELIVERY_RETURN', docNo: 'HC-DR-2612-002', docId: 'dr-1' }],
    });
  });

  test('old opening stock names the source document the lot records', async () => {
    const t = base();
    t.inventory_lots.push(lot('L1', { source_doc_type: 'OPENING', source_doc_no: 'AC-OPEN-2024' }));
    t.inventory_lot_consumptions.push(cons('c1', 'L1', 'DO', 'do-1', 1));
    const [chain] = (await resolveDoLineSourceChains(fakeSb(t), CO, [doLine('dl1', 'do-1')])).get('dl1') ?? [];
    expect(chain.origin).toEqual({ kind: 'OTHER', docNo: 'AC-OPEN-2024', docId: null, label: 'OPENING' });
  });

  test('not yet shipped: the SO line allocated batch is shown as allocated', async () => {
    const t = base();
    t.mfg_sales_order_items.push({ id: 'so-1', allocated_batch_no: 'HC-SA-2612-003', qty: 2, company_id: CO });
    const out = await resolveDoLineSourceChains(fakeSb(t), CO, [doLine('dl1', 'do-1', { so_item_id: 'so-1' })]);
    expect(out.get('dl1')).toEqual([{
      origin: { kind: 'ADJUSTMENT', docNo: 'HC-SA-2612-003', docId: 'sa-1', label: null },
      grn: null, via: [], qty: 2, state: 'allocated',
    }]);
  });

  test('another company’s lot is not read', async () => {
    const t = base();
    t.inventory_lots.push(lot('L1', { company_id: 2, batch_no: 'HC-PO-2607-018' }));
    t.inventory_lot_consumptions.push(cons('c1', 'L1', 'DO', 'do-1', 1));
    const out = await resolveDoLineSourceChains(fakeSb(t), CO, [doLine('dl1', 'do-1')]);
    expect(out.get('dl1')).toBeUndefined();
  });

  test('many DOs cost the same number of reads as one', async () => {
    const count = async (n: number) => {
      const t = base();
      const lines = [];
      for (let i = 0; i < n; i += 1) {
        t.inventory_lots.push(lot(`L${i}`, { batch_no: 'HC-PO-2607-018', source_doc_type: 'STOCK_TRANSFER', source_doc_id: `st-${i}`, source_doc_no: `HC-ST-2612-${i}` }));
        t.inventory_lots.push(lot(`S${i}`, { source_doc_type: 'GRN', source_doc_id: 'grn-1', source_doc_no: 'HC-GRN-2607-004', batch_no: 'HC-PO-2607-018' }));
        t.inventory_lot_consumptions.push(cons(`c${i}`, `L${i}`, 'DO', `do-${i}`, 1), cons(`t${i}`, `S${i}`, 'STOCK_TRANSFER', `st-${i}`, 1));
        lines.push(doLine(`dl${i}`, `do-${i}`));
      }
      const sb = fakeSb(t);
      let reads = 0;
      const counted = { from: (tbl: string) => { reads += 1; return sb.from(tbl); } };
      const out = await resolveDoLineSourceChains(counted, CO, lines);
      expect(out.size).toBe(n);
      return reads;
    };
    expect(await count(12)).toBe(await count(1));
  });
});

describe('resolveSoLineSourceChains', () => {
  test('shipped chains from the line DOs, plus the allocated batch of the open remainder', async () => {
    const t = base();
    t.delivery_order_items.push({ id: 'dl1', delivery_order_id: 'do-1', item_code: 'BED-1', item_group: null, variants: null, so_item_id: 'so-1', company_id: CO });
    t.inventory_lots.push(lot('L1', { batch_no: 'HC-PO-2607-018', source_doc_type: 'GRN', source_doc_id: 'grn-1', source_doc_no: 'HC-GRN-2607-004' }));
    t.inventory_lot_consumptions.push(cons('c1', 'L1', 'DO', 'do-1', 1));
    const out = await resolveSoLineSourceChains(fakeSb(t), CO, [{ id: 'so-1', allocated_batch_no: 'HC-STK-2612-001', qty: 3, remaining_qty: 2 }]);
    expect(out.get('so-1')?.map((c) => [c.state, c.origin.kind, c.origin.docNo, c.origin.docId, c.qty])).toEqual([
      ['shipped', 'PO', 'HC-PO-2607-018', 'po-1', 1],
      ['allocated', 'STOCK_TAKE', 'HC-STK-2612-001', 'stk-1', 2],
    ]);
  });

  test('the same PO shipped on two DOs adds up (2 + 3 = 5), it is not the larger of the two', async () => {
    const t = base();
    t.delivery_order_items.push(
      { id: 'dl1', delivery_order_id: 'do-1', item_code: 'BED-1', item_group: null, variants: null, so_item_id: 'so-1', company_id: CO },
      { id: 'dl2', delivery_order_id: 'do-2', item_code: 'BED-1', item_group: null, variants: null, so_item_id: 'so-1', company_id: CO },
    );
    t.inventory_lots.push(
      lot('L1', { batch_no: 'HC-PO-2607-018', source_doc_type: 'GRN', source_doc_id: 'grn-1', source_doc_no: 'HC-GRN-2607-004' }),
      lot('L2', { batch_no: 'HC-PO-2607-018', source_doc_type: 'GRN', source_doc_id: 'grn-1', source_doc_no: 'HC-GRN-2607-004' }),
    );
    t.inventory_lot_consumptions.push(cons('c1', 'L1', 'DO', 'do-1', 2), cons('c2', 'L2', 'DO', 'do-2', 3));
    const out = await resolveSoLineSourceChains(fakeSb(t), CO, [{ id: 'so-1', allocated_batch_no: null, qty: 5, remaining_qty: 0 }]);
    expect(out.get('so-1')?.map((c) => [c.origin.docNo, c.qty])).toEqual([['HC-PO-2607-018', 5]]);
  });
});

describe('stock-source-doc', () => {
  test('SA / STK numbers are document batches, not POs', () => {
    expect(docBatchKind('HC-SA-2612-003')).toBe('ADJUSTMENT');
    expect(docBatchKind('2990-STK-2612-001')).toBe('STOCK_TAKE');
    expect(docBatchKind('HC-PO-2607-018')).toBeNull();
    expect(poOfBatch('HC-SA-2612-003')).toBeNull();
    expect(poOfBatch('HC-PO-2607-018')).toBe('HC-PO-2607-018');
    expect(poOfBatch('  ')).toBeNull();
  });

  test('stampDocBatch: increase lines with no batch take the document number; typed batches and decreases stay', () => {
    const lines = [
      { qty: 2, batch_no: null, item_code: 'A', variant_key: '' },
      { qty: 1, batch_no: 'SOFA-B1', item_code: 'B', variant_key: '' },
      { qty: -1, batch_no: null, item_code: 'C', variant_key: '' },
    ];
    stampDocBatch(lines, 'HC-SA-2612-003', [], 1);
    expect(lines.map((l) => l.batch_no)).toEqual(['HC-SA-2612-003', 'SOFA-B1', null]);
  });

  test('stampDocBatch on edit: a line the document already moved un-batched stays un-batched', () => {
    const lines = [{ qty: 2, batch_no: null, item_code: 'A', variant_key: 'v' }];
    stampDocBatch(lines, 'HC-SA-2612-003', [{ item_code: 'A', variant_key: 'v', batch_no: null, qty: 2 }], 1);
    expect(lines[0]?.batch_no).toBeNull();
  });
});

describe('DO-cancel add-back', () => {
  test('an ADJUSTMENT under a DO number is older stock named by that DO, not an adjustment link', async () => {
    const t = base();
    t.inventory_lots.push(lot('L1', { source_doc_type: 'ADJUSTMENT', source_doc_id: 'do-9', source_doc_no: 'HC-DO-2611-016' }));
    t.inventory_lot_consumptions.push(cons('c1', 'L1', 'DO', 'do-1', 1));
    const [chain] = (await resolveDoLineSourceChains(fakeSb(t), CO, [doLine('dl1', 'do-1')])).get('dl1') ?? [];
    expect(chain.origin).toEqual({ kind: 'OTHER', docNo: 'HC-DO-2611-016', docId: null, label: 'ADJUSTMENT' });
  });
});

describe('company 2 (2990) stock-in batches do not change', () => {
  test('a 2990 adjustment keeps its old batch_no: blank stays blank, typed stays typed', () => {
    const lines = [
      { qty: 2, batch_no: null, item_code: 'A', variant_key: '' },
      { qty: 1, batch_no: 'SOFA-B1', item_code: 'B', variant_key: '' },
    ];
    stampDocBatch(lines, '2990-SA-2612-003', [], 2);
    expect(lines.map((l) => l.batch_no)).toEqual([null, 'SOFA-B1']);
  });

  test('only company 1 stamps; an unresolved company does not', () => {
    expect(stampsDocBatch(1)).toBe(true);
    expect(stampsDocBatch(2)).toBe(false);
    expect(stampsDocBatch(null)).toBe(false);
  });
});

describe('no active company', () => {
  test('answers no chain and reads nothing', async () => {
    const t = base();
    t.inventory_lots.push(lot('L1', { batch_no: 'HC-PO-2607-018' }));
    t.inventory_lot_consumptions.push(cons('c1', 'L1', 'DO', 'do-1', 1));
    t.delivery_order_items.push({ id: 'dl1', delivery_order_id: 'do-1', item_code: 'BED-1', item_group: null, variants: null, so_item_id: 'so-1', company_id: CO });
    let reads = 0;
    const sb = fakeSb(t);
    const counted = { from: (tbl: string) => { reads += 1; return sb.from(tbl); } };
    expect((await resolveDoLineSourceChains(counted, null, [doLine('dl1', 'do-1')])).size).toBe(0);
    expect((await resolveSoLineSourceChains(counted, null, [{ id: 'so-1' }])).size).toBe(0);
    expect(reads).toBe(0);
  });
});

describe('2990-SO-2612-005: the goods 2990-DO-2612-023 actually took', () => {
  const C2 = 2;
  const setup = () => {
    const t = base();
    t.warehouses = [
      { id: 'wh-kl', code: 'KL WAREHOUSE', name: 'KL Warehouse', company_id: C2 },
      { id: 'wh-pcr', code: 'BALAKONG', name: 'Balakong', company_id: C2 },
    ];
    t.purchase_consignment_receives = [
      { id: 'pcr-4', receive_number: '2990-PCR-2612-004', pc_order_no: '2990-PCO-2612-001', received_at: '2026-12-08', status: 'POSTED', company_id: C2 },
    ];
    t.purchase_consignment_receive_items = [{ pc_receive_id: 'pcr-4', item_code: 'REGAL-(K)' }];
    t.inventory_lots.push(
      lot('RCV', { company_id: C2, item_code: 'REGAL-(K)', warehouse_id: 'wh-pcr', batch_no: '2990-PCO-2612-001', source_doc_type: 'PC_RECEIVE', source_doc_id: 'pcr-4', source_doc_no: '2990-PCR-2612-004' }),
      lot('KLB', { company_id: C2, item_code: 'REGAL-(K)', warehouse_id: 'wh-kl', batch_no: '2990-PCO-2612-001', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-5', source_doc_no: '2990-ST-2612-005' }),
      lot('GRNM', { company_id: C2, item_code: 'MATT-K', warehouse_id: 'wh-pcr', source_doc_type: 'GRN', source_doc_id: 'grn-21', source_doc_no: '2990-GRN-2612-021' }),
      lot('KLM', { company_id: C2, item_code: 'MATT-K', warehouse_id: 'wh-kl', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-4', source_doc_no: '2990-ST-2612-004' }),
    );
    const houzsDefault = { company_id: 1 };
    t.inventory_lot_consumptions.push(
      cons('c1', 'RCV', 'STOCK_TRANSFER', 'st-5', 1, { item_code: 'REGAL-(K)', ...houzsDefault }),
      cons('c2', 'KLB', 'DO', 'do-23', 1, { item_code: 'REGAL-(K)', ...houzsDefault }),
      cons('c3', 'GRNM', 'STOCK_TRANSFER', 'st-4', 1, { item_code: 'MATT-K', ...houzsDefault }),
      cons('c4', 'KLM', 'DO', 'do-23', 1, { item_code: 'MATT-K', ...houzsDefault }),
    );
    t.delivery_order_items.push(
      { id: 'dl-bed', delivery_order_id: 'do-23', item_code: 'REGAL-(K)', item_group: null, variants: null, so_item_id: 'so-bed', company_id: C2 },
      { id: 'dl-mat', delivery_order_id: 'do-23', item_code: 'MATT-K', item_group: null, variants: null, so_item_id: 'so-mat', company_id: C2 },
    );
    return t;
  };

  test('un-batched draws stamped with the HOUZS company default still count for the lot owner', async () => {
    const out = await resolveSoLineSourceChains(fakeSb(setup()), C2, [
      { id: 'so-bed', allocated_batch_no: null, qty: 1, remaining_qty: 0 },
      { id: 'so-mat', allocated_batch_no: null, qty: 1, remaining_qty: 0 },
    ]);
    expect(out.get('so-bed')).toEqual([{
      origin: { kind: 'CONSIGNMENT', docNo: '2990-PCR-2612-004', docId: 'pcr-4', label: null },
      grn: null, via: [{ kind: 'STOCK_TRANSFER', docNo: '2990-ST-2612-005', docId: 'st-5' }], qty: 1, state: 'shipped',
    }]);
    expect(out.get('so-mat')).toEqual([{
      origin: { kind: 'STOCK', docNo: null, docId: null, label: 'KL WAREHOUSE' },
      grn: { docNo: '2990-GRN-2612-021', docId: 'grn-21' },
      via: [{ kind: 'STOCK_TRANSFER', docNo: '2990-ST-2612-004', docId: 'st-4' }], qty: 1, state: 'shipped',
    }]);
  });

  test('a transfer draw with no readable row still names the PC Receive by the PC Order batch, never a PO', async () => {
    const t = setup();
    t.inventory_lot_consumptions = t.inventory_lot_consumptions.filter((c) => c.id !== 'c1');
    const out = await resolveSoLineSourceChains(fakeSb(t), C2, [{ id: 'so-bed', allocated_batch_no: null, qty: 1, remaining_qty: 0 }]);
    expect(out.get('so-bed')?.[0]?.origin).toEqual({ kind: 'CONSIGNMENT', docNo: '2990-PCR-2612-004', docId: 'pcr-4', label: null });
  });

  test('draft 2990-DO-2612-021 shows what it would take: the goods of its SO lines, never the PO they were bought on', async () => {
    const t = setup();
    t.mfg_sales_order_items = [
      { id: 'so-bed', allocated_batch_no: null, qty: 1, item_group: null, stock_status: 'DELIVERED', company_id: C2 },
      { id: 'so-mat', allocated_batch_no: null, qty: 1, item_group: null, stock_status: 'DELIVERED', company_id: C2 },
    ];
    t.purchase_order_items = [
      { id: 'poi-22', so_item_id: 'so-bed', purchase_order_id: 'po-22', item_code: 'REGAL-(K)' },
      { id: 'poi-34', so_item_id: 'so-mat', purchase_order_id: 'po-34', item_code: 'MATT-K' },
    ];
    t.delivery_order_items.push(
      { id: 'd21-bed', delivery_order_id: 'do-21', item_code: 'REGAL-(K)', item_group: null, variants: null, so_item_id: 'so-bed', company_id: C2 },
      { id: 'd21-mat', delivery_order_id: 'do-21', item_code: 'MATT-K', item_group: null, variants: null, so_item_id: 'so-mat', company_id: C2 },
    );
    const lines = t.delivery_order_items.filter((l) => l.delivery_order_id === 'do-21') as never[];
    const out = await resolveDoSourceChains(fakeSb(t), C2, lines, null);
    expect(out.get('d21-bed')?.map((c) => [c.origin.kind, c.origin.docNo, c.state])).toEqual([['CONSIGNMENT', '2990-PCR-2612-004', 'allocated']]);
    expect(out.get('d21-mat')?.map((c) => [c.origin.kind, c.origin.label, c.state])).toEqual([['STOCK', 'KL WAREHOUSE', 'allocated']]);
    const posted = await resolveDoSourceChains(fakeSb(t), C2, t.delivery_order_items.filter((l) => l.delivery_order_id === 'do-23') as never[], null);
    expect(posted.get('dl-bed')?.map((c) => c.state)).toEqual(['shipped']);
  });

  test('a READY projection chip becomes the same chain the screens draw, one per document that placed the lot', () => {
    expect(readyChipToChains({ po: null, qty: 1, kind: 'consignment', doc: '2990-PCR-2612-004' })[0]?.origin)
      .toEqual({ kind: 'CONSIGNMENT', docNo: '2990-PCR-2612-004', docId: null, label: null });
    expect(readyChipToChains({ po: null, qty: 2, kind: 'stock', warehouse: 'KL WAREHOUSE', placed: [
      { type: 'STOCK_TRANSFER', docNo: '2990-ST-2612-009', docId: 'st-9', qty: 1 },
      { type: 'GRN', docNo: '2990-GRN-2612-007', docId: 'grn-7', qty: 1 },
    ] })).toEqual([
      { origin: { kind: 'STOCK', docNo: null, docId: null, label: 'KL WAREHOUSE' }, grn: null, via: [{ kind: 'STOCK_TRANSFER', docNo: '2990-ST-2612-009', docId: 'st-9' }], qty: 1, state: 'allocated' },
      { origin: { kind: 'STOCK', docNo: null, docId: null, label: 'KL WAREHOUSE' }, grn: { docNo: '2990-GRN-2612-007', docId: 'grn-7' }, via: [], qty: 1, state: 'allocated' },
    ]);
  });

  test('a draw from another company lot is not read', async () => {
    const t = setup();
    for (const l of t.inventory_lots) l.company_id = 1;
    const out = await resolveSoLineSourceChains(fakeSb(t), C2, [{ id: 'so-bed', allocated_batch_no: null, qty: 1, remaining_qty: 0 }]);
    expect(out.get('so-bed') ?? []).toEqual([]);
  });
});
