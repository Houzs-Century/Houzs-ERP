/* The Department P&L of a company selling in its showrooms (owner 2026-12-16: 「showroom PNL 我要
   可以单看一个showroom，或多个showroom」, 「penang fair 算exhibition吧？」; 2026-12-29: 「Actual PNL 也是
   没有each showroom」). The replies are the server's own for made-up companies
   (DepartmentPnlShowrooms.fixture.json, from the worlds of backend/tests/departmentShowrooms.test.ts
   and, `actual`, departmentShowroomsActual.test.ts). Pinned:
     • tick boxes pick the showrooms: a column each beside their Total; one is one column, named;
       none asks for one; the ticks live in the URL, and go by month and month by showroom;
     • a figure opens the lines of the showrooms of its column, a charge their own sales' rate;
     • what names no showroom is in Others, said while it is not ticked;
     • the fairs are a department of their own;
     • Actual has the same, its sales and purchases opening their lines, a part of a bill saying so;
     • the accounts kept to one showroom are set here, checked before they are sent;
     • so are, in Performance, the rate of operating and logistics and the one of a month above an amount (owner 2026-12-29). */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import fixture from './DepartmentPnlShowrooms.fixture.json';

const { fetchMock, xlsx, notify } = vi.hoisted(() => ({ fetchMock: vi.fn(async (_path: string, _init?: RequestInit): Promise<unknown> => ({ ok: true })), xlsx: vi.fn(), notify: vi.fn() }));
vi.mock('../../vendor/scm/lib/dialog-service', async (real) => ({ ...(await real<object>()), serviceNotify: (...a: unknown[]) => { notify(...a); return Promise.resolve(); } }));
vi.mock('../../vendor/scm/lib/report-sheet-xlsx', () => ({ downloadReportXlsx: (...a: unknown[]) => xlsx(...a) }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (path: string, init?: RequestInit) => fetchMock(path, init) }));
vi.mock('./Reports', () => ({ PnLTab: ({ departmentPicker }: { departmentPicker: ReactNode }) => <section aria-label="The company's P&L">{departmentPicker}</section> }));

import { DepartmentPnlTab } from './DepartmentPnl';
import { operatingDraft, operatingToSave } from './DepartmentOpex';
import { accountChoices, accountsToSave } from './DepartmentShowroomAccounts';
import type { Account } from '../../vendor/scm/lib/accounting-queries';

const account = (account_code: string, account_name: string, section: string, over: Partial<Account> = {}): Account =>
  ({ account_code, account_name, account_type: 'EXPENSE', parent_code: null, section, is_active: true, ...over });
const CHART = [
  account('500-0000', 'SALES', 'SALES', { account_type: 'INCOME' }), account('599-0000', 'SUNDRY INCOME', 'OTHER INCOMES', { account_type: 'INCOME' }),
  account('900-R000', 'RENTAL', 'EXPENSES'), account('900-R001', 'RENT - STORE EAST', 'EXPENSES', { parent_code: '900-R000' }), account('900-R002', 'RENT - STORE WEST', 'EXPENSES', { parent_code: '900-R000' }),
  account('900-X001', 'RETIRED', 'EXPENSES', { is_active: false }),
];
const SHOWROOM = fixture.showroom;
let showroom: unknown = SHOWROOM;
beforeEach(() => {
  showroom = SHOWROOM;
  window.localStorage.clear();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === 'PUT') return { ok: true };
    if (path === '/acc-events/departments/plan?dbasis=performance' || path === '/acc-events/departments/plan?dbasis=actual') return fixture.plan;
    if (path === '/accounting/accounts') return { accounts: CHART };
    if (path.startsWith('/acc-events/departments/lines?')) return path.includes('dbasis=actual') ? fixture.actual.lines : { lines: [], totalSen: 0, releaseEstimate: null };
    if (path.startsWith('/acc-events/departments/dept?d=showroom&dbasis=actual')) return fixture.actual.showroom;
    if (path.startsWith('/acc-events/departments/dept?d=exhibition&dbasis=actual')) return fixture.actual.exhibition;
    if (path.startsWith('/acc-events/departments/dept?d=showroom&')) return showroom;
    if (path.startsWith('/acc-events/departments/dept?d=exhibition&dbasis=performance')) return fixture.exhibition;
    if (path.startsWith('/acc-events/departments/dept?d=ga&')) return fixture.ga;
    throw new Error(`unexpected ${path}`);
  });
});

