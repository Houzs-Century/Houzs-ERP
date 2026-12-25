import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../vendor/scm/lib/sales-order-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/sales-order-queries')>()),
  useMfgSalesOrderDetail: () => ({ data: undefined }),
  useSoLineCoverage: () => ({ data: undefined }),
}));
vi.mock('../../hooks/useStaffLookup', () => ({
  useStaffLookup: () => ({ nameOf: (name: string | null | undefined) => name ?? '—' }),
}));

const { SalesOrderQuickView } = await import('./SalesOrderQuickView');
type Row = NonNullable<Parameters<typeof SalesOrderQuickView>[0]['row']>;

const row = (over: Partial<Row>): Row => ({
  doc_no: 'HC-SO-013478', so_date: '2026-09-04', status: 'DELIVERED',
  debtor_name: 'Ang', debtor_code: '300-C002', agent: 'Lucas', salesperson_id: null,
  ref: 'HC11513', customer_so_no: null,
  branding: 'BEDFRAME', first_item_branding: null, first_item_category: null,
  warehouse_name: 'SRW WAREHOUSE', sales_location: null,
  processing_date: '2026-10-12', customer_delivery_date: '2026-12-07', amended_delivery_date: '2026-10-24',
  payment_method: 'Bank Transfer', phone: null, email: null,
  address1: null, address2: null, city: null, postcode: null, customer_state: null,
  local_total_sen: 195000, ...over,
});

const mount = (r: Row) => render(
  <MemoryRouter>
    <SalesOrderQuickView docNo={r.doc_no} row={r} problem={null} onClose={() => undefined} onOpenFull={() => undefined} onEdit={() => undefined} onPrint={() => undefined} actions={null} />
  </MemoryRouter>,
);
const valueOf = (label: string): string => screen.getByText(label).parentElement?.textContent ?? '';

describe('SalesOrderQuickView delivery dates', () => {
  it('a scheduled order shows the customer date and the scheduled date apart (HC-SO-013478)', () => {
    mount(row({}));
    expect(valueOf('Customer date')).toContain('2026/12/07');
    expect(valueOf('Scheduled')).toContain('2026/10/24');
  });

  it('an order not scheduled yet shows the customer date and no scheduled date', () => {
    mount(row({ amended_delivery_date: null }));
    expect(valueOf('Customer date')).toContain('2026/12/07');
    expect(valueOf('Scheduled')).not.toContain('2026');
  });
});
