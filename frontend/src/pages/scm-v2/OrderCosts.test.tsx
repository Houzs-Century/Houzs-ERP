/* Order costs (owner 2026-12-16: 「我也要可以by订单手动自己放cost，然后就会replace product maintainence 的percentage」;
   2026-12-17: the lines with no cost 「分开列出来」, and the Sales report's panel beside the list).
   Pinned: it opens on every order of the products that cost a %, whatever dates another report was left on; a cost
   typed is saved on Enter or on leaving the box and reads Typed; emptying it, or Back to 55%, puts the line on the %
   again; nothing is sent when nothing changed; a refused save puts the saved cost back and says why; a box whose row
   goes away while typing is saved; the total follows; Excel draws the part as shown; Sold, no cost and Free, no cost
   list their lines apart, each with No cost needed, and Show marked lists the marked ones with Undo. */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { OrderCostRow, OrderCostsData } from '../../vendor/scm/lib/order-costs-queries';

const fetched = vi.fn();
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (...a: unknown[]) => fetched(...a) }));
const notify = vi.fn();
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: (o: unknown) => notify(o) }));
const xlsx = vi.fn(async (..._a: unknown[]) => {});
vi.mock('../../vendor/scm/lib/report-sheet-xlsx', () => ({ downloadReportXlsx: (...a: unknown[]) => xlsx(...a) }));
vi.mock('../../vendor/scm/lib/report-sheet-pdf', () => ({ generateReportPdf: vi.fn() }));

import { OrderCostsTab } from './OrderCosts';
import { costToSave, isCostText, orderCostsSheet, poPriceText, sourceText } from './order-costs-view';
import { ShellContext } from './reports/reportParts';
import { SO_AUDIT_LABELS } from './so-audit-labels';

const row = (over: Partial<OrderCostRow> & { docNo: string }): OrderCostRow => ({
  itemId: `id-${over.docNo}`, soDate: '2026-11-13', itemCode: 'DT-TOP', name: 'DINING TOP', remark: null, qty: 1,
  sellingSen: 400_000, costSen: 220_000, pctBp: 5500, part: 'pct', source: 'pct', marked: null, po: null, ...over,
});
const bare = (over: Partial<OrderCostRow> & { docNo: string; itemId: string }): OrderCostRow => row({
  itemCode: 'DC-1', name: 'DINING CHAIR', sellingSen: 0, costSen: 0, pctBp: null, part: 'free', source: 'none', ...over,
});
const PO = (over: Partial<NonNullable<OrderCostRow['po']>> = {}) => ({ priceSen: 198_000, currency: 'MYR', numbers: ['PO-1'], ...over });

const detailOf = (docNo: string) => ({
  so_no: docNo, order_form: 'OF-7', so_date: '2026-11-13', branding: '2990', venue: 'MIDVALLEY', salesperson: 'SALES ONE', project: 'FAIR 9',
  state: 'Selangor', amount_sen: 400_000, selling_sen: 400_000, service_rev_sen: 0, total_so_cost_sen: 220_000, margin_pct: 45,
  balance_sen: 250_000, deposit_sen: 150_000, paid_total_sen: 150_000, below_deposit: false, payment_methods: ['Merchant'],
  deposit_by_tender: {}, payments: [],
  cost_by_category: { mattress_sofa_cost_sen: 0, bedframe_cost_sen: 0, accessories_cost_sen: 0, others_cost_sen: 220_000, service_cost_sen: 0 },
  lines: [
    { item_group: 'dining', item_code: 'DT-TOP', description: 'DINING TOP', description2: null, variants: null, remark: 'DT-3011 (5ft)', qty: 1,
      unit_price_sen: 400_000, amount_sen: 400_000, unit_cost_sen: 220_000, line_cost_sen: 220_000, cancelled: false },
    { item_group: 'dining', item_code: 'DC-1', description: 'DINING CHAIR', description2: null, variants: null, remark: null, qty: 4,
      unit_price_sen: 0, amount_sen: 0, unit_cost_sen: 0, line_cost_sen: 0, cancelled: false },
  ],
  linkage: { so_no: docNo, do_nos: ['DO-1'], invoice_nos: [] },
  meta: { access_tier: 'none' },
});
let orders: (path: string) => Promise<unknown>;
const ordersAnswer = (path: string): Promise<unknown> => Promise.resolve(detailOf(decodeURIComponent(path.split('/').at(-1)!)));

