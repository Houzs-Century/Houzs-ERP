import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AUTH_TOKEN_KEY } from '../../../lib/authToken';
import { authedFetch } from '../lib/authed-fetch';
import { POSTAGE_HELD_RELOADS_DO, settleDoLineWrites, tellPostageHeldOnce } from '../lib/postage-held-dialog';
import { registerDialogService } from '../lib/dialog-service';
import { lineWriteFailure, lineWriteSaveMessage } from '../lib/line-write-failures';
import { postageHeldTitle } from '../lib/postage-held';
import { NotifyProvider, useNotify } from './NotifyDialog';

const dos = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `id-${i}`, doNumber: `HC-DO-2612-10${i}` }));
const refuse = (n: number, item = 'Pillow 10025') => vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response(
  JSON.stringify({ error: 'held_for_postage', message: 'server text', companyId: 2, item, qty: n, waitingDos: dos(n) }), { status: 409 })));

const Screen = () => {
  const notify = useNotify();
  registerDialogService({ notify, confirm: () => Promise.resolve(false) });
  const save = () => authedFetch('/delivery-orders-mfg/x/status', { method: 'PATCH', body: '{"status":"LOADED"}' })
    .catch((e: Error) => { document.title = e.message; return notify({ title: 'Status update failed', body: e.message, tone: 'error' }); });
  return <button type="button" onClick={() => { void save(); }}>save</button>;
};
const press = async () => {
  render(<NotifyProvider><Screen /></NotifyProvider>);
  fireEvent.click(screen.getByText('save'));
  await screen.findByRole('dialog');
};
const links = () => screen.getAllByRole('link').map((a) => a.getAttribute('href'));

