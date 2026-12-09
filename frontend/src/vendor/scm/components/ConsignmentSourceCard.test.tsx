import { fireEvent, render, screen } from '@testing-library/react';
import { convertToLink } from '../../../lib/convertScope';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, test, vi } from 'vitest';

const source = vi.hoisted(() => ({ lines: [] as unknown[] }));
const sold = vi.hoisted(() => ({ data: undefined as unknown }));
const convertMutate = vi.hoisted(() => vi.fn());
const assigned = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock('../lib/consignment-sold-queries', async (orig) => ({
  ...(await orig<typeof import('../lib/consignment-sold-queries')>()),
  useConsignmentSource: () => ({ data: { lines: source.lines } }),
  usePcDocSold: () => ({ data: sold.data, error: null }),
  useConvertSoldToPi: () => ({ mutate: convertMutate, isPending: false }),
  usePcReceiveAssigned: () => ({ data: { assigned: assigned.rows } }),
}));

import { ConsignmentSoldList, ConsignmentSourceCard } from './ConsignmentSourceCard';

const wrap = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('ConsignmentSourceCard', () => {
  test('renders nothing when no line shipped consignment stock', () => {
    source.lines = [];
    wrap(<ConsignmentSourceCard kind="do" id="do-1" />);
    expect(screen.queryByTestId('consignment-source-card')).toBeNull();
  });
  test('names the supplier, the PC Receive and the billing status', () => {
    source.lines = [{
      deliveryOrderId: 'do-1', doNumber: 'HC-DO-1', itemCode: 'BF', variantKey: '', qtyShipped: 2, qtyReturned: 0, qtySold: 2,
      supplierName: 'ACME', receiveId: 'r-1', receiveNumber: 'HC-PCR-2612-001', pcOrderId: 'o-1', pcOrderNo: 'HC-PCO-2612-001', status: 'TO_BILL',
    }];
    wrap(<ConsignmentSourceCard kind="so" id="HC-SO-1" />);
    const card = screen.getByTestId('consignment-source-card');
    expect(card.textContent).toContain('BF x2');
    expect(card.textContent).toContain('ACME · HC-PCR-2612-001 · HC-DO-1');
    expect(card.textContent).toContain('To bill');
  });
});

describe('ConsignmentSoldList (phone)', () => {
  test('lists per line counts and who each sold unit went to', () => {
    sold.data = {
      lines: [{ itemCode: 'BF', received: 5, sold: 2, returnedToSupplier: 1, withUs: 2, pcOrderItemId: 'x' }],
      soldTo: [{ key: 'k', itemCode: 'BF', qtySold: 2, status: 'INVOICED', soDocNo: 'HC-SO-1', doNumber: 'HC-DO-1', customerName: 'C', supplierInvoiceNo: 'HC-PI-1' }],
    };
    wrap(<ConsignmentSoldList kind="receive" id="r-1" />);
    const box = screen.getByTestId('consignment-sold-list');
    expect(box.textContent).toContain('received 5 · sold 2 · returned 1 · with us 2');
    expect(box.textContent).toContain('BF x2 · Supplier invoiced');
    expect(box.textContent).toContain('HC-SO-1 · HC-DO-1 · C · HC-PI-1');
  });
});

describe('Assigned to (phone)', () => {
  test('an unsold receive line names the sales order its goods are assigned to', () => {
    sold.data = { lines: [{ itemCode: 'REGAL-(K)', received: 1, sold: 0, returnedToSupplier: 0, withUs: 1, receiveItemId: 'pcr4-l1', pcOrderItemId: 'x' }], soldTo: [] };
    assigned.rows = [{ receiveItemId: 'pcr4-l1', soDocNo: '2990-SO-2612-005', soItemId: 's', qty: 1 }];
    wrap(<ConsignmentSoldList kind="receive" id="r-1" />);
    expect(screen.getByTestId('pcr-line-assigned').textContent).toBe('Assigned to 2990-SO-2612-005');
    assigned.rows = [];
  });
});

describe('Convert to Purchase Invoice (phone)', () => {
  test('offers the button only while a row is To bill, and sends those rows', () => {
    sold.data = {
      lines: [{ itemCode: 'BF', received: 5, sold: 3, returnedToSupplier: 0, withUs: 2, pcOrderItemId: 'x' }],
      soldTo: [
        { key: 'k1', itemCode: 'BF', qtySold: 2, status: 'TO_BILL', soDocNo: 'S', doNumber: 'D', customerName: 'C', supplierInvoiceNo: null },
        { key: 'k2', itemCode: 'BF', qtySold: 1, status: 'INVOICED', soDocNo: 'S', doNumber: 'D2', customerName: 'C', supplierInvoiceNo: 'HC-PI-1' },
      ],
    };
    wrap(<ConsignmentSoldList kind="order" id="o-1" />);
    fireEvent.click(screen.getByTestId('convert-sold-to-pi-mobile'));
    expect(convertMutate.mock.calls[0]?.[0]).toEqual(['k1']);
  });
  test('no button once everything is billed', () => {
    sold.data = { lines: [{ itemCode: 'BF', received: 1, sold: 1, returnedToSupplier: 0, withUs: 0, pcOrderItemId: 'x' }], soldTo: [{ key: 'k2', itemCode: 'BF', qtySold: 1, status: 'INVOICED', soDocNo: null, doNumber: 'D', customerName: null, supplierInvoiceNo: 'HC-PI-1' }] };
    wrap(<ConsignmentSoldList kind="order" id="o-1" />);
    expect(screen.queryByTestId('convert-sold-to-pi-mobile')).toBeNull();
  });
});

describe('Transfer to Purchase Invoice on a PC Receive (phone, same picker as desktop)', () => {
  test('offered while a line has sold units to bill; opens the picker scoped to this receive', () => {
    sold.data = { lines: [{ itemCode: 'BF', received: 2, sold: 1, returnedToSupplier: 0, withUs: 1, billed: 0, toBill: 1, billable: 2, receiveItemId: 'ri-1', pcOrderItemId: 'x' }], soldTo: [] };
    render(
      <MemoryRouter initialEntries={['/r']}>
        <Routes>
          <Route path="/r" element={<ConsignmentSoldList kind="receive" id="r-1" />} />
          <Route path="/scm/purchase-invoices/from-pc-receive" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('pcr-transfer-to-pi-mobile'));
    expect(screen.getByTestId('probe').textContent).toBe(convertToLink('pcrToPi', ['r-1']));
  });
  test('no Transfer to PI button when every line reads To Bill 0', () => {
    sold.data = { lines: [{ itemCode: 'BF', received: 1, sold: 1, returnedToSupplier: 0, withUs: 0, billed: 1, toBill: 0, billable: 0, pcOrderItemId: 'x' }], soldTo: [] };
    wrap(<ConsignmentSoldList kind="receive" id="r-1" />);
    expect(screen.queryByTestId('pcr-transfer-to-pi-mobile')).toBeNull();
  });
});

function LocationProbe() {
  const l = useLocation();
  return <span data-testid="probe">{`${l.pathname}${l.search}`}</span>;
}