let data: OrderCostsData;
let saves: Array<{ path: string; costSen?: number | null; marked?: boolean }>;
let answer: (itemId: string, costSen: number | null) => Promise<unknown>;

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  notify.mockClear();
  xlsx.mockClear();
  fetched.mockReset();
  orders = ordersAnswer;
  saves = [];
  data = {
    canMark: true,
    products: [{ code: 'DT-TOP', name: 'DINING TOP', pctBp: 5500 }],
    rows: [
      row({ docNo: 'SO-C', soDate: '2026-12-07', remark: 'ROUND 5FT', po: PO() }),
      row({ docNo: 'SO-B', costSen: 198_000, source: 'typed', po: PO({ numbers: ['PO-3', 'PO-2'] }) }),
      row({ docNo: 'SO-A', soDate: '2026-11-04', po: PO({ priceSen: 0 }) }),
    ],
  };
  answer = async (itemId, costSen) => {
    const saved = { costSen: costSen ?? 220_000, pctBp: 5500, source: costSen === null ? 'pct' as const : 'typed' as const };
    data = { ...data, rows: data.rows.map((r) => (r.itemId === itemId ? { ...r, ...saved } : r)) };
    return { ok: true, itemId, ...saved };
  };
  fetched.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
    if (init?.method !== 'PUT') return path.startsWith('/order-costs/orders/') ? orders(path) : Promise.resolve(data);
    if (path.endsWith('/no-cost')) {
      const { marked } = JSON.parse(init.body ?? '{}') as { marked: boolean };
      saves.push({ path, marked });
      const itemId = path.split('/').at(-2)!;
      const mark = marked ? { at: '2026-12-17T06:00:00.000Z', by: 'Finance' } : null;
      data = { ...data, rows: data.rows.map((r) => (r.itemId === itemId ? { ...r, marked: mark } : r)) };
      return Promise.resolve({ ok: true, itemId, marked: mark });
    }
    const { costSen } = JSON.parse(init.body ?? '{}') as { costSen: number | null };
    saves.push({ path, costSen });
    return answer(path.split('/').at(-1)!, costSen);
  });
});

const Address = () => { const at = useLocation(); return <i data-testid="address">{at.pathname}{at.search}</i>; };
const address = () => screen.getByTestId('address').textContent;

const draw = async (search = '') => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const shown = render(
    <MemoryRouter initialEntries={[`/scm/accounting?tab=ordercosts${search}`]}>
      <QueryClientProvider client={qc}>
        <ShellContext.Provider value={null}><OrderCostsTab /></ShellContext.Provider>
        <Address />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(fetched).toHaveBeenCalled());
  return shown;
};
const box = async (docNo: string, code = 'DT-TOP') => await screen.findByLabelText<HTMLInputElement>(`Cost of ${docNo} ${code}`);
const rowOf = (docNo: string, code = 'DT-TOP') => within(screen.getByLabelText(`Cost of ${docNo} ${code}`).closest('tr')!);
const type = (el: HTMLInputElement, value: string) => { act(() => el.focus()); fireEvent.change(el, { target: { value } }); };
const enter = (el: HTMLInputElement) => fireEvent.keyDown(el, { key: 'Enter' });
const table = () => within(within(screen.getByRole('region', { name: 'Order costs' })).getAllByRole('table')[0]!);

