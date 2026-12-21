/* The Sales report's side panel (owner 2026-12-17): dragged wider or narrower at its left edge and kept that way, the
   item code always on its line however narrow (2990-SO-2612-027 showed only the variant), and each line's own remark
   under the variant, here and in the Sales Orders list's quick view. */

import { act, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { FairDetailResponse } from '../../vendor/scm/lib/fair-report-queries';
import { DrawerLineItem } from './QuickViewDrawerParts';
import { SALES_DRAWER_WIDTH_KEY, SalesReportDrawer, useSalesDrawerWidth } from './SalesReportDrawer';

const line = (over: Partial<FairDetailResponse['lines'][number]>): FairDetailResponse['lines'][number] => ({
  item_group: 'sofa', item_code: 'KABBIN-1A(LHF)', description: 'SOFA KABBIN 1A(LHF)', description2: 'BROWNIE-07 HOME-06 Forest / SEAT 28 / LEG 6"',
  variants: null, remark: null, qty: 1, unit_price_sen: 186_500, amount_sen: 186_500, unit_cost_sen: 90_000, line_cost_sen: 90_000, cancelled: false, ...over,
});
const detail = {
  so_no: '2990-SO-2612-095', order_form: null, so_date: '2026-12-10', branding: null, venue: null, salesperson: null, project: null, state: null,
  amount_sen: 485_500, selling_sen: 485_500, service_rev_sen: 0, total_so_cost_sen: 254_450, margin_pct: 47.6, balance_sen: 0, deposit_sen: 0,
  paid_total_sen: 485_500, below_deposit: false, payment_methods: [], deposit_by_tender: {}, payments: [],
  cost_by_category: { mattress_sofa_cost_sen: 90_000, bedframe_cost_sen: 0, accessories_cost_sen: 0, others_cost_sen: 164_450, service_cost_sen: 0 },
  lines: [
    line({}),
    line({ item_group: 'dining', item_code: 'DINING TABLE TOP', description: 'DINING TABLE TOP', description2: null, remark: 'DT-3011 (5ft)', amount_sen: 299_000 }),
    line({ item_group: 'dining', item_code: 'DINING CHAIR', description: 'DINING CHAIR', description2: null, remark: '  ', amount_sen: 0 }),
  ],
  linkage: { so_no: '2990-SO-2612-095', do_nos: [], invoice_nos: [] },
  meta: { access_tier: 'management' },
} as unknown as FairDetailResponse;

const mouseEventNamedAsPointer = (target: EventTarget, type: string, clientX: number) =>
  act(() => { target.dispatchEvent(new MouseEvent(type, { clientX, bubbles: true, cancelable: true })); });
const drag = (from: number, to: number) => {
  mouseEventNamedAsPointer(screen.getByRole('separator', { name: 'Resize drawer' }), 'pointerdown', from);
  mouseEventNamedAsPointer(window, 'pointermove', to);
  mouseEventNamedAsPointer(window, 'pointerup', to);
};

function Shown({ backdrop }: { backdrop: boolean }) {
  const width = useSalesDrawerWidth();
  return (
    <SalesReportDrawer
      docNo="2990-SO-2612-095" detail={{ data: detail, isLoading: false, isError: false }} backdrop={backdrop}
      drawerWidth={width} onClose={vi.fn()} onOpenOrder={vi.fn()}
    />
  );
}

beforeEach(() => window.localStorage.clear());

describe('the Sales report panel', () => {
  test('every line shows its item code, then its variant, then its own remark', () => {
    render(<Shown backdrop />);
    const rows = within(screen.getByRole('dialog', { name: 'Order quick view' })).getAllByRole('row').slice(1);
    expect(rows.map((r) => [...r.querySelector('td')!.querySelectorAll('div')].map((d) => d.textContent))).toEqual([
      ['KABBIN-1A(LHF)', 'BROWNIE-07 HOME-06 Forest / SEAT 28 / LEG 6"'],
      ['DINING TABLE TOP', 'DT-3011 (5ft)'],
      ['DINING CHAIR'],
    ]);
  });

  test('the item cell wraps its words rather than pushing the code out of sight', () => {
    render(<Shown backdrop />);
    const cell = screen.getByText('KABBIN-1A(LHF)').closest('td')!;
    expect(cell.className).toContain('whitespace-normal');
    expect(cell.className).not.toContain('whitespace-nowrap');
    expect(cell.className).toContain('min-w-');
  });

  test('dragged at its left edge it keeps the new width, held between its bounds', () => {
    render(<Shown backdrop={false} />);
    const panel = screen.getByRole('dialog', { name: 'Order quick view' });
    expect(panel.style.getPropertyValue('--hz-sales-drawer-w')).toBe('520px');
    drag(900, 700);
    expect(panel.style.getPropertyValue('--hz-sales-drawer-w')).toBe('720px');
    expect(window.localStorage.getItem(SALES_DRAWER_WIDTH_KEY)).toBe('720');
    drag(700, 1100);
    expect(window.localStorage.getItem(SALES_DRAWER_WIDTH_KEY)).toBe('400');
  });

  test('opened again it starts at the width it was left at', () => {
    window.localStorage.setItem(SALES_DRAWER_WIDTH_KEY, '640');
    render(<Shown backdrop />);
    expect(screen.getByRole('dialog', { name: 'Order quick view' }).style.getPropertyValue('--hz-sales-drawer-w')).toBe('640px');
  });
});

describe('the Sales Orders quick view line', () => {
  test('the remark under the variant; a blank one shows nothing', () => {
    const { container, rerender } = render(<DrawerLineItem primary="DINING TABLE TOP" secondary={null} remark=" DT-3011 (5ft) " />);
    expect([...container.querySelectorAll('span, div > div')].map((e) => e.textContent)).toContain('DT-3011 (5ft)');
    rerender(<DrawerLineItem primary="DINING TABLE TOP" secondary="OAK" remark="   " />);
    expect(container.textContent).toBe('DINING TABLE TOPOAK');
  });
});
