import { describe, expect, it } from 'vitest';
import { groupSofaSets, assignGroups, exportMatrix, rowQty, rackChangePlan, shownCatTabs } from './DeadExtraStock';
import { groupByDsNo } from '../../../mobile/MobileDeadStock';
import { primaryWhy, whyShort, whyTooltip } from '../../../vendor/scm/lib/dead-stock-why-label';
import { fillVariantLines } from './FillVariantDialog';
import { compactVariant, variantRowsFor } from '../../../vendor/scm/lib/ds-variant-rows';
import { isDsBatch, pieceNumberLabel, type DeadPiece, type DsTag } from '../../../vendor/scm/lib/dead-stock-queries';

const piece = (over: Partial<DeadPiece>): DeadPiece => ({
  key: 'k', warehouseId: 'W1', warehouseCode: 'BALAKONG', itemCode: 'CODY-(Q)', variantKey: '', productName: 'Cody', category: 'BEDFRAME',
  batchNo: 'HC-PO-1', qty: 1, unitCostSen: 45000, receivedAt: null, idleDays: 120, racks: ['L8.2'], consignment: false, acOpening: false, noVariant: false, dsFirst: true,
  why: [], firstSeen: null, wanted: [], ...over,
});

describe('Dead & Extra Stock', () => {
  it('keeps every category tab while loading, then hides empty ones except the open tab', () => {
    const tabs = [{ value: 'sofa', n: 0 }, { value: 'bedframe', n: 0 }, { value: 'mattress', n: 3 }];
    expect(shownCatTabs(tabs, 'bedframe', true).map((t) => t.value)).toEqual(['sofa', 'bedframe', 'mattress']);
    expect(shownCatTabs(tabs, 'bedframe', false).map((t) => t.value)).toEqual(['bedframe', 'mattress']);
  });

  it('numbers ticked pieces with one same-warehouse transfer per warehouse', () => {
    const g = assignGroups([piece({ key: 'a' }), piece({ key: 'b', warehouseId: 'W2' }), piece({ key: 'c', qty: 2 })], (k) => (k === 'a' ? 'rack-1' : null));
    expect(g.map((x) => x.warehouseId)).toEqual(['W1', 'W2']);
    expect(g[0]!.items).toHaveLength(2);
    expect(g[0]!.items[0]).toMatchObject({ giveDs: true, batchNo: 'HC-PO-1', rackId: 'rack-1', qty: 1 });
  });

  it('Change rack takes ticked pieces with no DS number too: they get one in the same save, costless ones are left out', () => {
    const tag = { dsNo: 'HC-DS001', setSeq: 1, warehouseId: 'W1', warehouseCode: 'BALAKONG', onHand: 1 } as unknown as DsTag;
    const shipped = { dsNo: 'HC-DS002', setSeq: 1, warehouseId: 'W1', warehouseCode: 'BALAKONG', onHand: 0 } as unknown as DsTag;
    const plan = rackChangePlan([tag, shipped], [piece({ key: 'a' }), piece({ key: 'b', warehouseId: 'W2', warehouseCode: 'PENANG' }), piece({ key: 'c', unitCostSen: 0 })]);
    expect(plan.count).toBe(3);
    expect(plan.noCost).toBe(1);
    expect(plan.warehouses.map((w) => [w.warehouseCode, w.dsNos, w.pieces.map((p) => p.key)])).toEqual([['BALAKONG', ['HC-DS001'], ['a']], ['PENANG', [], ['b']]]);
    expect(rackChangePlan([], []).count).toBe(0);
  });

  it('exports the rows on screen with values in ringgit', () => {
    const tag = {
      dsNo: 'HC-DS001', sourceBatchNo: 'HC-PO-1', itemCode: 'CODY-(Q)', productName: 'Cody', category: 'BEDFRAME', variantKey: '', warehouseCode: 'BALAKONG',
      rackLabel: 'L8.2', onHand: 1, unitCostSen: 45000, status: 'FREE', condition: 'MINOR_DEFECT', soDocNo: null, doNo: null,
    } as unknown as DsTag;
    const m = exportMatrix([{ kind: 'piece', p: piece({ qty: 2 }) }, { kind: 'ds', t: tag }], () => 'Unknown');
    expect(m.header).toHaveLength(m.formats.length);
    expect(m.body[0]![9]).toBe(900);
    expect(m.body[1]![0]).toBe('HC-DS001');
    expect(m.body[1]![11]).toBe('Minor defect');
  });

  it('prints the variant axes on the sticker in a fixed order', () => {
    expect(variantRowsFor('SOFA', 'fabriccode=pc151-02|seatheight=24|legheight=4', 'X')).toEqual([['Colour/Fabric', 'PC151-02'], ['Seat height', '24"'], ['Leg height', '4"'], ['Special', '-']]);
    expect(variantRowsFor('BEDFRAME', '', 'CODY-(Q)').map(([, v]) => v)).toEqual(['-', '-', '-', '-', '-', '-']);
    expect(variantRowsFor('MATTRESS', '', 'DREAM-(K)')).toEqual([['Size', 'K']]);
    expect(compactVariant('fabriccode=modenza-07|seatheight=32|special=a,b')).toBe('MODENZA-07 · 32" · +specials');
  });

  it('knows a DS batch from a PO batch', () => {
    expect(isDsBatch('2990-DS014')).toBe(true);
    expect(isDsBatch('2990-PO-2610-050')).toBe(false);
  });
  it('labels a piece with no batch from AutoCount opening stock as AC opening', () => {
    expect(pieceNumberLabel({ batchNo: null, acOpening: true })).toBe('AC opening');
    expect(pieceNumberLabel({ batchNo: null, acOpening: false })).toBe('No batch');
    expect(pieceNumberLabel({ batchNo: 'HC-PO-1', acOpening: true })).toBe('HC-PO-1');
  });

  it('shows one primary reason; AutoCount opening behind it becomes a note', () => {
    const why = [{ cause: 'SO cancelled', docs: [{ type: 'SO' as const, no: 'HC-SO-1', id: null }] }, { cause: 'Opening stock from AutoCount (before the ERP)', docs: [] }];
    expect(primaryWhy(why).primary?.cause).toBe('SO cancelled');
    expect(primaryWhy(why).notes).toEqual(['entered at AutoCount opening']);
    expect(whyTooltip(why)).toBe('SO cancelled: HC-SO-1\nNote: entered at AutoCount opening');
    expect(whyShort('Opening stock from AutoCount (before the ERP)')).toBe('AutoCount opening');
  });

  it('re-keys a blank variant with one out line and one in line at the same cost', () => {
    const lines = fillVariantLines(piece({ category: 'SOFA', batchNo: 'HC-PO-9', qty: 3, unitCostSen: 12300 }), { qty: 2, variants: { fabricCode: 'X' }, rackId: 'r1', giveDs: true });
    expect(lines.map((l) => l.qty)).toEqual([-2, 2]);
    expect(lines[0]).toMatchObject({ batchNo: 'HC-PO-9', rackId: null });
    expect(lines[1]).toMatchObject({ itemGroup: 'sofa', variants: { fabricCode: 'X' }, unitCostSen: 12300, rackId: 'r1', giveDs: true, batchNo: undefined });
  });

  it('merges the compartments of one sofa set into one row, like Procurement Overview', () => {
    const a = piece({ key: 'a', category: 'SOFA', itemCode: '8069-2A(RHF)', batchNo: 'HC-PO-9', unitCostSen: 300000 });
    const b = piece({ key: 'b', category: 'SOFA', itemCode: '8069-1B(LHF)', batchNo: 'HC-PO-9', unitCostSen: 290000 });
    const c = piece({ key: 'c', category: 'BEDFRAME' });
    const rows = groupSofaSets([{ kind: 'piece', p: a }, { kind: 'piece', p: b }, { kind: 'piece', p: c }]);
    expect(rows).toHaveLength(2);
    const set = rows[0]!;
    expect(set.kind).toBe('set');
    if (set.kind === 'set') {
      expect(set.itemCode).toBe('8069-2A(RHF)+1B(LHF)');
      expect(set.label).toBe('HC-PO-9 · 8069 · 2 pcs · RM 5,900.00');
    }
  });
  it('counts a pile of duplicate compartments as whole sets, not one set', () => {
    const codes = ['5535-2A(RHF)', '5535-2A(RHF)', '5535-1A(LHF)', '5535-1A(LHF)', '5535-CNR', '5535-CNR'];
    const rows = groupSofaSets(codes.map((itemCode, i) => ({ kind: 'piece' as const, p: piece({ key: `k${i}`, category: 'SOFA', itemCode, batchNo: 'HC-PO-009712' }) })));
    expect(rows).toHaveLength(1);
    expect(rowQty(rows[0]!)).toBe(2);
  });
  it('shows a numbered sofa set as one card on the phone', () => {
    const tag = (dsNo: string, setSeq: number) => ({ dsNo, setSeq } as DsTag);
    const sets = groupByDsNo([tag('HC-DS440', 2), tag('HC-DS439', 1), tag('HC-DS440', 1), tag('HC-DS439', 2)]);
    expect(sets.map((g) => g.map((t) => `${t.dsNo}/${t.setSeq}`))).toEqual([['HC-DS440/1', 'HC-DS440/2'], ['HC-DS439/1', 'HC-DS439/2']]);
  });
});