describe('the list', () => {
  test('every order, with its PO price, its cost, the % and where the cost comes from', async () => {
    await draw();
    expect((await box('SO-C')).value).toBe('2,200.00');
    expect(fetched.mock.calls[0]![0]).toBe('/order-costs?from=&to=');
    expect(table().getAllByRole('link').map((a) => a.textContent)).toEqual(['SO-C', 'SO-A', 'SO-B']);
    expect(rowOf('SO-C').getByText('ROUND 5FT')).toBeTruthy();
    expect(rowOf('SO-C').getByText('PO-1')).toBeTruthy();
    expect(rowOf('SO-C').getByText('Product 55%')).toBeTruthy();
    expect(rowOf('SO-C').getByText('55.0%')).toBeTruthy();
    expect(rowOf('SO-B').getByText('2 POs')).toBeTruthy();
    expect(rowOf('SO-B').getByText('Typed')).toBeTruthy();
    expect(rowOf('SO-B').getByText('49.5%')).toBeTruthy();
    expect(rowOf('SO-A').getByText('No price')).toBeTruthy();
    expect(table().getByText('12,000.00')).toBeTruthy();
    expect(table().getByText('6,380.00')).toBeTruthy();
    expect(table().getByText('53.2%')).toBeTruthy();
  });

  test('dates another report was left on are not used; dates in the address are', async () => {
    window.sessionStorage.setItem('fin-report-range', JSON.stringify({ from: '2025-01-01', to: '2025-12-31' }));
    const first = await draw();
    expect(fetched.mock.calls[0]![0]).toBe('/order-costs?from=&to=');
    first.unmount();
    fetched.mockClear();
    await draw('&from=2026-12-01&to=2026-12-31');
    expect(fetched.mock.calls[0]![0]).toBe('/order-costs?from=2026-12-01&to=2026-12-31');
  });

  test('no order in the dates, and no product on a %, each say so', async () => {
    data = { ...data, rows: [] };
    const first = await draw('&from=2026-12-01&to=2026-12-31');
    expect(await screen.findByText('No order of DINING TOP in these dates.')).toBeTruthy();
    first.unmount();
    data = { products: [], rows: [], canMark: true };
    await draw();
    expect(await screen.findByText(/No product costs a % of its selling price/)).toBeTruthy();
  });
});

