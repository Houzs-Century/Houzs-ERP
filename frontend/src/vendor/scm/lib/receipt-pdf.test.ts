
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { pdfHost, setPdfHost } from '../../../../../shared/src/vendor/scm/lib/pdf-host';
import { DEFAULT_BRANDING, clearBrandingLogoCache, setBrandingCache } from '../../../lib/branding';
import type { ReceiptPdfData } from './receipt-pdf';

const delivered: Array<{ doc: import('jspdf').jsPDF; name: string }> = [];
vi.mock('./pdf-common', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pdf-common')>()),
  deliverPdf: (doc: import('jspdf').jsPDF, name: string) => { delivered.push({ doc, name }); },
}));

type JsPdf = import('jspdf').jsPDF;
type TextDraw = { text: string; y: number };
function captureTextDraws(doc: JsPdf): TextDraw[] {
  const draws: TextDraw[] = [];
  const original = doc.text.bind(doc);
  vi.spyOn(doc, 'text').mockImplementation(((...args: Parameters<typeof doc.text>) => {
    const [value, , y] = args;
    if (typeof y === 'number') {
      const lines = Array.isArray(value) ? value.map(String) : [String(value)];
      for (const line of lines) draws.push({ text: line.trim(), y });
    }
    return original(...args);
  }) as typeof doc.text);
  return draws;
}
afterEach(() => {
  setBrandingCache({ ...DEFAULT_BRANDING }, 'HOUZS');
  clearBrandingLogoCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delivered.length = 0;
});

const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const OR: ReceiptPdfData = {
  or_number: '2990-HOR-2610-031', status: 'FORMAL', doc_no: '2990-SO-2610-011', customer_name: 'Larding Chen',
  method: 'transfer', amount_sen: 111_500, paid_at: '2026-10-13', issued_at: '2026-10-14T02:00:00Z', issued_by: 'Ivy',
};

async function render(over: Partial<ReceiptPdfData> = {}): Promise<{ draws: TextDraw[]; doc: JsPdf }> {
  setBrandingCache({ ...DEFAULT_BRANDING, logoR2Key: '' }, 'HOUZS');
  const [{ jsPDF }, autoTable, { renderReceiptInto }] = await Promise.all([
    import('jspdf'), import('jspdf-autotable').then((m) => m.default), import('./receipt-pdf'),
  ]);
  const doc = new jsPDF({ unit: 'mm', format: 'a5', orientation: 'landscape' });
  const draws = captureTextDraws(doc);
  renderReceiptInto(doc, autoTable as unknown as Parameters<typeof renderReceiptInto>[1], { ...OR, ...over });
  return { draws, doc };
}
const has = (draws: TextDraw[], needle: string): boolean => draws.map((d) => d.text).join(' ').includes(needle);

