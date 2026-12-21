import { afterEach, expect, test, vi } from 'vitest';
import './pdf-common';
import { drawSalesInvoiceInto, type SiHeader, type SiItem, type SiPdfSources } from '../../../../../shared/src/vendor/scm/lib/sales-invoice-pdf-render';
import { DEFAULT_BRANDING, clearBrandingLogoCache, setBrandingCache } from '../../../lib/branding';

afterEach(() => {
  setBrandingCache({ ...DEFAULT_BRANDING }, 'HOUZS');
  clearBrandingLogoCache();
});

const HEADER = {
  invoice_number: 'HC-SI-2612-001', status: 'SENT', invoice_date: '2026-12-16', currency: 'MYR', debtor_name: 'Larding Chen',
  subtotal_sen: 300_000, discount_sen: 0, tax_sen: 0, total_sen: 300_000, paid_sen: 0, notes: null,
} as unknown as SiHeader;

test('the invoice prints "To follow" under a free gift that is not delivered yet, and under no other line (owner 2026-12-21)', async () => {
  setBrandingCache({ ...DEFAULT_BRANDING, logoR2Key: '' }, 'HOUZS');
  const { jsPDF } = await import('jspdf');
  const body: string[][] = [];
  const autoTable = vi.fn((_doc: unknown, o: { body: string[][] }) => { body.push(...o.body); });
  const sources: SiPdfSources = { customerFabricMaps: async () => ({ ext: new Map(), desc: new Map() }), customerPaymentDetails: () => null };
  const line = (over: Partial<SiItem>): SiItem => ({ item_code: 'MAT-Q', description: 'Queen mattress', qty: 1, unit_price_sen: 300_000, line_total_sen: 300_000, ...over });
  await drawSalesInvoiceInto(new jsPDF({ unit: 'mm', format: 'a4' }), autoTable, sources, HEADER, [
    line({}),
    line({ item_code: 'PILLOW-L', description: 'Latex pillow', qty: 2, unit_price_sen: 0, line_total_sen: 0, to_follow: true }),
    line({ item_code: 'PROTECTOR', description: null, unit_price_sen: 0, line_total_sen: 0, to_follow: true }),
  ]);
  expect(body.map((r) => [r[1], r[2]])).toEqual([['MAT-Q', 'Queen mattress'], ['PILLOW-L', 'Latex pillow\nTo follow'], ['PROTECTOR', 'To follow']]);
});
