import { describe, expect, it } from 'vitest';
import { stockPathRows } from './stock-path-view';
import type { FlowStockPath } from './flow-queries';

const paths: FlowStockPath[] = [
  {
    doId: 'd18', doLabel: '2990-DO-2612-018', itemCode: 'SOFA XAMMAR 2A(RHF)', qty: 1,
    steps: [
      { type: 'po', id: 'p20', label: '2990-PO-2611-020', status: 'RECEIVED' },
      { type: 'grn', id: 'g10', label: '2990-GRN-2611-010', status: 'POSTED' },
      { type: 'st', id: 'st1', label: '2990-ST-2612-001', status: 'POSTED' },
    ],
  },
  { doId: 'd18', doLabel: '2990-DO-2612-018', itemCode: 'SOFA XAMMAR L(LHF)', qty: 1, steps: [{ type: 'none', id: null, label: 'Opening stock / no source document', status: null }] },
  { doId: 'd19', doLabel: '2990-DO-2612-019', itemCode: 'X', qty: 2, steps: [{ type: 'sa', id: 'sa1', label: '2990-SA-2612-269', status: null }] },
];

describe('stockPathRows', () => {
  it('links each step to its own document page, origin first', () => {
    const [row] = stockPathRows(paths, 'd18');
    expect(row!.steps.map((s) => [s.title, s.route])).toEqual([
      ['PO', '/scm/purchase-orders/p20'],
      ['GRN', '/scm/grns/g10'],
      ['Stock Transfer', '/scm/stock-transfers/st1'],
    ]);
  });
  it('a DO map shows only its own DO; no source is shown and never linked', () => {
    const rows = stockPathRows(paths, 'd18');
    expect(rows).toHaveLength(2);
    expect(rows[1]!.steps[0]).toMatchObject({ title: 'No source', route: null, label: 'Opening stock / no source document' });
  });
  it('an order map shows every DO, and an empty answer is empty', () => {
    expect(stockPathRows(paths, null).map((r) => r.doLabel)).toEqual(['2990-DO-2612-018', '2990-DO-2612-018', '2990-DO-2612-019']);
    expect(stockPathRows(undefined, null)).toEqual([]);
  });
});
