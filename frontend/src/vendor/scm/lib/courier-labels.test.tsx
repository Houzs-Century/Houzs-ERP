import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parcel } from './courier-parcels.fixture';

const h = vi.hoisted(() => ({ post: vi.fn(), notify: vi.fn(), confirm: vi.fn(), pdf: vi.fn() }));
vi.mock('../../../lib/tmsClient', () => ({ tms: { post: h.post } }));
vi.mock('./dialog-service', () => ({ serviceNotify: h.notify, serviceConfirm: h.confirm }));
vi.mock('./pdf-common', () => ({ deliverPdfBlob: h.pdf }));

import { canPrintLabel, labelWords, printAnywayQuestion, usePrintLabels, type LabelFile, type Labels, type NotPrinted } from './courier-labels';

const file = (...doIds: string[]): LabelFile => ({ courier: 'SPX', contentType: 'application/pdf', base64: btoa(`%PDF ${doIds.join()}`), doIds });
const no = (doId: string, over: Partial<NotPrinted> = {}): NotPrinted => ({ doId, doNumber: `HC-DO-${doId}`, message: 'This parcel is cancelled, so it has no label.', canPrintAnyway: false, ...over });
const maybe = (doId: string) => no(doId, { message: 'SPX has not confirmed the cancel yet.', canPrintAnyway: true });
const labels = (files: LabelFile[], notPrinted: NotPrinted[] = []): Labels => ({ files, notPrinted });

const onReady = vi.fn();
const hook = () => renderHook(() => usePrintLabels(onReady), { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider> });
const print = (at: ReturnType<typeof hook>, ...doIds: string[]) => act(() => { at.result.current.print(doIds); });

beforeEach(() => { h.post.mockReset(); h.notify.mockReset(); h.confirm.mockReset(); h.pdf.mockReset(); onReady.mockReset(); });

it('prints only a live parcel with a tracking number', () => {
  expect(canPrintLabel(parcel({}))).toBe(true);
  expect(canPrintLabel(parcel({ trackingNo: null }))).toBe(false);
  expect(canPrintLabel(parcel({ status: 'CANCELLED' }))).toBe(false);
  expect(canPrintLabel(parcel({ doStatus: 'CANCELLED' }))).toBe(false);
});

it('names at most 8 parcels in the question, so its buttons stay on the screen', () => {
  const { title, body } = printAnywayQuestion(Array.from({ length: 10 }, (_, i) => maybe(String(i))));
  expect(title).toBe('10 parcels may still be cancelled');
  expect(body.match(/HC-DO-/g)).toHaveLength(8);
  expect(body).toContain('And 2 more.');
});