const Address = () => <output aria-label="address">{useLocation().search}</output>;
const draw = (search: string) => render(
  <MemoryRouter initialEntries={[`/scm/accounting?tab=departments&from=2026-09-01&to=2026-10-31${search}`]}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DepartmentPnlTab /><Address /></QueryClientProvider>
  </MemoryRouter>,
);
const PAGE = '&dbasis=performance&dv=showroom&dpct=0';
const theTable = () => screen.findByRole('table', { name: 'Department P&L, Showroom' });
const heads = (table: HTMLElement) => within(table).getAllByRole('columnheader').map((h) => h.textContent);
const rowOf = (table: HTMLElement, label: string) => within(table).getAllByText(label)[0]!.closest('tr')!;
const cellsOf = (table: HTMLElement, label: string) => within(rowOf(table, label)).getAllByRole('cell').slice(1);
const figures = (table: HTMLElement, label: string) => cellsOf(table, label).map((td) => td.textContent);
const box = (name: string) => within(screen.getByRole('group', { name: 'Showrooms' })).getByRole('checkbox', { name });
const params = () => new URLSearchParams(screen.getByLabelText('address').textContent);
const asked = (start: string) => fetchMock.mock.calls.map(([p]) => String(p)).filter((p) => p.startsWith(start));
const lastLines = () => Object.fromEntries(new URLSearchParams(asked('/acc-events/departments/lines?').at(-1)?.split('?')[1]));
const HELD = 'RM 400.00 of sales, RM 200.00 of cost of sales and RM 690.41 of expenses with no showroom written on them';
const LEFT_OUT = `Others is not ticked: ${HELD} are not in these figures.`;

