import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { monthEnd, monthStartOf } from '../../vendor/scm/lib/report-monthly';
import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { FAKE_BOOKS, fakeAnswer, fakeAging, fakeBalance, fakePeriod, fakePnl, fakePurchasing, fakeSales } from './board-report/boardReport.testutil';
import { inTurn } from './board-report/boardReportSources';
import { BoardReport } from './BoardReport';

const server = vi.hoisted(() => ({ asked: [] as string[], open: 0, most: 0, answer: (_address: string): unknown => null }));
const ask = vi.hoisted(() => async (address: string): Promise<unknown> => {
  server.asked.push(address);
  server.open += 1;
  server.most = Math.max(server.most, server.open);
  try {
    await Promise.resolve();
    const got = server.answer(address);
    if (got instanceof Error) throw got;
    return got;
  } finally { server.open -= 1; }
});
vi.mock('../../vendor/scm/lib/authed-fetch', async (orig) => ({ ...(await orig<object>()), authedFetch: ask }));
vi.mock('../../api/client', async (orig) => ({ ...(await orig<object>()), api: { get: ask } }));
vi.mock('../../auth/AuthContext', async (orig) => ({ ...(await orig<object>()), useAuth: () => ({ can: () => true, pageAccess: () => 'full', user: { id: 1 } }) }));

const MONTH = '2026-11';
const refusal = (message: string, status: number): Error => Object.assign(new Error(message), { status });

