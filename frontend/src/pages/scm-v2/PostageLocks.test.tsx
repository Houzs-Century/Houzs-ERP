import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firmWords, lockedForWords, lockStage, searchLocks, shortWords, type PostageLock } from '../../vendor/scm/lib/postage-locks';

const h = vi.hoisted(() => ({ erp: vi.fn() }));
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: h.erp }));

import { MobilePostagePlanning } from '../../mobile/MobilePostagePlanning';
import { PostagePlanningTab } from './PostagePlanningTab';

const lock = (soNumber: string, over: Partial<PostageLock>): PostageLock => ({
  soNumber, version: 4, customerName: `Customer ${soNumber}`, phone: '0123456789', lockedAt: '2026-12-26T02:00:00.000Z', lockedDays: 4, overdue: false, stage: 'NO_REPLY',
  deliveryDate: '2027-01-02', firm: true, onHold: false, noProcessingDate: false, withLorry: false, draftParcels: [],
  items: [{ itemCode: 'PIL-1', description: 'Latex Pillow', qty: 2, held: 2 }], ...over,
});
let locks: PostageLock[];
let loadFails: boolean;
let release: (soNumbers: string[]) => { done: string[]; refused: Array<{ soNumber: string; message: string }> };
let sent: unknown[];
let at: string;

const Where = () => { at = useLocation().search; return null; };
const show = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const SCREENS = [
  ['desktop', 'locked-row', (may: boolean) => show(<MemoryRouter initialEntries={['/scm/delivery-planning?state=POSTAGE']}><Where /><PostagePlanningTab rows={[]} error={null} onRetry={() => {}} ticked={new Set()} onTick={() => {}} canConvert={may} /></MemoryRouter>)],
  ['phone', 'm-locked', (may: boolean) => show(<MobilePostagePlanning canConvert={may} onBack={() => {}} onOpenSo={() => {}} />)],
] as const;
const toLocked = async () => fireEvent.click(await screen.findByRole('button', { name: /^Stock locked \(\d/ }));
const ask = async (...soNumbers: string[]) => {
  await toLocked();
  for (const n of soNumbers) fireEvent.click(await screen.findByLabelText(`Select ${n}`));
  fireEvent.click(screen.getByRole('button', { name: `Release stock (${soNumbers.length})` }));
  return within(screen.getByRole('dialog'));
};

beforeEach(() => {
  locks = [lock('SO-1', { lockedDays: 12, overdue: true, lockedAt: '2026-12-18T02:00:00.000Z' }), lock('SO-2', { version: 7 }), lock('SO-3', { withLorry: true })];
  loadFails = false;
  release = (soNumbers) => ({ done: soNumbers, refused: [] });
  sent = [];
  h.erp.mockReset().mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
    if (path === '/delivery-planning/postage') return { rows: [], regions: [{ key: 'KL', label: 'KL/SEL' }] };
    if (path === '/delivery-orders-mfg/postage-locks') { if (loadFails) throw new Error('Server busy'); return { locks, maxDays: 7 }; }
    if (path === '/delivery-orders-mfg/postage-locks/release') {
      const body = JSON.parse(init!.body!) as { salesOrders: Array<{ soNumber: string; version: number }> };
      sent.push(body);
      const answer = release(body.salesOrders.map((s) => s.soNumber));
      locks = locks.filter((l) => !answer.done.includes(l.soNumber));
      return answer;
    }
    throw new Error(`unexpected ${path}`);
  });
});
afterEach(cleanup);

