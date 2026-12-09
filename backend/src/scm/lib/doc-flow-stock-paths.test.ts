import { describe, expect, it } from 'vitest';
import {
  NO_SOURCE_LABEL,
  classifyLotOrigin,
  groupStockPaths,
  loadDoIdsFromGrnLots,
  stockPathSteps,
  type DocRefs,
  type RawStockPath,
} from './doc-flow-stock-paths';
import type { LotOrigin } from './stock-lot-origin';

const origin = (p: Partial<LotOrigin>): LotOrigin => ({ docType: null, docNo: null, batchNo: null, via: [], ...p });

const refs: DocRefs = {
  grn: new Map([['2990-GRN-2611-010', { id: 'g1', label: '2990-GRN-2611-010', status: 'POSTED', poNo: '2990-PO-2611-020' }]]),
  po: new Map([
    ['2990-PO-2611-020', { id: 'p1', label: '2990-PO-2611-020', status: 'RECEIVED' }],
    ['2990-PO-2610-118', { id: 'p2', label: '2990-PO-2610-118', status: 'RECEIVED' }],
  ]),
  pco: new Map([['2990-PCO-2611-002', { id: 'o1', label: '2990-PCO-2611-002', status: 'OPEN' }]]),
  pcr: new Map([['2990-PCR-2611-003', { id: 'r1', label: '2990-PCR-2611-003', status: 'POSTED', pcoNo: '2990-PCO-2611-002' }]]),
  sa: new Map([['2990-SA-2612-269', { id: 's1', label: '2990-SA-2612-269', status: null }]]),
  st: new Map([['2990-ST-2612-001', { id: 't1', label: '2990-ST-2612-001', status: 'POSTED' }]]),
};

describe('classifyLotOrigin', () => {
  it('a GRN lot names its GRN', () => {
    expect(classifyLotOrigin(origin({ docType: 'GRN', docNo: '2990-GRN-2611-010' }))).toMatchObject({ kind: 'grn', no: '2990-GRN-2611-010', sa: null });
  });
  it('an adjustment whose batch names a PO reads as that PO with the adjustment on the path', () => {
    expect(classifyLotOrigin(origin({ docType: 'ADJUSTMENT', docNo: '2990-SA-2612-269', batchNo: '2990-PO-2610-118' })))
      .toMatchObject({ kind: 'po', no: '2990-PO-2610-118', sa: '2990-SA-2612-269' });
  });
  it('any other adjustment is its own source', () => {
    expect(classifyLotOrigin(origin({ docType: 'ADJUSTMENT', docNo: '2990-SA-2612-269', batchNo: '2990-SA-2612-269' })))
      .toMatchObject({ kind: 'sa', no: '2990-SA-2612-269', sa: null });
  });
  it('a PC Receive, also when written as a transfer top-up, is a PC Receive', () => {
    expect(classifyLotOrigin(origin({ docType: 'PC_RECEIVE', docNo: '2990-PCR-2611-003' })).kind).toBe('pcr');
    expect(classifyLotOrigin(origin({ docType: 'STOCK_TRANSFER', docNo: '2990-PCR-2611-003' })).kind).toBe('pcr');
  });
  it('an opening lot, an unread lot and a transfer whose source is unknown have no source document', () => {
    expect(classifyLotOrigin(origin({ docType: 'OPENING', docNo: 'OPEN-1' })).kind).toBe('none');
    expect(classifyLotOrigin(undefined).kind).toBe('none');
    expect(classifyLotOrigin(origin({ docType: 'STOCK_TRANSFER', docNo: '2990-ST-2612-001' })).kind).toBe('none');
  });
});

describe('groupStockPaths', () => {
  it('sums one DO item per source path and keeps several sources apart', () => {
    const origins = new Map<string, LotOrigin>([
      ['L1', origin({ docType: 'GRN', docNo: '2990-GRN-2611-010', via: ['2990-ST-2612-001'] })],
      ['L2', origin({ docType: 'GRN', docNo: '2990-GRN-2611-010', via: ['2990-ST-2612-001'] })],
      ['L3', origin({ docType: 'ADJUSTMENT', docNo: '2990-SA-2612-269' })],
    ]);
    const out = groupStockPaths([
      { doId: 'D', lotId: 'L1', itemCode: 'SOFA XAMMAR 2A(RHF)', qty: -1 },
      { doId: 'D', lotId: 'L2', itemCode: 'SOFA XAMMAR 2A(RHF)', qty: 1 },
      { doId: 'D', lotId: 'L3', itemCode: 'SOFA XAMMAR L(LHF)', qty: 1 },
    ], origins);
    expect(out).toEqual([
      { doId: 'D', itemCode: 'SOFA XAMMAR 2A(RHF)', qty: 2, origin: { kind: 'grn', no: '2990-GRN-2611-010', docType: 'GRN' }, sa: null, via: ['2990-ST-2612-001'] },
      { doId: 'D', itemCode: 'SOFA XAMMAR L(LHF)', qty: 1, origin: { kind: 'sa', no: '2990-SA-2612-269', docType: 'ADJUSTMENT' }, sa: null, via: [] },
    ]);
  });
  it('a transfer whose source lot is unknown stays on the path behind "no source document"', () => {
    const out = groupStockPaths([{ doId: 'D', lotId: 'L', itemCode: 'X', qty: 1 }],
      new Map([['L', origin({ docType: 'STOCK_TRANSFER', docNo: '2990-ST-2611-003', via: ['2990-ST-2612-001'] })]]));
    expect(out[0]).toMatchObject({ origin: { kind: 'none', no: null }, via: ['2990-ST-2611-003', '2990-ST-2612-001'] });
  });
});

