import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { SoSourceChips } from '../components/SoSourceChips';
import type { CoverageState } from '../components/coverage-state';
import { SourcePosRowMobile } from '../mobile/source-chips';
import { boundPoNotUsed, deliveredSource, placeChipText, readyChipText, type ReadySourceChip } from './soLineSource';
import type { SourceChain } from './sourceChain';

const bedframe = {
  item_group: 'BEDFRAME',
  stock_status: 'READY',
  stock_state: 'stock' as const,
  delivered_qty: 0,
  remaining_qty: 1,
  bound_source_pos: ['2990-PO-2612-022'],
  bound_source_po_etas: { '2990-PO-2612-022': '2026-12-01' },
  ready_source_pos: [{ po: null, qty: 1, kind: 'consignment', doc: '2990-PCR-2612-004' }] as ReadySourceChip[],
};
const mattress = {
  ...bedframe,
  item_group: 'MATTRESS',
  bound_source_pos: ['2990-PO-2612-034'],
  bound_source_po_etas: { '2990-PO-2612-034': '2026-12-12' },
  ready_source_pos: [{ po: null, qty: 1, kind: 'stock', warehouse: 'KL WAREHOUSE' }] as ReadySourceChip[],
};
const LOADED: CoverageState = 'ready';

describe('SO line Source: where the goods are, and a PO that no longer supplies the line', () => {
  test('chip text', () => {
    expect(placeChipText(bedframe.ready_source_pos[0]!)).toBe('2990-PCR-2612-004 · Consignment');
    expect(placeChipText(mattress.ready_source_pos[0]!)).toBe('Stock · KL WAREHOUSE');
    expect(readyChipText({ po: 'PO-1', qty: 1, kind: 'po' })).toBe('PO-1');
  });

  test('a bound PO is "not used" only when the READY line draws other goods', () => {
    expect(boundPoNotUsed(bedframe)).toBe(true);
    expect(boundPoNotUsed({ ...bedframe, ready_source_pos: [{ po: '2990-PO-2612-022', qty: 1, kind: 'po' }] })).toBe(false);
    expect(boundPoNotUsed({ ...bedframe, stock_status: 'PENDING', stock_state: 'po' })).toBe(false);
    expect(boundPoNotUsed({ ...bedframe, ready_source_pos: [] })).toBe(false);
    expect(boundPoNotUsed({ ...bedframe, delivered_qty: 1, remaining_qty: 0 })).toBe(false);
  });

  test('desktop, SO-2612-005 shape: consignment and KL stock, each PO "Bought for, not used"', () => {
    const { container, unmount } = render(<SoSourceChips line={bedframe} coverage={LOADED} />);
    expect(screen.getByTestId('so-source-place').textContent).toBe('2990-PCR-2612-004 · Consignment');
    expect(screen.getByTestId('so-source-bought-not-used').textContent).toBe('2990-PO-2612-022Bought for, not used');
    expect(container.textContent).not.toContain('ETA');
    unmount();
    render(<SoSourceChips line={mattress} coverage={LOADED} />);
    expect(screen.getByTestId('so-source-place').textContent).toBe('Stock · KL WAREHOUSE');
    expect(screen.getByTestId('so-source-bought-not-used').textContent).toContain('2990-PO-2612-034');
  });

  test('desktop: a PENDING line covered by its own PO keeps the PO with its ETA', () => {
    const { container } = render(<SoSourceChips line={{ ...bedframe, stock_status: 'PENDING', stock_state: 'po', ready_source_pos: [] }} coverage={LOADED} />);
    expect(screen.queryByTestId('so-source-bought-not-used')).toBeNull();
    expect(container.textContent).toContain('2990-PO-2612-022');
    expect(container.textContent).toContain('ETA');
  });

  test('phone, same shape: the same words', () => {
    render(
      <SourcePosRowMobile
        pos={bedframe.bound_source_pos}
        etas={{ '2990-PO-2612-022': '01/12/2026' }}
        ready={bedframe.ready_source_pos}
        boughtNotUsed
        label="Source"
      />,
    );
    expect(screen.getByTestId('so-source-place').textContent).toBe('2990-PCR-2612-004 · Consignment');
    expect(screen.getByTestId('so-source-bought-not-used').textContent).toBe('2990-PO-2612-022 · Bought for, not used');
  });
});

describe('SO line Source after delivery: what 2990-DO-2612-023 actually took', () => {
  const consignment: SourceChain = {
    origin: { kind: 'CONSIGNMENT', docNo: '2990-PCR-2612-004', docId: 'pcr-4', label: null },
    grn: null, via: [{ kind: 'STOCK_TRANSFER', docNo: '2990-ST-2612-005', docId: 'st-5' }], qty: 1, state: 'shipped',
  };
  const klStock: SourceChain = {
    origin: { kind: 'STOCK', docNo: null, docId: null, label: 'KL WAREHOUSE' },
    grn: { docNo: '2990-GRN-2612-021', docId: 'grn-21' }, via: [{ kind: 'STOCK_TRANSFER', docNo: '2990-ST-2612-004', docId: 'st-4' }], qty: 1, state: 'shipped',
  };
  const deliveredBed = { ...bedframe, stock_status: 'PENDING', stock_state: null, ready_source_pos: [], delivered_qty: 1, remaining_qty: 0, source_chains: [consignment] };
  const deliveredMatt = { ...mattress, stock_status: 'PENDING', stock_state: null, ready_source_pos: [], delivered_qty: 1, remaining_qty: 0, source_chains: [klStock] };

  test('the rule: shipped chains, and each bound PO none of them came from', () => {
    expect(deliveredSource(deliveredBed)).toEqual({ chains: [consignment], notUsedPos: ['2990-PO-2612-022'] });
    expect(deliveredSource({ ...deliveredBed, remaining_qty: 1 })).toBeNull();
    expect(deliveredSource({ ...deliveredBed, source_chains: [] })).toBeNull();
    const fromOwnPo: SourceChain = { ...consignment, origin: { kind: 'PO', docNo: '2990-PO-2612-022', docId: 'po-22', label: null } };
    expect(deliveredSource({ ...deliveredBed, source_chains: [fromOwnPo] })?.notUsedPos).toEqual([]);
  });

  test('desktop: no ETA, the PC Receive and KL stock, each PO "Bought for, not used"', () => {
    const { container, unmount } = render(<SoSourceChips line={deliveredBed} coverage={LOADED} />);
    expect(container.textContent).toContain('2990-PCR-2612-004 · Consignment');
    expect(container.textContent).toContain('2990-ST-2612-005');
    expect(screen.getByTestId('so-source-bought-not-used').textContent).toBe('2990-PO-2612-022Bought for, not used');
    expect(container.textContent).not.toContain('ETA');
    unmount();
    const m = render(<SoSourceChips line={deliveredMatt} coverage={LOADED} />);
    expect(m.container.textContent).toContain('Stock · KL WAREHOUSE');
    expect(m.container.textContent).toContain('2990-GRN-2612-021');
    expect(screen.getByTestId('so-source-bought-not-used').textContent).toContain('2990-PO-2612-034');
  });

  test('phone: the same words from the same rule', () => {
    const d = deliveredSource(deliveredBed)!;
    const { container } = render(<SourcePosRowMobile pos={d.notUsedPos} etas={{}} boughtNotUsed chains={d.chains} label="Source" />);
    expect(container.textContent).toContain('2990-PCR-2612-004 · Consignment');
    expect(screen.getByTestId('so-source-bought-not-used').textContent).toBe('2990-PO-2612-022 · Bought for, not used');
    expect(container.textContent).not.toContain('ETA');
  });
});