describe('the Showroom, showroom by showroom', () => {
  test('at first every showroom ticked, Others not: a column each, then their Total; what Others holds is said', async () => {
    draw(PAGE);
    const table = await theTable();
    expect(['Store East', 'Store West', 'Others'].map((n) => (box(n) as HTMLInputElement).checked)).toEqual([true, true, false]);
    expect(heads(table)).toEqual(['Account', 'Store EastSep 2026 – Oct 2026', 'Store WestSep 2026 – Oct 2026', 'TotalSep 2026 – Oct 2026']);
    expect(figures(table, 'Total sales')).toEqual(['30,000.01', '7,500.00', '37,500.01']);
    expect(figures(table, 'RENT - STORE EAST')).toEqual(['9,000.00', '', '9,000.00']);
    expect(figures(table, 'G&A — 8% of sales excluding service')).toEqual(['(2,400.00)', '(600.00)', '(3,000.00)']);
    expect(figures(table, 'SHOWROOM PROFIT / (LOSS)')).toEqual(['3,479.90', '3,048.60', '6,528.50']);
    expect(within(table).queryByText('STAFF SALARIES & OVERTIME')).toBeNull();
    expect(screen.getByText(LEFT_OUT)).toBeTruthy();
    expect(screen.getByText(/A line with none of these stays in Others, spread to no showroom/)).toBeTruthy();
    expect(screen.getByText(/Expenses: what the Showroom department booked, by journal date\. A showroom has/)).toBeTruthy();
  });

  test('one ticked: its own P&L, named, and its orders; the ticks go to the URL', async () => {
    draw(PAGE);
    await theTable();
    fireEvent.click(box('Store West'));
    const table = await theTable();
    expect(heads(table)).toEqual(['Account', 'Store EastSep 2026 – Oct 2026']);
    expect(figures(table, 'Total Store East expenses')).toEqual(['9,140.10']);
    expect(figures(table, 'STORE EAST PROFIT / (LOSS)')).toEqual(['3,479.90']);
    expect(within(screen.getByRole('group', { name: 'Store East totals' })).getByText('2 orders by SO date')).toBeTruthy();
    expect(params().get('dsr')).toBe('10');
    fireEvent.click(box('Store West'));
    expect(params().get('dsr')).toBeNull();
  });

  test("with Others ticked too the Total is the whole Showroom's, and nothing is left to say", async () => {
    draw(`${PAGE}&dsr=10,11,others`);
    const table = await theTable();
    expect(figures(table, 'SHOWROOM PROFIT / (LOSS)')).toEqual(['3,479.90', '3,048.60', '(522.41)', '6,006.09']);
    expect(SHOWROOM.perMonth.reduce((t, m) => t + m.netSen, 0)).toBe(600_609);
    expect(screen.queryByText(/Others is not ticked/)).toBeNull();
  });

  test('the Excel has the same columns, names the showrooms and says what Others holds while it is not ticked', async () => {
    const exported = async (search: string) => {
      const shown = draw(search);
      await theTable();
      xlsx.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
      await waitFor(() => expect(xlsx).toHaveBeenCalled());
      shown.unmount();
      return xlsx.mock.calls[0]![0] as { title: string; meta: Array<{ label: string; value: string }>; tables: Array<{ columns: Array<{ label: string }> }> };
    };
    const two = await exported(PAGE);
    expect(two.title).toBe('Department P&L · Showroom: Store East, Store West · Performance');
    expect(two.tables[0]!.columns.map((c) => c.label)).toEqual(['Store East', 'Store West', 'Total']);
    expect(two.meta).toContainEqual({ label: 'Not in these figures', value: `Others: ${HELD}` });
    const all = await exported(`${PAGE}&dsr=10,11,others&dm=months&dsplit=1`);
    expect(all.tables[0]!.columns.map((c) => c.label).slice(0, 5)).toEqual(['Sep 2026 – Oct 2026 Store East', 'Sep 2026 – Oct 2026 Store West', 'Sep 2026 – Oct 2026 Others', 'Sep 2026 – Oct 2026 Total', 'Oct 2026 Store East']);
    expect(all.meta.map((m) => m.label)).not.toContain('Not in these figures');
  });

  test('a showroom with no sales yet still reads as one: nothing sold, its costs, its loss', async () => {
    draw(`${PAGE}&dsr=others`);
    const none = { ...SHOWROOM.showrooms, perMonth: SHOWROOM.showrooms.perMonth.map((m) => (m.unit === 'others' ? { ...m, salesSen: 0, costOfSalesSen: 0, grossSen: 0, baseSen: 0 } : m)), tree: { ...SHOWROOM.showrooms.tree, tradingIncome: [], costOfSales: [] } };
    showroom = { ...SHOWROOM, showrooms: none };
    const table = await theTable();
    expect(within(table).getByText('GROSS PROFIT')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Others totals' })).getByText('Sales')).toBeTruthy();
  });

  test('none ticked asks for one', async () => {
    draw(`${PAGE}&dsr=10`);
    await theTable();
    fireEvent.click(box('Store East'));
    expect(await screen.findByText('Tick at least one.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(params().get('dsr')).toBe('');
    fireEvent.click(box('Store West'));
    expect(figures(await theTable(), 'STORE WEST PROFIT / (LOSS)')).toEqual(['3,048.60']);
  });

  test("a figure opens the lines of its column's showrooms, a charge its months at the rate of their own sales", async () => {
    draw(PAGE);
    const table = await theTable();
    const advert = rowOf(table, 'ADVERTISEMENT');
    fireEvent.click(within(advert).getByRole('button', { name: '70.00' }));
    expect(await within(await screen.findByRole('region', { name: 'Lines of 900-A001 · ADVERTISEMENT' })).findByText(/Store West · Sep 2026 – Oct 2026/)).toBeTruthy();
    expect(lastLines()).toEqual({ view: 'dept', dbasis: 'performance', from: '2026-09-01', to: '2026-10-31', block: 'expenses', d: 'showroom', showrooms: '11', keys: '900-A001' });
    fireEvent.click(within(advert).getByRole('button', { name: '190.00' }));
    expect(await within(await screen.findByRole('region', { name: 'Lines of 900-A001 · ADVERTISEMENT' })).findByText(/Store East \+ Store West · Sep 2026 – Oct 2026/)).toBeTruthy();
    expect(lastLines()).toMatchObject({ showrooms: '10,11' });
    fireEvent.click(within(rowOf(table, 'G&A — 8% of sales excluding service')).getByRole('button', { name: '(3,000.00)' }));
    const charge = await screen.findByRole('region', { name: 'Lines of G&A — 8% of sales excluding service' });
    expect(within(charge).getByText("8% of the month's sales excluding service, 10,000.01")).toBeTruthy();
    expect(within(charge).getByText("8% of the month's sales excluding service, 27,500.00")).toBeTruthy();
    fireEvent.click(within(rowOf(table, 'Total sales')).getByRole('button', { name: '7,500.00' }));
    await screen.findByRole('region', { name: 'Lines of Total sales' });
    expect(lastLines()).toEqual({ view: 'dept', dbasis: 'performance', from: '2026-09-01', to: '2026-10-31', block: 'tradingIncome', d: 'showroom', showrooms: '11', keys: SHOWROOM.showrooms.tree.tradingIncome.map((n) => n.key).join(',') });
  });

  test('by month the Total then each month, the newest leftmost; split, each month by showroom', async () => {
    draw(`${PAGE}&dm=months`);
    const table = await theTable();
    expect(heads(table)).toEqual(['Account', 'TotalSep 2026 – Oct 2026', 'Oct 2026', 'Sep 2026']);
    expect(figures(table, 'SHOWROOM PROFIT / (LOSS)')).toEqual(['6,528.50', '6,948.60', '(420.10)']);
    fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Split each month by showroom' }));
    await waitFor(() => expect(heads(table).slice(0, 4)).toEqual(['Account', 'Sep 2026 – Oct 2026', 'Oct 2026', 'Sep 2026']));
    expect(figures(table, 'SHOWROOM PROFIT / (LOSS)')).toEqual(['3,479.90', '3,048.60', '6,528.50', '3,900.00', '3,048.60', '6,948.60', '(420.10)', '', '(420.10)']);
    fireEvent.click(box('Store West'));
    await waitFor(() => expect(screen.queryByRole('switch', { name: 'Split each month by showroom' })).toBeNull());
    expect(heads(await theTable())).toEqual(['Account', 'TotalSep 2026 – Oct 2026', 'Oct 2026', 'Sep 2026']);
  });

  test("an estimate is shaded in its showroom's column and the Total, not in another showroom's", async () => {
    showroom = { ...SHOWROOM, estimated: { '900-A001': { '2026-10': 7_000 } }, showrooms: { ...SHOWROOM.showrooms, estimated: { '900-A001': { '11|2026-10': 7_000 } } } };
    draw(PAGE);
    const cells = cellsOf(await theTable(), 'ADVERTISEMENT');
    expect(cells.map((td) => td.hasAttribute('data-estimate'))).toEqual([false, true, true]);
    expect(cells[1]!.getAttribute('title')).toBe("Includes an estimate, not posted. Nothing recorded yet, so last month's amount is shown (Oct 2026: 70.00, Sep 2026's amount).");
    expect(screen.getByText(/Shaded figures are estimates/)).toBeTruthy();
    fireEvent.click(box('Store West'));
    await waitFor(() => expect(screen.queryByText(/Shaded figures are estimates/)).toBeNull());
  });
});

describe('the Showroom in Actual, showroom by showroom', () => {
  const ACTUAL = '&dv=showroom&dpct=0';

  test('the same tick boxes and columns; Others says the sales and cost it holds too; no order is counted', async () => {
    draw(ACTUAL);
    const table = await theTable();
    expect(['Store East', 'Store West', 'Others'].map((n) => (box(n) as HTMLInputElement).checked)).toEqual([true, true, false]);
    expect(heads(table)).toEqual(['Account', 'Store EastSep 2026 – Oct 2026', 'Store WestSep 2026 – Oct 2026', 'TotalSep 2026 – Oct 2026']);
    expect(figures(table, 'Total sales')).toEqual(['10,050.00', '2,009.00', '12,059.00']);
    expect(figures(table, 'SHOWROOM PROFIT / (LOSS)')).toEqual(['5,070.00', '1,778.28', '6,848.28']);
    expect(screen.getByText('Others is not ticked: RM 462.50 of sales, RM 15.00 of cost of sales and RM 30.00 of expenses with no showroom written on them are not in these figures.')).toBeTruthy();
    expect(screen.getByText(/A showroom has what is invoiced on the orders sold there, the goods bought for those orders/)).toBeTruthy();
    expect(screen.queryByText(/by SO date|not yet delivered/)).toBeNull();
    fireEvent.click(box('Others'));
    expect(figures(await theTable(), 'SHOWROOM PROFIT / (LOSS)')).toEqual(['5,070.00', '1,778.28', '380.50', '7,228.78']);
    expect(fixture.actual.showroom.perMonth.reduce((t, m) => t + m.netSen, 0)).toBe(722_878);
  });

  test("a sale and a purchase open the lines of the column's showrooms; a part of a supplier's bill says of what", async () => {
    draw(ACTUAL);
    const table = await theTable();
    fireEvent.click(within(rowOf(table, 'PURCHASES OF SOFA')).getByRole('button', { name: '1,000.00' }));
    const lines = await screen.findByRole('region', { name: 'Lines of 601-0003 · PURCHASES OF SOFA' });
    expect(await within(lines).findByText('Part of 4,000.01, by the orders its goods were bought for')).toBeTruthy();
    expect(lastLines()).toEqual({ view: 'dept', dbasis: 'actual', from: '2026-09-01', to: '2026-10-31', block: 'costOfSales', d: 'showroom', showrooms: '11', keys: '601-0003' });
    fireEvent.click(within(rowOf(table, 'SALES OF SOFA')).getAllByRole('button', { name: '10,000.00' }).at(-1)!);
    await waitFor(() => expect(lastLines()).toMatchObject({ block: 'tradingIncome', showrooms: '10,11', keys: '500-0003' }));
  });

  test('the accounts kept to one showroom are set here too', async () => {
    draw(ACTUAL);
    await theTable();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByLabelText('Accounts of one showroom').textContent).toContain('900-R001 RENT - STORE EAST (Store East)');
  });
});

describe('the departments beside it', () => {
  const tabs = () => within(screen.getByRole('group', { name: 'Department' })).getAllByRole('button').map((b) => b.textContent);

  test('Exhibition: the fairs on a page of their own, no tick boxes; G&A says what it no longer holds', async () => {
    draw('&dbasis=performance&dv=exhibition');
    const table = await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
    expect(tabs()).toEqual(['All departments', 'Exhibition', 'Showroom', 'G&A']);
    expect(rowOf(table, 'EXHIBITION PROFIT / (LOSS)').textContent).toContain('13,735.40');
    expect(screen.queryByRole('group', { name: 'Showrooms' })).toBeNull();
    expect(screen.getByText(/The fairs have the orders linked to them/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'G&A' }));
    await screen.findByRole('table', { name: 'Department P&L, G&A' });
    expect(screen.getByText(/A line that names a showroom or a fair is on that one's page, not here\./)).toBeTruthy();
  });

  test('Exhibition in Actual: a page of its own too, in the words of the books', async () => {
    draw('&dv=exhibition&dpct=0');
    const table = await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
    expect(tabs()).toEqual(['All departments', 'Exhibition', 'Showroom', 'G&A']);
    expect(rowOf(table, 'EXHIBITION PROFIT / (LOSS)').textContent).toContain('4,540.00');
    expect(screen.getByText(/The fairs have what is invoiced on the orders sold there/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'All departments' }));
    expect(await screen.findByRole('region', { name: "The company's P&L" })).toBeTruthy();
  });

  test('an older server that cannot tell them apart yet says the report is being updated', async () => {
    showroom = { ...SHOWROOM, showrooms: undefined };
    draw(PAGE);
    expect(await screen.findByText('The report is being updated — reload the page in a minute.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('operating and logistics at a rate (owner 2026-12-29: 「应该是用percentage的16%， above 400k 14%」)', () => {
  const OPERATING = { rateBp: 1600, above: { sen: 40_000_000, bp: 1400 }, accounts: ['900-O001', '900-T004'] };
  const PCT = 'Operating and logistics percent';
  const SECOND = 'Percent of a month above the amount';
  const AMOUNT = 'Amount above which the second percent applies, in RM';
  const sent = () => fetchMock.mock.calls.filter(([p, i]) => p === '/acc-events/departments/rate' && i?.method === 'PUT').map(([, i]) => JSON.parse(String(i!.body)));
  const group = () => screen.getByRole('group', { name: 'Operating and logistics' });
  const values = () => [PCT, SECOND, AMOUNT].map((name) => (within(group()).getByLabelText(name) as HTMLInputElement).value);
  const fill = (name: string, value: string) => fireEvent.change(within(group()).getByLabelText(name), { target: { value } });
  const save = () => within(group()).queryByRole('button', { name: 'Save' });
  const settings = async () => { draw(PAGE); await theTable(); fireEvent.click(screen.getByRole('button', { name: 'Settings' })); };

  test('both rates and the amount under Settings, in words; changed, they are saved together and the page is read again', async () => {
    showroom = { ...SHOWROOM, operating: OPERATING };
    await settings();
    expect(group().textContent).toBe('Operating & logistics (in place of 900-O001, 900-T004) = sales excluding service × %,or  %in a month above RM ');
    expect([values(), save()]).toEqual([['16', '14', '400,000'], null]);
    expect(screen.getByText(/by journal date, operating and logistics at the month's rate of sales excluding service in place of their bills\./)).toBeTruthy();
    const reads = asked('/acc-events/departments/dept?d=showroom&').length;
    fill(SECOND, '13.5');
    expect(save()).not.toBeNull();
    fill(AMOUNT, '450,000');
    showroom = { ...SHOWROOM, operating: { ...OPERATING, above: { sen: 45_000_000, bp: 1350 } } };
    fireEvent.click(save()!);
    await waitFor(() => expect(sent()).toEqual([{ dept: 'operating', pct: 16, above: { sen: 45_000_000, pct: 13.5 } }]));
    await waitFor(() => expect([asked('/acc-events/departments/dept?d=showroom&').length > reads, values(), save()]).toEqual([true, ['16', '13.5', '450,000'], null]));
  });

  test('the second rate and its amount emptied, one rate; one of them alone, or no rate, is said and not sent', async () => {
    showroom = { ...SHOWROOM, operating: OPERATING };
    await settings();
    fill(AMOUNT, '');
    expect([within(group()).getByRole('alert').textContent, (save() as HTMLButtonElement).disabled])
      .toEqual(['The second rate needs both its % and its amount; empty both for one rate whatever the month sells.', true]);
    fill(SECOND, '');
    expect(within(group()).queryByRole('alert')).toBeNull();
    fireEvent.click(save()!);
    await waitFor(() => expect(sent()).toEqual([{ dept: 'operating', pct: 16, above: null }]));
    fill(PCT, '160');
    expect(within(group()).getByRole('alert').textContent).toBe('The rate is a percentage from 0 to 100, two decimals at most.');
  });

  test('a refused save says why and keeps what is typed', async () => {
    showroom = { ...SHOWROOM, operating: OPERATING };
    await settings();
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((path, init) => (init?.method === 'PUT' ? Promise.reject(new Error('The rate could not be saved — try again.')) : answer(path, init)));
    fill(PCT, '15');
    fireEvent.click(save()!);
    await waitFor(() => expect(notify).toHaveBeenCalledWith({ title: 'Rate not saved', body: 'The rate could not be saved — try again.', tone: 'error' }));
    expect(values()[0]).toBe('15');
  });

  test('none in Actual, on a company without it, nor from an older server', async () => {
    for (const [search, operating] of [['&dv=showroom&dpct=0', undefined], [PAGE, null], [PAGE, undefined]] as const) {
      showroom = { ...SHOWROOM, operating };
      const shown = draw(search);
      await theTable();
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
      expect([screen.queryByRole('group', { name: 'Operating and logistics' }), screen.queryByText(/operating and logistics at the month's rate/)], `${search} ${operating}`).toEqual([null, null]);
      shown.unmount();
    }
  });

  test('what the box takes: any percentage of two decimals and an amount above 0', () => {
    const box = (pct: string, abovePct = '', aboveRm = '') => operatingToSave({ pct, abovePct, aboveRm });
    expect(operatingDraft(OPERATING)).toEqual({ pct: '16', abovePct: '14', aboveRm: '400,000' });
    expect(operatingToSave(operatingDraft({ rateBp: 1625, above: { sen: 40_000_050, bp: 7 } }))).toEqual({ ok: true, rate: { rateBp: 1625, above: { sen: 40_000_050, bp: 7 } } });
    expect(box('16', '14', '1,200,000')).toEqual({ ok: true, rate: { rateBp: 1600, above: { sen: 120_000_000, bp: 1400 } } });
    expect(['0', '0.07', '1.1', '2.01', '100', ' 16 '].map((v) => { const r = box(v); return r.ok && r.rate.rateBp; })).toEqual([0, 7, 110, 201, 10_000, 1_600]);
    for (const bad of ['', '-1', '100.01', '16.005', '16%', 'abc', '1e1', '1,6']) expect([box(bad).ok, box('16', bad, '400,000').ok], bad).toEqual([false, false]);
    for (const [pct, rm] of [['14', '0'], ['14', ''], ['', '400000'], ['14', '-5'], ['101', '400000'], ['14', 'x']] as const) expect(box('16', pct, rm).ok, `${pct} ${rm}`).toBe(false);
  });
});

describe('the accounts kept to one showroom', () => {
  const sent = () => fetchMock.mock.calls.filter(([p, i]) => p === '/acc-events/departments/showroom-accounts' && i?.method === 'PUT').map(([, i]) => JSON.parse(String(i!.body)));

  test('what is set, named; another is added and all are saved whole', async () => {
    draw(PAGE);
    await theTable();
    expect(screen.queryByLabelText('Accounts of one showroom')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const set = screen.getByLabelText('Accounts of one showroom');
    expect(set.textContent).toContain('900-R001 RENT - STORE EAST (Store East)');
    fireEvent.click(within(set).getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('group', { name: 'Accounts kept to a showroom' });
    await waitFor(() => expect((within(form).getByRole('combobox', { name: 'Account 1' }) as HTMLInputElement).value).toBe('900-R001 · RENT - STORE EAST'));
    fireEvent.click(within(form).getByRole('button', { name: 'Add account' }));
    fireEvent.change(within(form).getByRole('combobox', { name: 'Account 2' }), { target: { value: 'west' } });
    fireEvent.mouseDown(await screen.findByRole('option', { name: '900-R002 · RENT - STORE WEST' }));
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect((await within(form).findByRole('alert')).textContent).toBe('900-R002: pick its showroom.');
    expect(sent()).toEqual([]);
    fireEvent.change(within(form).getByRole('combobox', { name: 'Showroom of account 2' }), { target: { value: '11' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent()).toEqual([{ accounts: [{ code: '900-R001', showroom: '10' }, { code: '900-R002', showroom: '11' }] }]));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Accounts kept to a showroom' })).toBeNull());
  });

  test('every row removed clears them', async () => {
    draw(PAGE);
    await theTable();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(within(screen.getByLabelText('Accounts of one showroom')).getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove account 1' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Accounts kept to a showroom' })).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent()).toEqual([{ accounts: [] }]));
  });

  test('the accounts offered: other income and costs that take a line, with any kept already', () => {
    expect(accountChoices(CHART, []).map((o) => o.value)).toEqual(['599-0000', '900-R001', '900-R002']);
    expect(accountChoices(CHART, [{ code: '900-X001', name: 'RETIRED', showroom: '10' }]).at(-1)).toEqual({ value: '900-X001', label: '900-X001 · RETIRED' });
  });

  test('a row half picked or an account twice is refused; an empty row is left out', () => {
    expect(accountsToSave([{ code: '', showroom: '' }, { code: '900-R001', showroom: '10' }])).toEqual({ ok: true, accounts: [{ code: '900-R001', showroom: '10' }] });
    expect(accountsToSave([{ code: '', showroom: '10' }])).toMatchObject({ ok: false, message: 'Pick the account of each row, or remove the row.' });
    expect(accountsToSave([{ code: '900-R001', showroom: '10' }, { code: '900-R001', showroom: '11' }])).toMatchObject({ ok: false, message: '900-R001 is there twice: an account is kept to one showroom.' });
  });
});
