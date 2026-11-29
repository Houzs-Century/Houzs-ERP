import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deliverPdfBlob } from './pdf-common';

let openSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () => 'blob:http://erp/abc';
  (URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => {};
  openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
});
afterEach(() => {
  vi.useRealTimers();
  openSpy.mockRestore();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

const pdf = () => new Blob(['%PDF'], { type: 'application/pdf' });
const viewer = () => document.body.querySelector('[role="dialog"]') as HTMLElement | null;
const buttonNamed = (label: string) =>
  [...document.body.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement;
const stubFrame = (print: () => void) => {
  const frame = document.body.querySelector('iframe') as HTMLIFrameElement;
  Object.defineProperty(frame, 'contentWindow', { value: { print, focus: vi.fn() }, configurable: true });
  return frame;
};

describe('the in-app PDF viewer', () => {
  it('the viewer shows the named path, so the browser saves the document by its name', async () => {
    const put = vi.fn(async () => {});
    vi.stubGlobal('caches', { open: async () => ({ keys: async () => [], delete: vi.fn(), put }) });
    vi.stubGlobal('fetch', async () => new Response('', { headers: { 'x-houzs-print-preview': '1' } }));
    Object.defineProperty(navigator, 'serviceWorker', { value: { controller: {} }, configurable: true });
    deliverPdfBlob(pdf(), 'TC-SO-2611-018.pdf', 'preview');
    await vi.advanceTimersByTimeAsync(0);
    expect(document.body.querySelector('iframe')?.getAttribute('src')).toBe('/print-preview/TC-SO-2611-018.pdf');
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  it("'print' shows the PDF in the ERP and asks for the dialog once the viewer loaded", async () => {
    deliverPdfBlob(pdf(), 'payment-corrections-2026-09.pdf', 'print');
    await vi.advanceTimersByTimeAsync(0);
    expect(openSpy).not.toHaveBeenCalled();
    expect(viewer()?.getAttribute('aria-label')).toBe('payment-corrections-2026-09');
    const print = vi.fn();
    const frame = stubFrame(print);
    expect(frame.getAttribute('src')).toBe('blob:http://erp/abc');
    expect(frame.style.width).toBe('100%');

    frame.dispatchEvent(new Event('load'));
    expect(print).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(print).toHaveBeenCalledTimes(1);
    buttonNamed('Print').click();
    expect(print).toHaveBeenCalledTimes(2);
  });

  it('a viewer that refuses does not throw out of the overlay', async () => {
    deliverPdfBlob(pdf(), 'x.pdf', 'print');
    await vi.advanceTimersByTimeAsync(0);
    const frame = stubFrame(() => { throw new Error('not ready'); });
    frame.dispatchEvent(new Event('load'));
    expect(() => vi.advanceTimersByTime(400)).not.toThrow();
  });

  it("'preview' opens the same viewer without asking for the dialog", () => {
    deliverPdfBlob(pdf(), 'x.pdf', 'preview');
    expect(openSpy).not.toHaveBeenCalled();
    const print = vi.fn();
    stubFrame(print).dispatchEvent(new Event('load'));
    vi.advanceTimersByTime(1000);
    expect(print).not.toHaveBeenCalled();
  });

  it('Esc closes only the viewer and restores page scroll', () => {
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    deliverPdfBlob(pdf(), 'x.pdf', 'preview');
    expect(document.body.style.overflow).toBe('hidden');
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(viewer()).toBeNull();
    expect(outer).not.toHaveBeenCalled();
    expect(document.body.style.overflow).toBe('');
    document.removeEventListener('keydown', outer);
  });

  describe('the server-parked copy (the viewer Download and Ctrl+S save a real PDF by name)', () => {
    const PARKED = '/api/public/print-preview/0123456789abcdef0123456789abcdef/VNB9058-2026-11-24.pdf';
    beforeEach(() => { localStorage.setItem('auth:token', 'tok'); });
    afterEach(() => {
      localStorage.removeItem('auth:token');
      vi.unstubAllGlobals();
    });

    it('uploads the PDF with the session and shows the returned URL', async () => {
      const fetchMock = vi.fn(async () => Response.json({ path: PARKED }, { status: 201 }));
      vi.stubGlobal('fetch', fetchMock);
      const blob = pdf();
      deliverPdfBlob(blob, 'VNB9058-2026-11-24.pdf', 'preview');
      await vi.advanceTimersByTimeAsync(0);
      expect(document.body.querySelector('iframe')?.getAttribute('src')).toBe(PARKED);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('/api/print-preview?filename=VNB9058-2026-11-24.pdf');
      expect(init.method).toBe('POST');
      expect(init.body).toBe(blob);
      expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok');
    });

    it("'print' still opens the dialog once the parked URL has loaded", async () => {
      vi.stubGlobal('fetch', async () => Response.json({ path: PARKED }, { status: 201 }));
      deliverPdfBlob(pdf(), 'VNB9058-2026-11-24.pdf', 'print');
      await vi.advanceTimersByTimeAsync(0);
      const print = vi.fn();
      const frame = stubFrame(print);
      expect(frame.getAttribute('src')).toBe(PARKED);
      frame.dispatchEvent(new Event('load'));
      vi.advanceTimersByTime(400);
      expect(print).toHaveBeenCalledTimes(1);
    });

    it('New tab opens the same parked URL without a second upload', async () => {
      const fetchMock = vi.fn(async () => Response.json({ path: PARKED }, { status: 201 }));
      vi.stubGlobal('fetch', fetchMock);
      const replace = vi.fn();
      openSpy.mockReturnValue({ location: { replace } } as unknown as Window);
      deliverPdfBlob(pdf(), 'VNB9058-2026-11-24.pdf', 'preview');
      buttonNamed('New tab').click();
      await vi.advanceTimersByTimeAsync(0);
      expect(replace).toHaveBeenCalledWith(PARKED);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('a failed upload falls back to the in-browser copy', async () => {
      vi.stubGlobal('fetch', async () => new Response('nope', { status: 500 }));
      deliverPdfBlob(pdf(), 'x.pdf', 'preview');
      await vi.advanceTimersByTimeAsync(0);
      expect(document.body.querySelector('iframe')?.getAttribute('src')).toBe('blob:http://erp/abc');
    });

    it('a path the server did not mint is never shown', async () => {
      vi.stubGlobal('fetch', async () => Response.json({ path: 'https://evil.example/x.pdf' }, { status: 201 }));
      deliverPdfBlob(pdf(), 'x.pdf', 'preview');
      await vi.advanceTimersByTimeAsync(0);
      expect(document.body.querySelector('iframe')?.getAttribute('src')).toBe('blob:http://erp/abc');
    });
  });

  it('New tab is the one route that opens a tab', () => {
    deliverPdfBlob(pdf(), 'x.pdf', 'preview');
    buttonNamed('New tab').click();
    expect(openSpy).toHaveBeenCalledWith('', '_blank');
  });
});