const open = (search = '') => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/scm/board-report${search}`]}><BoardReport /></MemoryRouter>
    </QueryClientProvider>,
  );
};
const page = (n: number): HTMLElement => document.querySelector<HTMLElement>(`[data-page="${n}"]`)!;
const settled = (words: string | RegExp) => waitFor(() => expect(screen.getByRole('status').textContent).toMatch(words), { timeout: 10_000 });
const figure = (n: number, row: string, col: string): string | null | undefined =>
  page(n).querySelector(`[data-row="${CSS.escape(row)}"] [data-col="${col}"]`)?.textContent;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T04:00:00Z') });
  Object.assign(server, { asked: [], open: 0, most: 0, answer: (address: string) => fakeAnswer(address, FAKE_BOOKS) });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('Board report', () => {
  it('reads sixteen answers one after another, for the last finished month, and names the company for service cases', async () => {
    open();
    await settled('Every figure read');
    expect(server.most).toBe(1);
    expect(document.querySelectorAll('[data-page]')).toHaveLength(8);
    expect(server.asked.filter((a) => a.includes('/reports/pnl'))).toEqual([
      '/accounting/reports/pnl?from=2026-11-01&to=2026-11-30', '/accounting/reports/pnl?from=2026-10-01&to=2026-10-31', '/accounting/reports/pnl?from=2025-11-01&to=2025-11-30',
    ]);
    expect(server.asked.find((a) => a.includes('quality-overview'))).toContain('fCompany=7');
  });

  it('prints the source reports’ figures to the sen', async () => {
    open();
    await settled('Every figure read');
    const pnl = fakePnl(MONTH, FAKE_BOOKS);
    const [bs, ar, ap, sales, po, p] = [fakeBalance(MONTH, FAKE_BOOKS), fakeAging('ar', MONTH), fakeAging('ap', MONTH), fakeSales(MONTH), fakePurchasing(MONTH), fakePeriod(MONTH, FAKE_BOOKS)];
    expect(figure(1, 'Net profit', 'now')).toBe(fmtSenPlain(p.actual!.netProfitSen));
    expect(figure(1, 'Net profit', 'before')).toBe(fmtSenPlain(fakePnl('2026-10', FAKE_BOOKS).totals.netProfitSen));
    expect(figure(1, 'Net profit', 'year')).toBe(fmtSenPlain(fakePnl('2025-11', FAKE_BOOKS).totals.netProfitSen));
    expect(figure(2, 'net:net', 'now')).toBe(fmtSenPlain(pnl.totals.netProfitSen));
    expect(figure(2, 'tot:expenses', 'before')).toBe(fmtSenPlain(fakePnl('2026-10', FAKE_BOOKS).totals.expensesSen));
    expect(figure(3, '2026-03', 'sales')).toBe(fmtSenPlain(fakePnl('2026-03', FAKE_BOOKS).totals.tradingIncomeSen));
    expect(figure(4, 'tot:assets', 'now')).toBe(fmtSenPlain(bs.totals.assetsSen));
    expect(within(page(5)).getAllByText(fmtSenPlain(p.cashFlow!.closingSen)).length).toBeGreaterThan(0);
    expect(figure(6, 'total', 'sen')).toBe(fmtSenPlain(sales.summary.total_amount_sen));
    const totals = [...page(7).querySelectorAll('[data-row="total"] [data-col="total"]')].map((x) => x.textContent);
    expect(totals).toEqual([fmtSenPlain(ar.totals.balanceSen), fmtSenPlain(ap.totals.balanceSen)]);
    expect(figure(8, 'total', 'raised')).toBe(fmtSenPlain(po.total.raised.sen));
  });

  it('a report that was not read says so and why on its page, and reads again on request; the others stay', async () => {
    let down = true;
    server.answer = (a) => (down && a.includes('balance-sheet?asOf=2026-11') ? refusal('ZZTEST the ledger is busy', 400)
      : a.includes('ap-aging') && down ? refusal('no', 403) : fakeAnswer(a, FAKE_BOOKS));
    open();
    await settled('2 of 16 could not be read');
    expect(within(page(4)).getByText('The Balance sheet could not be read.').parentElement?.textContent).toContain('ZZTEST the ledger is busy');
    expect(page(4).querySelector('[data-row="tot:assets"]')).toBeNull();
    expect(page(7).textContent).toContain('Your account may not open the report this comes from.');
    expect(within(page(1)).getByText('not read')).toBeTruthy();
    expect(figure(2, 'net:net', 'now')).toBe(fmtSenPlain(fakePnl(MONTH, FAKE_BOOKS).totals.netProfitSen));
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Read them again' }));
    await settled('Every figure read');
    expect(figure(4, 'tot:assets', 'now')).toBe(fmtSenPlain(fakeBalance(MONTH, FAKE_BOOKS).totals.assetsSen));
  });

  it('an answer for another month is refused, not printed under this one', async () => {
    const wrong = fakePnl('2026-10', FAKE_BOOKS);
    server.answer = (a) => (a.includes(`pnl?from=${monthStartOf(MONTH)}&to=${monthEnd(MONTH)}`) ? wrong : fakeAnswer(a, FAKE_BOOKS));
    open();
    await settled('1 of 16 could not be read');
    expect(page(2).textContent).toContain('The P&L answered for another period, so it is not shown.');
    expect(page(2).querySelector('[data-row="net:net"]')).toBeNull();
  });

  it('service cases are left out when the company cannot be told, never read for every company', async () => {
    server.answer = (a) => (a === '/api/companies' ? { companies: [{ id: 7, name: 'ZZTEST' }, { id: 8, name: 'ZZTEST Two' }], activeCompanyId: null } : fakeAnswer(a, FAKE_BOOKS));
    open();
    await settled('2 of 16 could not be read');
    expect(server.asked.some((a) => a.includes('quality-overview'))).toBe(false);
    expect(page(8).textContent).toContain('The company this report is for could not be told.');
  });

  it('a month before the books is named so, in the figures and in the columns', async () => {
    server.answer = (a) => fakeAnswer(a, { ...FAKE_BOOKS, booksFrom: '2026-09' });
    open();
    await settled('Every figure read');
    expect(figure(1, 'Net profit', 'year')).toBe('not in the books');
    expect(figure(3, '2026-03', 'sales')).toBe('not in the books');
    expect(page(2).querySelector('thead')?.textContent).toContain('11/2025 (not in the books)');
    expect(figure(2, 'net:net', 'year')).toBe('—');
  });

  it('picking a month reads that month and keeps none of the other’s figures', async () => {
    open('?month=2026-10');
    await settled('Every figure read');
    expect(figure(2, 'net:net', 'now')).toBe(fmtSenPlain(fakePnl('2026-10', FAKE_BOOKS).totals.netProfitSen));
    fireEvent.change(screen.getByRole('combobox', { name: 'Month' }), { target: { value: '2026-08' } });
    expect(page(2).querySelector('[data-row="net:net"]')).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Download PDF' }).disabled).toBe(true);
    await settled('Every figure read');
    expect(figure(2, 'net:net', 'now')).toBe(fmtSenPlain(fakePnl('2026-08', FAKE_BOOKS).totals.netProfitSen));
  });
});

describe('inTurn', () => {
  it('a read given up while it waits is never sent, and does not hold the next one', async () => {
    const sent: string[] = [];
    const gone = new AbortController();
    const live = new AbortController().signal;
    const first = inTurn(live, async () => { sent.push('first'); });
    const second = inTurn(gone.signal, async () => { sent.push('second'); });
    const third = inTurn(live, async () => { sent.push('third'); });
    gone.abort();
    await first;
    await expect(second).rejects.toThrow('no longer needed');
    await third;
    expect(sent).toEqual(['first', 'third']);
  });
});