describe('typing a cost', () => {
  test('Enter saves it: the line reads Typed, and the % and the total follow', async () => {
    await draw();
    const b = await box('SO-C');
    type(b, '2,000.5');
    expect(rowOf('SO-C').getByText('50.0%')).toBeTruthy();
    enter(b);
    await waitFor(() => expect(saves).toEqual([{ path: '/order-costs/id-SO-C', costSen: 200_050 }]));
    expect(await rowOf('SO-C').findByText('Typed')).toBeTruthy();
    expect(table().getAllByRole('link').map((a) => a.textContent)).toEqual(['SO-A', 'SO-C', 'SO-B']);
    await waitFor(() => expect(b.value).toBe('2,000.50'));
    expect(table().getByText('6,180.50')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('SO-C: cost 2,000.50 saved');
  });

  test('Esc, the same figure, or an emptied box on the % sends nothing', async () => {
    await draw();
    const b = await box('SO-C');
    type(b, '9');
    fireEvent.keyDown(b, { key: 'Escape' });
    expect(b.value).toBe('2,200.00');
    fireEvent.blur(b);
    type(b, '2,200.00');
    enter(b);
    type(b, '');
    enter(b);
    expect(b.value).toBe('2,200.00');
    const typed = await box('SO-B');
    type(typed, '1980');
    enter(typed);
    expect(typed.value).toBe('1,980.00');
    expect(saves).toEqual([]);
  });

  test('emptying a typed cost, or Back to 55%, puts the line on the % again', async () => {
    await draw();
    const b = await box('SO-B');
    type(b, '');
    expect(b.placeholder).toBe('55%');
    enter(b);
    await waitFor(() => expect(saves).toEqual([{ path: '/order-costs/id-SO-B', costSen: null }]));
    expect(await rowOf('SO-B').findByText('Product 55%')).toBeTruthy();
    expect(table().getAllByRole('link').map((a) => a.textContent)).toEqual(['SO-C', 'SO-B', 'SO-A']);
    const c = await box('SO-C');
    type(c, '1500');
    enter(c);
    fireEvent.click(await rowOf('SO-C').findByRole('button', { name: 'Back to 55%' }));
    await waitFor(() => expect(saves.at(-1)).toEqual({ path: '/order-costs/id-SO-C', costSen: null }));
    expect(await rowOf('SO-C').findByText('Product 55%')).toBeTruthy();
  });

  test('a refused save puts the saved cost back and says why', async () => {
    answer = () => Promise.reject(new Error('SO-C does not add up from its lines, so the cost was not saved.'));
    await draw();
    const b = await box('SO-C');
    type(b, '1980');
    enter(b);
    await waitFor(() => expect(notify).toHaveBeenCalledWith({
      title: 'The cost of SO-C was not saved', body: 'SO-C does not add up from its lines, so the cost was not saved.', tone: 'error',
    }));
    await waitFor(() => expect(b.value).toBe('2,200.00'));
    expect(rowOf('SO-C').getByText('Product 55%')).toBeTruthy();
  });

  test('only an amount goes in', async () => {
    await draw();
    const b = await box('SO-C');
    for (const no of ['45%', 'abc', '1.234', '-5', '12345678']) {
      type(b, no);
      expect(b.value).toBe('2,200.00');
    }
  });

  test('the first box being saved leaves the next one, still typed in, alone', async () => {
    let finish = () => {};
    const save = answer;
    answer = (itemId, costSen) => new Promise<void>((r) => { finish = r; }).then(() => save(itemId, costSen));
    await draw();
    const first = await box('SO-C');
    type(first, '1980');
    const second = await box('SO-A');
    fireEvent.blur(first);
    type(second, '1000');
    expect(rowOf('SO-A').getByText('25.0%')).toBeTruthy();
    await waitFor(() => expect(saves).toHaveLength(1));
    await act(async () => { finish(); });
    expect(await rowOf('SO-C').findByText('Typed')).toBeTruthy();
    expect(second.value).toBe('1000');
    expect(rowOf('SO-A').getByText('25.0%')).toBeTruthy();
  });

  test('a row that goes away while typing is saved', async () => {
    const shown = await draw();
    type(await box('SO-C'), '1980');
    shown.unmount();
    await waitFor(() => expect(saves).toEqual([{ path: '/order-costs/id-SO-C', costSen: 198_000 }]));
  });
});

describe('the order beside the list: the Sales report\'s panel (owner 2026-12-17)', () => {
  const linkOf = async (docNo: string) => await screen.findByRole('link', { name: docNo });
  const panel = () => screen.getByRole('dialog', { name: 'Order quick view' });
  const open = async (docNo: string) => {
    fireEvent.click(await linkOf(docNo));
    await waitFor(() => expect(within(panel()).getAllByText(docNo).length).toBeGreaterThan(0));
    return within(panel());
  };
  const asked = () => fetched.mock.calls.map((c) => String(c[0])).filter((path) => path.startsWith('/order-costs/orders/'));

  test('a click shows the order\'s lines with selling and cost, its cost by category and its chain, under Finance\'s own key', async () => {
    await draw();
    await box('SO-B');
    expect(asked()).toEqual([]);
    const view = await open('SO-B');
    expect(await view.findByText('DT-TOP')).toBeTruthy();
    expect(asked()).toEqual(['/order-costs/orders/SO-B']);
    expect(view.getByText('DT-3011 (5ft)')).toBeTruthy();
    for (const shown of ['Order lines · selling & cost', 'Cost by category', 'Total SO Cost', 'DO-1', 'Not invoiced', 'SALES ONE', 'OF-7']) {
      expect(view.getAllByText(shown).length).toBeGreaterThan(0);
    }
    expect(view.getByText('Total SO Cost').parentElement!.textContent).toContain('2,200.00');
    expect(address()).toBe('/scm/accounting?tab=ordercosts&order=SO-B');
    expect(table().getAllByRole('link')).toHaveLength(3);
    fireEvent.click(view.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(address()).toBe('/scm/accounting?tab=ordercosts'));
  });

  test('a ctrl or cmd click is the browser\'s: the page of the order in a new tab', async () => {
    await draw();
    const link = await linkOf('SO-B');
    expect(link.getAttribute('href')).toBe('/scm/sales-orders/SO-B');
    for (const held of [{ ctrlKey: true }, { metaKey: true }]) expect(fireEvent.click(link, held)).toBe(true);
    expect(asked()).toEqual([]);
    expect(address()).toBe('/scm/accounting?tab=ordercosts');
  });

  test('another number takes its place, and never under the order before it', async () => {
    let answerC = () => {};
    const atOnce = orders;
    orders = (path) => (path.endsWith('SO-C') ? new Promise<void>((r) => { answerC = r; }).then(() => atOnce(path)) : atOnce(path));
    await draw();
    await open('SO-B');
    fireEvent.click(await linkOf('SO-C'));
    await waitFor(() => expect(within(panel()).getByText('Loading…')).toBeTruthy());
    expect(within(panel()).queryByText('DT-TOP')).toBeNull();
    await act(async () => { answerC(); });
    expect(await within(panel()).findByText('DT-TOP')).toBeTruthy();
    expect(address()).toBe('/scm/accounting?tab=ordercosts&order=SO-C');
  });

  test('Open the order goes to the order\'s own page', async () => {
    await draw();
    const view = await open('SO-B');
    fireEvent.click(view.getByRole('button', { name: 'Open the order' }));
    expect(address()).toBe('/scm/sales-orders/SO-B');
  });

  test('it opens from the address, for an order in the list only', async () => {
    const first = await draw('&order=SO-A');
    expect(await within(panel()).findByText('DT-3011 (5ft)')).toBeTruthy();
    first.unmount();
    fetched.mockClear();
    await draw('&order=SO-ELSEWHERE');
    await box('SO-A');
    expect(asked()).toEqual([]);
  });

  test('an order that does not load says so', async () => {
    orders = () => Promise.reject(Object.assign(new Error('No.'), { status: 403 }));
    await draw();
    fireEvent.click(await linkOf('SO-B'));
    expect(await within(panel()).findByText('Could not load this order.')).toBeTruthy();
  });

  test('the page steps aside by the panel\'s own width, and the panel keeps the width dragged', async () => {
    window.localStorage.setItem('panel-sales-report-drawer.v1', '760');
    await draw('&order=SO-B');
    await waitFor(() => expect(panel().style.getPropertyValue('--hz-sales-drawer-w')).toBe('760px'));
    const page = screen.getByRole('region', { name: 'Order costs' }).parentElement!;
    expect(page.style.getPropertyValue('--oc-beside')).toBe('760px');
  });

  test('what is being typed stays in its box, and is saved on leaving it', async () => {
    await draw();
    const b = await box('SO-C');
    type(b, '1980');
    await open('SO-A');
    expect(b.value).toBe('1980');
    expect(rowOf('SO-C').getByText('49.5%')).toBeTruthy();
    fireEvent.blur(b);
    await waitFor(() => expect(saves).toEqual([{ path: '/order-costs/id-SO-C', costSen: 198_000 }]));
    expect(await rowOf('SO-C').findByText('Typed')).toBeTruthy();
  });
});

describe('the lines with no cost, sold and free apart (owner 2026-12-17)', () => {
  beforeEach(() => {
    data = {
      ...data,
      rows: [
        ...data.rows,
        bare({ docNo: 'SO-F', itemId: 'chair', remark: 'DC-120', qty: 4 }),
        bare({ docNo: 'SO-F', itemId: 'leg', itemCode: 'DL-1', name: 'TABLE LEG' }),
        bare({ docNo: 'SO-S', itemId: 'lamp', itemCode: 'LAMP-1', name: 'LAMP', sellingSen: 30_000, part: 'sold' }),
        bare({ docNo: 'SO-S', itemId: 'typed', itemCode: 'RUG-1', name: 'RUG', sellingSen: 50_000, costSen: 20_000, part: 'sold', source: 'typed' }),
        bare({ docNo: 'SO-M', itemId: 'gone', itemCode: 'DC-2', marked: { at: '2026-12-16T02:00:00.000Z', by: 'Finance' } }),
      ],
    };
  });
  const partButton = (name: RegExp) => screen.getByRole('button', { name });

  test('each part counts its lines, the marked ones left out, and the part rides the address', async () => {
    await draw();
    await box('SO-C');
    expect(screen.getByRole('group', { name: 'Lines' }).textContent).toBe('Cost % products (3)Sold, no cost (2)Free, no cost (2)');
    fireEvent.click(partButton(/^Free, no cost/));
    expect(address()).toBe('/scm/accounting?tab=ordercosts&part=free');
    expect(table().getAllByRole('link').map((a) => a.textContent)).toEqual(['SO-F', 'SO-F']);
    expect(rowOf('SO-F', 'DC-1').getByText('DINING CHAIR')).toBeTruthy();
    expect(table().getByText('4 pcs · DC-120')).toBeTruthy();
    expect(table().getAllByRole('button', { name: 'No cost needed' })).toHaveLength(2);
    expect(screen.queryByText('Product 55%')).toBeNull();
  });

  test('No cost needed takes the line off the list; Show marked lists it with Undo, which puts it back', async () => {
    await draw('&part=free');
    await screen.findAllByRole('button', { name: 'No cost needed' });
    fireEvent.click(table().getAllByRole('button', { name: 'No cost needed' })[0]!);
    await waitFor(() => expect(saves).toEqual([{ path: '/order-costs/chair/no-cost', marked: true }]));
    await waitFor(() => expect(table().getAllByRole('button', { name: 'No cost needed' })).toHaveLength(1));
    expect(screen.getByRole('status').textContent).toBe('SO-F: DC-1 marked No cost needed');

    fireEvent.click(screen.getByRole('switch', { name: 'Show marked' }));
    expect(address()).toBe('/scm/accounting?tab=ordercosts&part=free&marked=1');
    await waitFor(() => expect(table().getAllByRole('button', { name: 'Undo' })).toHaveLength(2));
    expect(table().getByText('No cost needed · Finance · 2026/12/17')).toBeTruthy();
    fireEvent.click(table().getAllByRole('button', { name: 'Undo' })[0]!);
    await waitFor(() => expect(saves.at(-1)).toMatchObject({ marked: false }));
    await waitFor(() => expect(table().getAllByRole('button', { name: 'Undo' })).toHaveLength(1));
  });

  test('a cost typed on a sold line stays in its part as Typed, and Clear takes it off', async () => {
    await draw('&part=sold');
    expect((await box('SO-S', 'LAMP-1')).placeholder).toBe('No cost');
    expect(table().getByText('Typed')).toBeTruthy();
    expect(table().getAllByRole('button', { name: 'No cost needed' })).toHaveLength(1);
    fireEvent.click(table().getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(saves).toEqual([{ path: '/order-costs/typed', costSen: null }]));
  });

  test('without Finance\'s key the lines are typed, never marked', async () => {
    data = { ...data, canMark: false };
    const first = await draw('&part=sold');
    await box('SO-S', 'LAMP-1');
    expect(table().queryByRole('button', { name: 'No cost needed' })).toBeNull();
    expect(table().getByRole('button', { name: 'Clear' })).toBeTruthy();
    first.unmount();
    await draw('&part=free');
    await box('SO-F', 'DC-1');
    expect(table().queryByRole('button', { name: 'No cost needed' })).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Show marked' }));
    await waitFor(() => expect(table().getByText(/^No cost needed · Finance/)).toBeTruthy());
    expect(table().queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  test('a part with nothing in it says so', async () => {
    data = { ...data, rows: data.rows.filter((r) => r.part !== 'sold') };
    await draw('&part=sold');
    expect(await screen.findByText('No line sold with no cost in these dates.')).toBeTruthy();
  });

  test('Excel, PDF and Print carry the part shown', () => {
    const sheet = orderCostsSheet(data, 'All dates', 'free', false);
    expect(sheet.title).toBe('Order costs · Free, no cost');
    expect(sheet.subtitle).toBe('Free, no cost · All dates · RM');
    expect(sheet.tables[0]!.rows.map((r) => [r.label, r.cells[1], r.cells.at(-1)])).toEqual([
      ['SO-F', 'DC-1 · DC-120', 'No cost'], ['SO-F', 'DL-1', 'No cost'], ['Total', '', ''],
    ]);
    const marked = orderCostsSheet(data, 'All dates', 'free', true);
    expect(marked.tables[0]!.rows.map((r) => r.cells.at(-1))).toEqual(['No cost needed · Finance · 2026/12/16', '']);
  });
});

describe('its words and figures', () => {
  test('what leaving a box saves', () => {
    const onPct = row({ docNo: 'SO-X' });
    const typed = row({ docNo: 'SO-Y', source: 'typed', costSen: 198_000 });
    expect(isCostText('1,980.50')).toBe(true);
    expect(costToSave(onPct, '1980')).toBe(198_000);
    expect(costToSave(onPct, '0')).toBe(0);
    expect(costToSave(onPct, '2200')).toBe(220_000);
    expect(costToSave(onPct, '2,200.00')).toBeUndefined();
    expect(costToSave(onPct, '')).toBeUndefined();
    expect(costToSave(typed, '1980')).toBeUndefined();
    expect(costToSave(typed, ' ')).toBeNull();
    expect(costToSave(typed, '.')).toBeUndefined();
  });

  test('where a cost comes from, and the PO price', () => {
    expect(sourceText(row({ docNo: 'SO-X', pctBp: 5525 }))).toBe('Product 55.25%');
    expect(sourceText(row({ docNo: 'SO-X', source: 'fixed' }))).toBe('Fixed cost');
    expect(sourceText(row({ docNo: 'SO-X', source: 'fixed', costSen: 0 }))).toBe('No cost');
    expect([poPriceText(null), poPriceText(PO()), poPriceText(PO({ priceSen: 0 })), poPriceText(PO({ currency: 'RMB' }))])
      .toEqual(['—', '1,980.00', 'No price', 'RMB 1,980.00']);
  });

  test('Excel and PDF: the orders as listed, with their total', () => {
    const sheet = orderCostsSheet(data, 'Nov 2026 – Dec 2026', 'pct', false);
    expect(sheet.subtitle).toBe('DINING TOP · product cost 55% · Nov 2026 – Dec 2026 · RM');
    expect(sheet.meta).toContainEqual({ label: 'Cost typed', value: '1 of 3' });
    const [t] = sheet.tables;
    expect(t!.rows.map((r) => [r.label, ...r.cells])).toEqual([
      ['SO-C', '2026/12/07', 'ROUND 5FT', 400_000, 198_000, 'PO-1', 220_000, expect.closeTo(55, 5), 'Product 55%'],
      ['SO-A', '2026/11/04', 'DINING TOP', 400_000, 'No price', 'PO-1', 220_000, expect.closeTo(55, 5), 'Product 55%'],
      ['SO-B', '2026/11/13', 'DINING TOP', 400_000, 198_000, 'PO-3 PO-2', 198_000, expect.closeTo(49.5, 5), 'Typed'],
      ['Total', '', '', 1_200_000, '', '', 638_000, expect.closeTo(53.17, 2), ''],
    ]);
  });

  test('the order\'s history names the cost, as money', () => {
    expect(SO_AUDIT_LABELS.fields.lineCostSen).toBe('Line cost');
    expect(SO_AUDIT_LABELS.moneyFields?.has('lineCostSen')).toBe(true);
    expect(SO_AUDIT_LABELS.fields.noCostNeeded).toBe('No cost needed');
  });
});
