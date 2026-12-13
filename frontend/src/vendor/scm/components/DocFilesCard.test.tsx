/* The Files card (owner 2026-12-03: attach excel 和 word, 不需要OCR, attach
   就好): only a card with `takesOffice` offers Excel / Word in its picker; an
   Office file is labelled by kind and downloads under its own name, while a
   PDF or image still opens in a tab. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PvFile } from '../lib/payment-voucher-queries';

const openLoadedTab = vi.fn(async (load: () => Promise<string>) => { await load(); });
vi.mock('../../../lib/openLoadedTab', () => ({ openLoadedTab: (load: () => Promise<string>) => openLoadedTab(load) }));
vi.mock('./ConfirmDialog', () => ({ useConfirm: () => vi.fn() }));
vi.mock('./NotifyDialog', () => ({ useNotify: () => vi.fn() }));

const { DocFilesCard } = await import('./DocFilesCard');

const file = (over: Partial<PvFile>): PvFile => ({
  id: 'f1', file_name: 'bill.pdf', mime: 'application/pdf', size_bytes: 2048, sort_no: 1, created_at: '2026-12-03T01:00:00Z', ...over,
});

const renderCard = (files: PvFile[], takesOffice: boolean, openUrl = vi.fn(async (id: string) => ({ url: `blob:test/${id}` }))) => {
  render(
    <DocFilesCard
      files={files} canWrite locked={false} closed={false}
      lockedNote="" emptyNote="No files." removeBody="" attachAriaLabel="Attach voucher files"
      takesOffice={takesOffice} uploading={false} removing={false}
      onUpload={vi.fn()} onRemove={vi.fn()} openUrl={openUrl}
    />,
  );
  return openUrl;
};

const clicked: Array<{ href: string; download: string }> = [];
beforeEach(() => {
  openLoadedTab.mockClear();
  clicked.length = 0;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({ href: this.href, download: this.download });
  });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('DocFilesCard — Excel and Word', () => {
  it('only a card that takes Office files offers them in the picker', () => {
    renderCard([], true);
    const accept = (screen.getByLabelText('Attach voucher files') as HTMLInputElement).accept.split(',');
    expect(accept).toEqual(expect.arrayContaining(['application/pdf', 'image/jpeg', '.xlsx', '.xls', '.docx', '.doc']));
  });

  it('a card that does not take them keeps images and PDF only', () => {
    renderCard([], false);
    expect((screen.getByLabelText('Attach voucher files') as HTMLInputElement).accept).toBe('image/jpeg,image/png,image/webp,application/pdf');
  });

  it('an Excel file is labelled Excel and downloads under its own name, no tab', async () => {
    const openUrl = renderCard([file({ id: 'x1', file_name: 'Quotation March.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })], true);
    expect(screen.getByText(/^Excel ·/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(clicked).toEqual([{ href: 'blob:test/x1', download: 'Quotation March.xlsx' }]));
    expect(openUrl).toHaveBeenCalledWith('x1');
    expect(openLoadedTab).not.toHaveBeenCalled();
  });

  it('a Word file is labelled Word; a PDF still opens in a tab', async () => {
    renderCard([
      file({ id: 'w1', file_name: 'letter.doc', mime: 'application/msword', sort_no: 1 }),
      file({ id: 'p1', file_name: 'bill.pdf', mime: 'application/pdf', sort_no: 2 }),
    ], true);
    expect(screen.getByText(/^Word ·/)).toBeTruthy();
    expect(screen.getByText(/^PDF ·/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    await waitFor(() => expect(openLoadedTab).toHaveBeenCalledTimes(1));
    expect(clicked).toEqual([]);
  });
});