beforeEach(() => {
  sessionStorage.clear();
  localStorage.setItem(AUTH_TOKEN_KEY, 'test-token');
  document.title = '';
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('goods set aside for postage', () => {
  test.each([['desktop', false], ['phone', true]])('%s: two DOs first, Show more reveals the rest, each opens its DO', async (_name, phone) => {
    if (phone) sessionStorage.setItem('hz_force_mobile', '1');
    refuse(5);
    await press();
    expect(screen.getByRole('dialog').textContent).toContain('5 Pillow 10025 set aside for postage');
    expect(links()).toEqual(['/scm/delivery-orders/id-0?company=2', '/scm/delivery-orders/id-1?company=2']);
    fireEvent.click(screen.getByText('Show 3 more'));
    expect(links()).toHaveLength(5);
    fireEvent.click(screen.getByText('Show less'));
    expect(links()).toHaveLength(2);
    expect(screen.queryAllByText('Open')).toHaveLength(phone ? 2 : 0);
  });

  test('one or two DOs need no Show more', async () => {
    refuse(1);
    await press();
    expect(links()).toHaveLength(1);
    expect(screen.queryByText(/^Show/)).toBeNull();
    expect(screen.getByRole('dialog').textContent).toContain('This postage DO is waiting');
  });

  test('after OK the caller still fails, and its own dialog does not say it twice', async () => {
    refuse(3);
    await press();
    expect(document.title).toBe('');
    fireEvent.click(screen.getByText('OK'));
    await waitFor(() => expect(document.title).toBe('The goods are set aside for postage.'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  describe('a save of several lines', () => {
    const saveLines = (sequential: boolean) => {
      const items = ['Pillow', 'Bolster', 'Pillow'];
      vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
        const item = items[Number(init?.body)] ?? '';
        return Promise.resolve(new Response(JSON.stringify({ error: 'held_for_postage', companyId: 2, item, qty: 3, waitingDos: dos(3) }), { status: 409 }));
      });
      const one = (i: number): Promise<string> => authedFetch<string>('/mfg-sales-orders/HC-SO-1/items/y', { method: 'PATCH', body: String(i) }).catch((e: Error) => e.message);
      return tellPostageHeldOnce(async () => {
        if (!sequential) return Promise.all(items.map((_, i) => one(i)));
        const said: string[] = [];
        for (const i of items.keys()) said.push(await one(i));
        return said;
      }, null);
    };

    test.each([['together (desktop)', false], ['one after another (phone)', true]])('lines sent %s end in one dialog that names each item once', async (_name, sequential) => {
      render(<NotifyProvider><Screen /></NotifyProvider>);
      const saved = saveLines(sequential);
      const dialog = await screen.findByRole('dialog');
      expect(dialog.textContent).toContain("Can't save these changes");
      expect(screen.getAllByText('3 Pillow')).toHaveLength(1);
      expect(screen.getAllByText('3 Bolster')).toHaveLength(1);
      expect(links()).toHaveLength(4);
      fireEvent.click(screen.getAllByText('Show 1 more')[0]!);
      expect(links()).toHaveLength(5);
      fireEvent.click(screen.getByText('OK'));
      expect(await saved).toHaveLength(3);
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const held = () => { refuse(1); return authedFetch('/delivery-orders-mfg/x/items/y', { method: 'PATCH', body: '{}' }); };
    test.each<[string, () => Promise<unknown>[], string]>([
      ['only held lines', () => [held()], 'held'],
      ['a held line and a saved one', () => [held(), Promise.resolve()], 'held'],
      ['a held line and one that failed for another reason', () => [held(), Promise.reject(new Error('offline'))], 'offline'],
      ['a held line, a saved one and one that failed for another reason', () => [held(), Promise.resolve(), Promise.reject(new Error('offline'))], 'offline'],
    ])('a DO edit with %s', async (_name, writes, end) => {
      render(<NotifyProvider><Screen /></NotifyProvider>);
      const reload = vi.fn();
      const saved = settleDoLineWrites(writes(), reload).then((all) => all ? 'saved' : 'held', (e: Error) => e.message);
      expect((await screen.findByRole('dialog')).textContent).toContain(POSTAGE_HELD_RELOADS_DO);
      expect(reload).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('OK'));
      expect(await saved).toBe(end);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    test('a DO edit with nothing set aside keeps what was typed', async () => {
      const reload = vi.fn();
      expect(await settleDoLineWrites([Promise.resolve()], reload)).toBe(true);
      await expect(settleDoLineWrites([Promise.reject(new Error('offline'))], reload)).rejects.toThrow('offline');
      expect(reload).not.toHaveBeenCalled();
    });

    test('nothing set aside: no dialog, and a failure of the save still reaches the caller', async () => {
      render(<NotifyProvider><Screen /></NotifyProvider>);
      expect(await tellPostageHeldOnce(() => Promise.resolve(1), null)).toBe(1);
      await expect(tellPostageHeldOnce(() => Promise.reject(new Error('offline')), null)).rejects.toThrow('offline');
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  test('a save of several lines says that saving again will not help', async () => {
    refuse(1);
    await press();
    const failed = authedFetch('/mfg-sales-orders/HC-SO-1/items/y', { method: 'PATCH', body: '{}' }).catch((e: unknown) => lineWriteSaveMessage([lineWriteFailure('PILLOW', e)]));
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain("Can't save this change"));
    fireEvent.click(screen.getByText('OK'));
    const said = await failed;
    expect(said).toContain('Saving again will not help');
    expect(said).not.toContain('Nothing was saved');
  });

  test.each([
    ['PATCH', '/delivery-orders-mfg/x/status', "Can't confirm this DO"],
    ['POST', '/delivery-orders-mfg/from-sos', "Can't create this DO"],
    ['POST', '/delivery-orders-mfg/x/items', "Can't save this change"],
    ['PATCH', '/mfg-sales-orders/HC-SO-1/items/y', "Can't save this change"],
  ])('%s %s', (method, path, title) => {
    expect(postageHeldTitle(method, path)).toBe(title);
  });
});
