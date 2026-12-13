// Owner 2026-12-02: every DO / SO line shows where its goods came from — a PO is
// only one source. These pin the chips (desktop and phone) and the one rule
// (lib/sourceChain.ts) both read.
import { describe, expect, test } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SourceChainChips } from './SourceChainChips';
import { SoSourceChips } from './SoSourceChips';
import { DocumentLinesExpansion } from './DocumentLinesExpansion';
import { SourcePosRowMobile } from '../mobile/source-chips';
import { chainText, displayChains, soLineChains, type SourceChain } from '../lib/sourceChain';

const poChain: SourceChain = {
  origin: { kind: 'PO', docNo: 'HC-PO-2607-018', docId: 'po-1', label: null },
  grn: { docNo: 'HC-GRN-2607-004', docId: 'grn-1' },
  via: [{ kind: 'STOCK_TRANSFER', docNo: 'HC-ST-2612-004', docId: 'st-1' }],
  qty: 2, state: 'shipped',
};
const adjChain: SourceChain = {
  origin: { kind: 'ADJUSTMENT', docNo: 'HC-SA-2612-003', docId: 'sa-1', label: null },
  grn: null, via: [], qty: 1, state: 'shipped',
};

describe('displayChains', () => {
  test('a PO chip the surface decided gains its GRN and transfer; a no-PO source shows its number', () => {
    const out = displayChains(['HC-PO-2607-018'], [poChain, adjChain]);
    expect(out.map(chainText)).toEqual([
      'HC-PO-2607-018 (HC-GRN-2607-004) via HC-ST-2612-004',
      'HC-SA-2612-003',
    ]);
  });

  test('a PO chain the PO trace did not name is not shown beside the trace', () => {
    expect(displayChains(['HC-PO-OTHER'], [poChain]).map(chainText)).toEqual(['HC-PO-OTHER']);
  });

  test('with no PO chips, the chains show as they are', () => {
    expect(displayChains([], [poChain]).map(chainText)).toEqual(['HC-PO-2607-018 (HC-GRN-2607-004) via HC-ST-2612-004']);
  });

  test('soLineChains: a bound line adds only no-PO sources; an allocated batch hides once READY is projected', () => {
    const allocated: SourceChain = { ...adjChain, state: 'allocated' };
    expect(soLineChains([poChain, adjChain], { bound: true, fullyShipped: false, readyCount: 0 })).toEqual([adjChain]);
    expect(soLineChains([allocated], { bound: false, fullyShipped: false, readyCount: 0 })).toEqual([allocated]);
    expect(soLineChains([allocated], { bound: false, fullyShipped: false, readyCount: 1 })).toEqual([]);
  });
});

describe('SourceChainChips (desktop)', () => {
  test('each chip links to its document; transfers read "via"', () => {
    render(<MemoryRouter><SourceChainChips pos={['HC-PO-2607-018']} chains={[poChain]} /></MemoryRouter>);
    expect(screen.getByText('HC-PO-2607-018').closest('a')?.getAttribute('href')).toBe('/scm/purchase-orders/po-1');
    expect(screen.getByText('HC-GRN-2607-004').closest('a')?.getAttribute('href')).toBe('/scm/grns/grn-1');
    expect(screen.getByText('HC-ST-2612-004').closest('a')?.getAttribute('href')).toBe('/scm/stock-transfers/st-1');
    expect(screen.getByText('via')).toBeTruthy();
  });

  test('adjustment stock names the adjustment, linked, instead of "STOCK ADJ"', () => {
    render(<MemoryRouter><DocumentLinesExpansion isLoading={false} coverage="ready" showSourcePo lines={[{
      itemGroup: 'bedframe', code: 'BED-1', description: null, description2: null, variants: null, qty: 1, amountSen: 0,
      sourcePos: [], sourceAdj: true, sourceChains: [adjChain],
    }]} /></MemoryRouter>);
    expect(screen.getByText('HC-SA-2612-003').closest('a')?.getAttribute('href')).toBe('/scm/stock-adjustments/sa-1');
    expect(screen.queryByText('STOCK ADJ')).toBeNull();
  });

  test('outside a router a chip is plain text, never a crash', () => {
    render(<SourceChainChips pos={[]} chains={[adjChain]} />);
    expect(screen.getByText('HC-SA-2612-003').tagName).toBe('SPAN');
  });
});

describe('SoSourceChips', () => {
  test('a shipped SO line shows the chain; READY adjustment stock names its document', () => {
    render(<MemoryRouter><SoSourceChips coverage="ready" line={{
      shipped_source_pos: ['HC-PO-2607-018'], source_chains: [poChain],
      ready_source_pos: [{ po: null, qty: 1, kind: 'adjustment', doc: 'HC-STK-2612-001' }],
      delivered_qty: 2, remaining_qty: 1,
    }} /></MemoryRouter>);
    expect(screen.getByText('HC-ST-2612-004')).toBeTruthy();
    expect(screen.getByText('HC-STK-2612-001')).toBeTruthy();
    expect(screen.queryByText('STOCK ADJ')).toBeNull();
  });

  test('an SO line on its own bound PO keeps it and adds the adjustment it shipped', () => {
    render(<MemoryRouter><SoSourceChips coverage="ready" line={{
      bound_source_pos: ['HC-PO-2612-100'], shipped_source_adj: true, source_chains: [adjChain],
    }} /></MemoryRouter>);
    expect(screen.getByText('HC-PO-2612-100')).toBeTruthy();
    expect(screen.getByText('HC-SA-2612-003')).toBeTruthy();
    expect(screen.queryByText('STOCK ADJ')).toBeNull();
  });
});

describe('SourcePosRowMobile (phone twin)', () => {
  test('shows the same chain; a chip opens its document through the phone nav', () => {
    const opened: unknown[] = [];
    render(<SourcePosRowMobile pos={['HC-PO-2607-018']} adj chains={[poChain, adjChain]}
      nav={{ can: () => true, open: (n) => opened.push(n) }} />);
    screen.getByText('HC-ST-2612-004').click();
    expect(opened).toEqual([{ kind: 'module', moduleKey: 'stock-transfers', id: 'st-1' }]);
    expect(screen.getByText('HC-SA-2612-003')).toBeTruthy();
    expect(screen.queryByText('STOCK ADJ')).toBeNull();
  });

  test('an adjustment chip opens the adjustment on the phone too, not plain text', () => {
    const opened: unknown[] = [];
    render(<SourcePosRowMobile pos={[]} chains={[adjChain]} nav={{ can: () => true, open: (n) => opened.push(n) }} />);
    screen.getByText('HC-SA-2612-003').click();
    expect(opened).toEqual([{ kind: 'module', moduleKey: 'stock-adjustments', id: 'sa-1' }]);
  });
});