describe.each(SCREENS)('Stock locked on the %s', (name, row, open) => {
  it('counts the locked SOs on the switch, with the overdue ones in red, and opens the list', async () => {
    open(true);
    const button = await screen.findByRole('button', { name: /^Stock locked \(3\)/ });
    expect(within(button).getByTitle('Locked for more than 7 days').textContent).toBe('1');
    expect(screen.queryAllByTestId(row)).toHaveLength(0);
    fireEvent.click(button);
    expect(screen.getAllByTestId(row).map((r) => /SO-\d/.exec(r.textContent!)![0])).toEqual(['SO-1', 'SO-2', 'SO-3']);
    expect(screen.getByText('3 SOs, 1 locked for more than 7 days')).toBeTruthy();
    const first = screen.getAllByTestId(row)[0]!;
    for (const words of ['12 days', 'since 2026/12/18', 'No reply', 'Latex Pillow x2', '2027/01/02', 'No other SO can take it']) expect(first.textContent).toContain(words);
    if (name === 'desktop') expect(at).toBe('?state=POSTAGE&postage=locked');
    fireEvent.click(screen.getByRole('button', { name: /^To post/ }));
    expect(screen.queryAllByTestId(row)).toHaveLength(0);
    if (name === 'desktop') expect(at).toBe('?state=POSTAGE');
  });

  it('sends the version staff saw, then closes and refreshes the list', async () => {
    open(true);
    const dialog = await ask('SO-1', 'SO-2');
    expect(dialog.getByText('Release the stock of 2 SOs?')).toBeTruthy();
    expect(dialog.getByRole('region', { name: 'SO-1' }).textContent).toContain('Latex Pillow x2, locked 12 days');
    expect(sent).toEqual([]);
    fireEvent.click(dialog.getByRole('button', { name: 'Release stock' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toEqual([{ salesOrders: [{ soNumber: 'SO-1', version: 4 }, { soNumber: 'SO-2', version: 7 }] }]);
    await waitFor(() => expect(screen.getAllByTestId(row)).toHaveLength(1));
    expect(screen.queryByRole('button', { name: /^Release stock/ })).toBeNull();
  });

  it('releases nothing when staff keep the lock', async () => {
    open(true);
    fireEvent.click((await ask('SO-1')).getByRole('button', { name: 'Keep locked' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent).toEqual([]);
    expect(screen.getByRole('button', { name: 'Release stock (1)' })).toBeTruthy();
  });

  it('warns that an SO with a lorry delivery may keep its stock', async () => {
    open(true);
    const dialog = await ask('SO-2', 'SO-3');
    expect(dialog.getByRole('region', { name: 'SO-3' }).textContent).toContain('still has a lorry delivery');
    expect(dialog.getByRole('region', { name: 'SO-2' }).textContent).not.toContain('lorry');
  });

  it('names the SO that stayed locked and why, and does not send it again', async () => {
    release = () => ({ done: ['SO-1'], refused: [{ soNumber: 'SO-2', message: 'SO-2 was changed after this list was loaded.' }] });
    open(true);
    const dialog = await ask('SO-1', 'SO-2');
    fireEvent.click(dialog.getByRole('button', { name: 'Release stock' }));
    expect(await dialog.findByText('1 SO not released')).toBeTruthy();
    expect(dialog.getByText('1 SO released.')).toBeTruthy();
    expect(dialog.getByRole('alert').textContent).toBe('SO-2 was changed after this list was loaded.');
    expect(dialog.queryByRole('button', { name: 'Release stock' })).toBeNull();
    fireEvent.click(dialog.getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it('does not claim that nothing was released when the answer is lost, and lets staff try again', async () => {
    release = () => { throw new Error('No connection'); };
    open(true);
    const dialog = await ask('SO-1');
    fireEvent.click(dialog.getByRole('button', { name: 'Release stock' }));
    expect((await dialog.findByRole('alert')).textContent).toBe('The release was not confirmed. No connection Check the list before you try again.');
    release = (n) => ({ done: n, refused: [] });
    fireEvent.click(dialog.getByRole('button', { name: 'Release stock' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows the list but no release to someone who may not manage DOs', async () => {
    open(false);
    await toLocked();
    expect(screen.getAllByTestId(row)).toHaveLength(3);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('tells a failed load apart from an empty list', async () => {
    loadFails = true;
    open(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Stock locked' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Server busy');
    expect(screen.queryByText('No stock is locked for postage.')).toBeNull();
    loadFails = false;
    locks = [];
    fireEvent.click(screen.getByText('Try again'));
    expect(await screen.findByText('No stock is locked for postage.')).toBeTruthy();
  });
});

describe('the words of a locked SO', () => {
  it.each([[null, 'Start not recorded'], [0, 'Today'], [1, '1 day'], [12, '12 days']])('locked for %s', (lockedDays, words) => { expect(lockedForWords({ lockedDays })).toBe(words); });
  it.each([['NO_REPLY', 'No reply', 'grey'], ['TO_UPDATE', 'Address to update', 'red'], ['CONVERTED', 'Not confirmed by customer', 'amber'], ['CONFIRMED', 'Confirmed', 'green']] as const)('%s', (stage, label, tone) => { expect(lockStage({ stage })).toEqual({ label, tone }); });
  it.each([
    [{ firm: true }, 'No other SO can take it'], [{ firm: false }, 'An SO due earlier can still take it'],
    [{ firm: false, onHold: true }, 'SO is on hold, so no stock is kept for it'], [{ firm: false, noProcessingDate: true }, 'SO has no Processing Date, so no stock is kept for it'],
  ])('%o', (over, words) => { expect(firmWords(lock('SO-1', over))).toBe(words); });
  it.each([[2, null], [1, 'only 1 in stock'], [0, 'none in stock']])('%s of 2 held', (held, words) => { expect(shortWords({ qty: 2, held })).toBe(words); });
  it.each(['so-1', 'customer so', '0123', 'pil-1', 'latex'])('finds an SO by %s', (term) => { expect(searchLocks([lock('SO-1', {})], term)).toHaveLength(1); });
  it('leaves out what does not match', () => { expect(searchLocks([lock('SO-1', {})], 'bolster')).toEqual([]); });
});