describe('the official receipt — A5 landscape', () => {
  test('who paid, how and when, for which order, who confirmed it; the amount in a line, in figures and in words', async () => {
    const { draws, doc } = await render({ address_lines: ['12 Jalan Satu', '46000 Petaling Jaya'], phone: '012-345 6789', email: 'larding@example.com' });
    expect(doc.internal.pageSize.getWidth()).toBeCloseTo(210, 0);
    expect(doc.internal.pageSize.getHeight()).toBeCloseTo(148, 0);
    expect(has(draws, 'OFFICIAL RECEIPT')).toBe(true);
    expect(has(draws, 'OR No : 2990-HOR-2610-031')).toBe(true);
    expect(has(draws, 'RECEIVED FROM')).toBe(true);
    expect(has(draws, 'Larding Chen')).toBe(true);
    expect(has(draws, '12 Jalan Satu')).toBe(true);
    expect(has(draws, 'larding@example.com')).toBe(true);
    expect(has(draws, 'PAYMENT DETAILS')).toBe(true);
    expect(has(draws, ': 2026/10/13')).toBe(true);
    expect(has(draws, ': 2990-SO-2610-011')).toBe(true);
    expect(has(draws, ': Ivy · 2026/10/14')).toBe(true);
    expect(has(draws, 'Payment for sales order 2990-SO-2610-011')).toBe(true);
    expect(has(draws, 'AMOUNT RECEIVED')).toBe(true);
    expect(has(draws, 'RM 1,115.00')).toBe(true);
    expect(has(draws, 'RINGGIT (IN WORDS)')).toBe(true);
    expect(has(draws, 'RINGGIT MALAYSIA ONE THOUSAND ONE HUNDRED')).toBe(true);
    expect(has(draws, 'Received by')).toBe(true);
    expect(has(draws, 'Company chop')).toBe(true);
    expect(has(draws, 'DRAFT')).toBe(false);
    expect(Math.max(...draws.map((d) => d.y))).toBeLessThan(148);
  });

  test('cash is received at the counter; a draft says the money is not confirmed and prints DRAFT', async () => {
    const cash = await render({ method: 'cash', issued_by: null });
    expect(has(cash.draws, 'Cash received at the counter · 2026/10/14')).toBe(true);
    const draft = await render({ status: 'DRAFT', issued_at: null, issued_by: null });
    expect(has(draft.draws, 'Draft · money not confirmed')).toBe(true);
    expect(draft.draws.some((d) => d.text === 'DRAFT')).toBe(true);
  });

  test('a cancelled receipt prints CANCELLED with its reason; a sales invoice payment prints its order, never the invoice id', async () => {
    const cancelled = await render({ status: 'CANCELLED', cancel_reason: 'Payment on 2990-SO-2610-011 deleted' });
    expect(has(cancelled.draws, 'Cancelled · Payment on 2990-SO-2610-011 deleted')).toBe(true);
    expect(cancelled.draws.some((d) => d.text === 'CANCELLED')).toBe(true);
    const si = await render({ payment_source: 'SIPAY', doc_no: '6f1c0d52-0000-4000-8000-000000000001', sales_order: null });
    expect(has(si.draws, '6f1c0d52')).toBe(false);
    expect(has(si.draws, 'Payment received')).toBe(true);
    const siWithOrder = await render({ payment_source: 'SIPAY', doc_no: '6f1c0d52-0000-4000-8000-000000000001', sales_order: '2990-SO-2610-020' });
    expect(has(siWithOrder.draws, 'Payment for sales order 2990-SO-2610-020')).toBe(true);
  });

  test('an Email prints under the phone only when the receipt has one', async () => {
    const without = await render({ phone: '+60123456789' });
    expect(without.draws.some((d) => d.text === 'Email')).toBe(false);
    const { draws } = await render({ phone: '+60123456789', email: 'ahkow@example.com' });
    const at = (text: string) => draws.find((d) => d.text === text)!.y;
    expect(at('Email')).toBeGreaterThan(at('Phone'));
    expect(at('ahkow@example.com')).toBe(at('Email'));
  });

  test('under a full letterhead, seven to nine lines of customer details leave both signature boxes whole on the page', async () => {
    await render();
    const host = pdfHost();
    setPdfHost({
      ...host,
      companyLogo: () => ({ key: 'logo', dataUrl: LOGO, format: 'PNG', width: 3000, height: 2000 }),
      letterhead: () => ({
        ...host.letterhead(), csPhone: '+60 3-1234 5678', csEmail: 'service@example.com',
        addressLines: ['Lot 1-(A), Jalan Satu 2/3, Kawasan Perindustrian Contoh Dua,', '40000 Shah Alam, Selangor Darul Ehsan, Malaysia'],
      }),
    });
    try {
      const boxes = async (lines: number) => {
        const { doc } = await render();
        const rect = vi.spyOn(doc, 'rect');
        const { renderReceiptInto } = await import('./receipt-pdf');
        const autoTable = (await import('jspdf-autotable')).default;
        doc.addPage('a5', 'landscape');
        renderReceiptInto(doc, autoTable as unknown as Parameters<typeof renderReceiptInto>[1], {
          ...OR, phone: '+60123456789', email: 'ahkow@example.com', address_lines: Array.from({ length: lines - 3 }, (_, i) => `LINE ${i + 1}`),
        });
        return rect.mock.calls.slice(-2).map(([, y, , h]) => ({ height: h, foot: y + h }));
      };
      const drawn: Record<number, Array<{ height: number; foot: number }>> = {};
      for (const lines of [4, 5, 6, 7, 8, 9]) drawn[lines] = await boxes(lines);
      for (const [lines, both] of Object.entries(drawn)) {
        expect(both, `${lines} lines`).toHaveLength(2);
        for (const box of both) {
          expect(box.foot, `${lines} lines`).toBeLessThanOrEqual(146);
          expect(box.height, `${lines} lines`).toBeGreaterThan(9);
        }
      }
      expect(drawn[6]![0]!.foot).toBeCloseTo(145.6, 1);
      expect(drawn[7]![0]!.foot).toBeCloseTo(140.6, 1);
    } finally {
      setPdfHost(host);
    }
  });

  test('a name in Chinese prints in its own font, on one receipt and in a batch', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(readFileSync(join(process.cwd(), 'public', url)))));
    const { generateReceiptPdf, generateReceiptsPdf } = await import('./receipt-pdf');
    await generateReceiptPdf({ ...OR, customer_name: '陈小明' }, { action: 'preview' });
    await generateReceiptsPdf([OR, { ...OR, or_number: '2990-HOR-2610-932', address_lines: ['12 Jalan Satu，'] }], { action: 'preview' });
    await generateReceiptPdf(OR, { action: 'preview' });
    expect(delivered.map((d) => Object.keys(d.doc.getFontList()).includes('NotoSansSC'))).toEqual([true, true, false]);
  });
});