describe('stockPathSteps', () => {
  const raw = (p: Partial<RawStockPath>): RawStockPath => ({ doId: 'D', itemCode: 'X', qty: 1, origin: { kind: 'none', no: null, docType: null }, sa: null, via: [], ...p });
  it('GRN through a transfer reads PO, GRN, ST, each clickable', () => {
    expect(stockPathSteps(raw({ origin: { kind: 'grn', no: '2990-GRN-2611-010', docType: 'GRN' }, via: ['2990-ST-2612-001'] }), refs)).toEqual([
      { type: 'po', id: 'p1', label: '2990-PO-2611-020', status: 'RECEIVED' },
      { type: 'grn', id: 'g1', label: '2990-GRN-2611-010', status: 'POSTED' },
      { type: 'st', id: 't1', label: '2990-ST-2612-001', status: 'POSTED' },
    ]);
  });
  it('a PO-named adjustment reads PO, SA', () => {
    expect(stockPathSteps(raw({ origin: { kind: 'po', no: '2990-PO-2610-118', docType: 'ADJUSTMENT' }, sa: '2990-SA-2612-269' }), refs).map((s) => [s.type, s.id]))
      .toEqual([['po', 'p2'], ['sa', 's1']]);
  });
  it('a PC Receive names its PC Order', () => {
    expect(stockPathSteps(raw({ origin: { kind: 'pcr', no: '2990-PCR-2611-003', docType: 'PC_RECEIVE' } }), refs).map((s) => s.type)).toEqual(['pco', 'pcr']);
  });
  it('never invents a link: no source says so, an unread document keeps its number without an id', () => {
    expect(stockPathSteps(raw({}), refs)).toEqual([{ type: 'none', id: null, label: NO_SOURCE_LABEL, status: null }]);
    expect(stockPathSteps(raw({ origin: { kind: 'grn', no: '2990-GRN-9999-001', docType: 'GRN' } }), refs))
      .toEqual([{ type: 'grn', id: null, label: '2990-GRN-9999-001', status: null }]);
  });
});

type Row = Record<string, unknown>;
function fakeSb(tables: Record<string, Row[]>) {
  const calls: Array<{ table: string; company: unknown }> = [];
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let company: unknown;
    const q = {
      select: () => q,
      eq: (col: string, v: unknown) => { if (col === 'company_id') company = v; filters.push((r) => r[col] === v); return q; },
      in: (col: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[col])); return q; },
      order: () => q,
      range: () => { calls.push({ table, company }); return Promise.resolve({ data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null }); },
    };
    return q;
  };
  return { sb: { from }, calls };
}

describe('loadDoIdsFromGrnLots', () => {
  it('follows a GRN lot through a transfer to the DO that drew it, only on the same item, variant and batch, in one company', async () => {
    const lot = (id: string, type: string, doc: string, p: Row = {}) =>
      ({ id, company_id: 2, item_code: 'SOFA', variant_key: 'c=grey', batch_no: '2990-PO-2611-020', source_doc_type: type, source_doc_id: doc, ...p });
    const { sb, calls } = fakeSb({
      inventory_lots: [
        lot('g', 'GRN', 'GRN1'),
        lot('t', 'STOCK_TRANSFER', 'ST1'),
        lot('t-other', 'STOCK_TRANSFER', 'ST1', { item_code: 'CHAIR' }),
        lot('foreign', 'GRN', 'GRN1', { company_id: 1 }),
      ],
      inventory_lot_consumptions: [
        { id: 'c1', company_id: 2, lot_id: 'g', source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'ST1' },
        { id: 'c2', company_id: 1, lot_id: 't', source_doc_type: 'DO', source_doc_id: 'DO-B' },
        { id: 'c3', company_id: 2, lot_id: 't-other', source_doc_type: 'DO', source_doc_id: 'DO-WRONG' },
        { id: 'c4', company_id: 1, lot_id: 'foreign', source_doc_type: 'DO', source_doc_id: 'DO-FOREIGN' },
      ],
    });
    expect(await loadDoIdsFromGrnLots(sb, 2, ['GRN1'])).toEqual(['DO-B']);
    expect(calls.filter((c) => c.table !== 'inventory_lot_consumptions').every((c) => c.company === 2)).toBe(true);
  });
});