describe('printing labels', () => {
  it('opens the file in the print dialog and keeps the reasons of the others', async () => {
    h.post.mockResolvedValue(labels([file('a')], [no('b')]));
    const at = hook();
    print(at, 'a', 'b');
    await waitFor(() => expect(h.pdf).toHaveBeenCalledOnce());
    expect(h.post).toHaveBeenCalledExactlyOnceWith('/parcels/labels', { doIds: ['a', 'b'], printAnyway: false }, { idempotencyKey: null });
    const [blob, name, action] = h.pdf.mock.calls[0] as [Blob, string, string];
    expect([blob.size, blob.type, name, action]).toEqual(['%PDF a'.length, 'application/pdf', 'SPX labels.pdf', 'print']);
    expect(labelWords(at.result.current.labels!)).toMatchObject({ title: '1 label ready to print, 1 without a label.', problems: [{ name: 'HC-DO-b', text: 'This parcel is cancelled, so it has no label.' }] });
    expect(h.confirm).not.toHaveBeenCalled();
    expect(onReady).toHaveBeenCalledOnce();
  });

  it('asks first about a parcel that may still be cancelled, and sends only that one again', async () => {
    h.post.mockResolvedValueOnce(labels([file('a')], [maybe('b'), no('c')])).mockResolvedValueOnce(labels([file('b')]));
    h.confirm.mockResolvedValue(true);
    const at = hook();
    print(at, 'a', 'b', 'c');
    await waitFor(() => expect(at.result.current.labels).toEqual(labels([file('a'), file('b')], [no('c')])));
    expect(h.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: '1 parcel may still be cancelled', body: expect.stringContaining('HC-DO-b: SPX has not confirmed the cancel yet.') as string }));
    expect(h.post).toHaveBeenLastCalledWith('/parcels/labels', { doIds: ['b'], printAnyway: true }, { idempotencyKey: null });
  });

  it('leaves the parcel out when staff say no', async () => {
    h.post.mockResolvedValue(labels([], [maybe('b')]));
    h.confirm.mockResolvedValue(false);
    const at = hook();
    print(at, 'b');
    await waitFor(() => expect(at.result.current.labels?.notPrinted).toEqual([maybe('b')]));
    expect(h.post).toHaveBeenCalledOnce();
    expect(h.pdf).not.toHaveBeenCalled();
  });

  it('keeps the labels it has when the second call fails, and lists the parcel with the reason', async () => {
    h.post.mockResolvedValueOnce(labels([file('a')], [maybe('b')])).mockRejectedValueOnce(new Error('Network error.'));
    h.confirm.mockResolvedValue(true);
    const at = hook();
    print(at, 'a', 'b');
    await waitFor(() => expect(at.result.current.labels?.notPrinted).toMatchObject([{ doId: 'b', message: 'Network error.' }]));
    expect(h.pdf).toHaveBeenCalledOnce();
  });

  it('gives each file its own button, and prints the one that is pressed', async () => {
    h.post.mockResolvedValue(labels([file('a', 'b'), file('c')]));
    const at = hook();
    print(at, 'a', 'b', 'c');
    await waitFor(() => expect(h.pdf).toHaveBeenCalledOnce());
    expect(labelWords(at.result.current.labels!).buttons).toEqual(['Print labels 1-2', 'Print label 3']);
    act(() => at.result.current.printFile(1));
    expect(h.pdf).toHaveBeenLastCalledWith(expect.any(Blob), 'SPX labels 2 of 2.pdf', 'print');
  });

  it('shows a failure', async () => {
    h.post.mockRejectedValue(new Error('Courier is not available yet, please contact IT.'));
    print(hook(), 'a');
    await waitFor(() => expect(h.notify).toHaveBeenCalledExactlyOnceWith({ title: 'The labels were not printed', body: 'Courier is not available yet, please contact IT.', tone: 'error' }));
    expect(onReady).not.toHaveBeenCalled();
  });

  it('says that nothing was changed when no answer came, not that something may be saved', async () => {
    const lost = Object.assign(new Error('We could not confirm whether it saved. Please refresh and check before trying again.'), { transient: true, code: null });
    const body = 'No label arrived. Nothing was changed, so it is safe to print again.';
    h.post.mockRejectedValueOnce(lost);
    print(hook(), 'a');
    await waitFor(() => expect(h.notify).toHaveBeenCalledExactlyOnceWith({ title: 'The labels were not printed', body, tone: 'error' }));
    h.post.mockResolvedValueOnce(labels([], [maybe('b')])).mockRejectedValueOnce(lost);
    h.confirm.mockResolvedValue(true);
    const at = hook();
    print(at, 'b');
    await waitFor(() => expect(at.result.current.labels?.notPrinted).toMatchObject([{ doId: 'b', message: body }]));
  });

  it('forgets the files when one of their parcels may be cancelled, and only then', async () => {
    h.post.mockResolvedValue(labels([file('a', 'b')], [no('c')]));
    const at = hook();
    print(at, 'a', 'b', 'c');
    await waitFor(() => expect(at.result.current.labels).not.toBeNull());
    act(() => at.result.current.forgetFilesWith('c'));
    expect(at.result.current.labels).not.toBeNull();
    act(() => at.result.current.forgetFilesWith('b'));
    expect(at.result.current.labels).toBeNull();
  });

  it('prints nothing after staff left the page, and says so', async () => {
    let arrive: (l: Labels) => void = () => {};
    h.post.mockReturnValue(new Promise<Labels>((resolve) => { arrive = resolve; }));
    const at = hook();
    print(at, 'a');
    await waitFor(() => expect(h.post).toHaveBeenCalledOnce());
    at.unmount();
    arrive(labels([file('a')]));
    await waitFor(() => expect(h.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'The labels were not printed' })));
    expect(h.pdf).not.toHaveBeenCalled();
  });
});
