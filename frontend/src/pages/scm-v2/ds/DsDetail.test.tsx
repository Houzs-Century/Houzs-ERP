import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { DsTag, DsTagDetail } from '../../../vendor/scm/lib/dead-stock-queries';

const LATE_UTC = '2026-12-15T17:30:00Z';

const tag: DsTag = {
  id: 't1', dsNo: 'HC-DS417', itemCode: 'X-1', variantKey: '', productName: 'Piece', category: null,
  status: 'FREE', statusNote: null, warehouseId: 'w1', warehouseCode: 'SRW', warehouseName: null,
  rackId: null, rackLabel: null, onHand: 1, unitCostSen: 35500,
  sourceBatchNo: 'HC-PO-2611-072', sourceDocType: 'ST', sourceDocId: 's1', sourceDocNo: 'HC-ST-2612-017',
  soDocNo: null, soItemId: null, matchedBy: null, doNo: null, doId: null,
  printedAt: LATE_UTC, printCount: 1, createdAt: LATE_UTC, voidReason: null,
  condition: 'GOOD', returnPo: null, returnBlock: null, setSeq: 1, setSize: 1, setCodes: [],
  bulk: false, qty: 1, matchedQty: 0, freeQty: 1, dsFirst: true,
};

const detail: DsTagDetail = {
  tag, set: [tag], productMasterName: null,
  history: [{ at: LATE_UTC, type: 'IN', qty: 1, warehouseCode: 'SRW', docType: null, docNo: 'HC-ST-2612-017', docId: null, unitCostSen: 35500 }],
};

vi.mock('../../../vendor/scm/lib/dead-stock-queries', async (orig) => ({
  ...(await orig<object>()),
  useDsTag: () => ({ isLoading: false, error: null, data: detail }),
}));
vi.mock('../../../vendor/scm/lib/entity-audit-queries', () => ({
  useEntityAuditLog: () => ({ data: [{ id: 'a1', created_at: LATE_UTC, action: 'UPDATE', note: 'Value changed', field_changes: [], actor_name_snapshot: 'Tester' }] }),
}));
vi.mock('../../../vendor/scm/lib/ds-print', () => ({ useDsPrint: () => ({ busy: false, print: vi.fn() }) }));
vi.mock('./DsActions', () => {
  const None = () => null;
  return { AllocateButton: None, ChangeRackButton: None, ConditionSelect: None, EditValueButton: None, ReturnToSupplierButton: None, WriteOffButton: None };
});

const { DsDetailBody } = await import('./DsDetail');

describe('DS number page dates', () => {
  it('shows a late-evening UTC time as the next Malaysia day', () => {
    render(<MemoryRouter><DsDetailBody dsNo="HC-DS417" big={false} /></MemoryRouter>);
    expect(screen.getByText('Printed 1x, last 2026/12/16')).toBeTruthy();
    expect(screen.getAllByText('2026/12/16')).toHaveLength(3);
    expect(screen.queryByText(/2026[-/]12[-/]15/)).toBeNull();
  });
});
