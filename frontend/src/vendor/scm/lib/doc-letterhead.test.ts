import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { DEFAULT_BRANDING, clearBrandingLogoCache, setBrandingCache, type Branding } from '../../../lib/branding';

vi.mock('../../../hooks/useBranding', () => ({ ensureBrandingForActiveCompany: async () => {} }));
vi.mock('./sales-order-queries', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  loadSofaCompartmentArtForPrint: async () => new Map(),
}));

type JsPdf = import('jspdf').jsPDF;
type PoArgs = Parameters<typeof import('./purchase-order-pdf').purchaseOrderPdfBase64>;

const HOUZS: Branding = { ...DEFAULT_BRANDING, logoR2Key: '' };
const B2990: Branding = {
  ...DEFAULT_BRANDING,
  companyName: '2990 HOME SDN. BHD.',
  registrationNo: '202501060667',
  address:
    'E-28-02 & E-28-03, Menara SUEZCAP 2, KL Gateway, No. 2, Jalan Kerinchi, '
    + 'Gerbang Kerinchi Lestari, 59200 Kuala Lumpur, Wilayah Persekutuan KL',
  postcode: '59200',
  logoR2Key: '',
};
const COMPANIES: Array<[string, Branding, string]> = [['Houzs', HOUZS, 'HOUZS'], ['2990', B2990, '2990']];

const LOGO_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlE'
  + 'QVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const WIDE_LOGO = { key: 'wide', dataUrl: LOGO_PNG, format: 'PNG' as const, width: 450, height: 200 };

type Span = { text: string; left: number; right: number; y: number; top: number; bottom: number };

function captureSpans(doc: JsPdf): Span[] {
  const spans: Span[] = [];
  const original = doc.text.bind(doc);
  vi.spyOn(doc, 'text').mockImplementation(((...args: Parameters<typeof doc.text>) => {
    const [value, x, y, options] = args;
    if (typeof x === 'number' && typeof y === 'number') {
      const opts = options as { align?: string; charSpace?: number } | undefined;
      for (const line of Array.isArray(value) ? value.map(String) : [String(value)]) {
        const w = doc.getTextWidth(line) + (opts?.charSpace ?? 0) * Math.max(0, line.length - 1);
        const h = (doc.getFontSize() * 25.4) / 72;
        spans.push({ text: line, left: opts?.align === 'right' ? x - w : x, right: opts?.align === 'right' ? x : x + w, y, top: y - h * 0.75, bottom: y + h * 0.2 });
      }
    }
    return original(...args);
  }) as typeof doc.text);
  return spans;
}

type HeaderCase = { file: string; title: string; docNo: [string, string] | null; meta: Array<[string, string]>; landscape?: boolean };

const DATE: [string, string] = ['Date', '08/12/2026'];
const PRINTED: [string, string] = ['Printed', '08/12/2026 10:15'];

const CASES: HeaderCase[] = [
  { file: 'sales-order-pdf-render', title: 'SALES ORDER', docNo: ['Doc No', 'HC-SO-012127'], meta: [DATE] },
  { file: 'sales-order-pdf-render', title: 'CONSIGNMENT ORDER', docNo: ['CO No', '2990-CO-2612-001'], meta: [DATE] },
  { file: 'sales-invoice-pdf-render', title: 'SALES INVOICE', docNo: ['Invoice No', 'HC-SI-2612-001'], meta: [DATE] },
  { file: 'grn-pdf-render', title: 'GOODS RECEIPT NOTE', docNo: ['GRN No', 'HC-GRN-2612-001'], meta: [DATE] },
  { file: 'grn-pdf-render', title: 'PURCHASE CONSIGNMENT RECEIVE', docNo: ['Receive No', '2990-PCR-2612-001'], meta: [DATE] },
  { file: 'purchase-order-pdf-render', title: 'PURCHASE ORDER', docNo: ['PO No', 'HC-PO-2612-050-R2'], meta: [DATE] },
  { file: 'purchase-order-pdf-render', title: 'PURCHASE CONSIGNMENT ORDER', docNo: ['PO No', '2990-PCO-2612-001'], meta: [DATE] },
  { file: 'amendment-pdf', title: 'PURCHASE ORDER AMENDMENT', docNo: ['Amendment No', 'HC-POA-2612-001'], meta: [['Issue Date', '08/12/2026'], ['Status', 'Approved']] },
  { file: 'purchase-invoice-pdf', title: 'PURCHASE INVOICE', docNo: ['Our PI No', 'HC-PI-2612-001'], meta: [DATE] },
  { file: 'purchase-return-pdf', title: 'PURCHASE RETURN', docNo: ['PR No', 'HC-PR-2612-001'], meta: [DATE] },
  { file: 'purchase-return-pdf', title: 'PURCHASE CONSIGNMENT RETURN', docNo: ['Return No', '2990-PCT-2612-001'], meta: [DATE] },
  { file: 'delivery-return-pdf', title: 'DELIVERY RETURN', docNo: ['DR No', 'HC-DR-2612-001'], meta: [DATE] },
  { file: 'delivery-return-pdf', title: 'CONSIGNMENT RETURN', docNo: ['Return No', '2990-CR-2612-001'], meta: [DATE] },
  { file: 'credit-note-pdf', title: 'CREDIT NOTE', docNo: ['Note No', 'HC-CN-2612-001'], meta: [DATE] },
  { file: 'debtor-bill-pdf', title: 'DEBIT NOTE', docNo: ['Debit Note No', 'HC-DN-2612-001'], meta: [DATE] },
  { file: 'deposit-invoice-pdf', title: 'DEPOSIT INVOICE', docNo: ['DI No', 'HC-DI-2612-001'], meta: [DATE] },
  { file: 'payment-voucher-pdf', title: 'PAYMENT VOUCHER', docNo: ['PV No', 'HC-PV-2612-001'], meta: [DATE] },
  { file: 'receipt-pdf', title: 'OFFICIAL RECEIPT', docNo: ['OR No', 'HC-OR-2612-001'], meta: [DATE] },
  { file: 'receipt-a4-pdf', title: 'RECEIPT', docNo: ['Receipt No', 'HC-RC-2612-001'], meta: [DATE] },
  { file: 'ap-bill-pdf', title: 'SUPPLIER DEBIT NOTE', docNo: ['No', 'INV-88812'], meta: [['Note date', '08/12/2026']] },
  { file: 'stock-transfer-pdf', title: 'STOCK TRANSFER', docNo: ['ST No', 'HC-ST-2612-001'], meta: [DATE] },
  { file: 'stock-take-pdf', title: 'STOCK TAKE', docNo: ['STK No', 'HC-STK-2612-001'], meta: [DATE] },
  { file: 'bank-reconciliation-pdf', title: 'BANK RECONCILIATION STATEMENT', docNo: null, meta: [['Account', '310-001'], ['Month', 'December 2026'], ['Days covered', '01/12/2026 – 31/12/2026'], PRINTED] },
  { file: 'ledger-pdf', title: 'GENERAL LEDGER', docNo: null, meta: [['Period', '01/12/2026 – 31/12/2026'], ['Accounts', 'All accounts'], ['Reversed', 'Left out'], PRINTED] },
  { file: 'listing-pdf', title: 'CARD PAYMENTS NOT REPORTED', docNo: null, meta: [['Merchant', 'All merchants'], PRINTED], landscape: true },
  { file: 'ar-invoice-listing-pdf', title: 'CUSTOMER INVOICE LISTING', docNo: null, meta: [PRINTED, ['Showing', 'Outstanding'], ['Party', 'All customers and debtors'], ['Rows', '120']], landscape: true },
  { file: 'payment-corrections-pdf', title: 'PAYMENT CORRECTIONS', docNo: null, meta: [['Month', 'December 2026'], PRINTED] },
  { file: 'report-sheet-pdf', title: 'PROFIT AND LOSS', docNo: null, meta: [['Period', 'December 2026'], PRINTED] },
  { file: 'payslipPdf', title: 'PAYSLIP', docNo: null, meta: [['Period', 'December 2026'], ['Status', 'Approved']] },
];

afterEach(() => {
  setBrandingCache({ ...DEFAULT_BRANDING }, 'HOUZS');
  clearBrandingLogoCache();
  vi.restoreAllMocks();
});

describe('every document header is the approved Delivery Order letterhead', () => {
  for (const [company, branding, code] of COMPANIES) {
    for (const c of CASES) {
      test(`${company}: ${c.title} (${c.file})`, async () => {
        setBrandingCache({ ...branding }, code);
        const [{ jsPDF }, { drawHeader }] = await Promise.all([import('jspdf'), import('./pdf-common')]);
        const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: c.landscape ? 'landscape' : 'portrait' });
        const spans = captureSpans(doc);
        const bodyY = drawHeader(doc, {
          docTitle: c.title,
          docNo: c.docNo ? { label: c.docNo[0], value: c.docNo[1] } : null,
          rightMeta: c.meta.map(([label, value]) => ({ label, value })),
          logo: WIDE_LOGO,
        });

        expect(spans.filter((s) => s.text === branding.companyName)).toHaveLength(1);
        expect(spans.some((s) => branding.companyName.startsWith(s.text) && s.text !== branding.companyName)).toBe(false);

        const right = spans.filter((s) => s.right > doc.internal.pageSize.getWidth() - 14 - 0.01);
        expect(right.map((s) => s.text).filter((t) => /^[A-Z ]+$/.test(t)).join(' ')).toBe(c.title);
        if (c.docNo) expect(right.some((s) => s.text === `${c.docNo![0]} : ${c.docNo![1]}`)).toBe(true);
        for (const [label, value] of c.meta) {
          expect(right.map((s) => s.text).join(' ')).toContain(`${label} : ${value}`.slice(0, 12));
        }

        const left = spans.filter((s) => !right.includes(s));
        for (const l of left) {
          for (const r of right) {
            const sameRow = l.top < r.bottom && r.top < l.bottom;
            expect(sameRow && l.right > r.left, `"${l.text}" runs into "${r.text}"`).toBe(false);
          }
        }
        expect(bodyY).toBeLessThan(70);
      });
    }
  }
});

describe('full documents print the shared header', () => {
  test('the 2990 Purchase Order: logo-sized letterhead, one-line name, PO No and Date on the right', async () => {
    setBrandingCache({ ...B2990 }, '2990');
    const { purchaseOrderPdfBase64 } = await import('./purchase-order-pdf');
    const { pdfRawText } = await import('./pdf-raw-text');
    const poHeader: PoArgs[0] = {
      id: 'po-1', po_number: '2990-PO-2612-001', supplier_id: null, status: 'SUBMITTED',
      po_date: '2026-12-08', expected_at: '2026-12-20', currency: 'MYR',
      subtotal_sen: 100, tax_sen: 0, total_sen: 100, notes: null, purchase_location_name: 'KL WAREHOUSE',
      supplier: { code: 'S1', name: 'SUPPLIER SDN BHD' },
    };
    const poLines: PoArgs[1] = [{
      id: 'l1', item_code: 'A1', material_name: 'Item', supplier_sku: null, qty: 1, unit_price_sen: 100,
      line_total_sen: 100, uom: 'UNIT', item_group: 'others', variants: {}, delivery_date: '2026-12-20',
    }];
    const pdf = Buffer.from(await purchaseOrderPdfBase64(poHeader, poLines), 'base64');
    const raw = pdfRawText(pdf);
    expect(raw).toContain('(2990 HOME SDN. BHD.)');
    expect(raw).toContain('(PO No : 2990-PO-2612-001)');
    expect(raw).toContain('(Date : 2026/12/08)');
    expect(raw).toContain('(PURCHASE ORDER)');
  });

  test('a Consignment Return renders the title, Return No and Date in the letterhead', async () => {
    setBrandingCache({ ...B2990 }, '2990');
    const [{ jsPDF }, { default: autoTable }, { renderDeliveryReturnInto }] = await Promise.all([
      import('jspdf'), import('jspdf-autotable'), import('./delivery-return-pdf'),
    ]);
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const spans = captureSpans(doc);
    await renderDeliveryReturnInto(doc, autoTable, {
      return_number: '2990-CR-2612-001', status: 'Received', return_date: '2026-12-08',
      debtor_code: 'C-001', debtor_name: 'Jackal', reason: null, refund_sen: 0, notes: null,
      delivery_order_id: null, sales_invoice_id: null,
    }, [], { docTitle: 'CONSIGNMENT RETURN', docNoLabel: 'Return No' });
    expect(spans.filter((s) => s.text === B2990.companyName)).toHaveLength(1);
    expect(spans.some((s) => s.text === 'Return No : 2990-CR-2612-001')).toBe(true);
  });
});

const GENERATORS: Record<string, RegExp> = {
  'amendment-pdf.ts': /drawHeader\(doc, \{\s*docTitle[^}]*docNo:/,
  'ap-bill-pdf.ts': /drawHeader\(doc, \{ docTitle: s\.title, docNo:/,
  'ap-invoice-listing-pdf.ts': /drawHeader\(doc, \{\s*docTitle[^]*?docNo: null/,
  'ar-invoice-listing-pdf.ts': /drawHeader\(doc, \{\s*docTitle[^]*?docNo: null/,
  'ar-invoice-print.ts': /renderSalesInvoiceInto/,
  'bank-reconciliation-pdf.ts': /drawHeader\(doc, \{\s*docTitle[^]*?docNo: null/,
  'credit-note-pdf.ts': /drawCreditNoteInto/,
  'debtor-bill-pdf.ts': /drawHeader\(doc, \{\s*docTitle[^}]*docNo:/,
  'debtor-receipt-pdf.ts': /generateA4ReceiptsPdf/,
  'delivery-order-pdf.ts': /drawDeliveryOrderInto/,
  'delivery-return-pdf.ts': /drawDeliveryReturnInto/,
  'deposit-invoice-pdf.ts': /drawHeader\(doc, \{\s*docTitle[^}]*docNo:/,
  'grn-pdf.ts': /drawGrnInto/,
  'ledger-pdf.ts': /drawHeader\(doc, \{\s*docTitle[^]*?docNo: null/,
  'listing-pdf.ts': /drawHeader\(doc, \{ docTitle: title, docNo: null/,
  'merchant-recon-pdf.ts': /openListing\(/,
  'payment-corrections-pdf.ts': /drawHeader\(doc, \{\s*docTitle[^]*?docNo: null/,
  'payment-listing-pdf.ts': /openListing\(/,
  'payment-voucher-pdf.ts': /drawPaymentVoucherInto/,
  'purchase-invoice-pdf.ts': /drawPurchaseInvoiceInto/,
  'purchase-order-pdf.ts': /drawPurchaseOrderInto/,
  'purchase-return-pdf.ts': /drawHeader\(doc, \{\s*docTitle[^}]*docNo:/,
  'pv-list-pdf.ts': /openListing\(/,
  'receipt-a4-pdf.ts': /drawHeader\(doc, \{\s*docTitle[^}]*docNo:/,
  'receipt-pdf.ts': /drawHeader\(doc, \{\s*docTitle[^}]*docNo:/,
  'report-sheet-pdf.ts': /drawHeader\(doc, \{\s*docTitle[^]*?docNo: null/,
  'rp-report-pdf.ts': /generateReportPdf/,
  'sales-invoice-pdf.ts': /renderSalesInvoicePdfInto|sales-invoice-pdf-render/,
  'sales-order-pdf.ts': /drawSalesOrderInto/,
  'stock-take-pdf.ts': /drawHeader\(doc, \{\s*docTitle[^}]*docNo:/,
  'stock-transfer-pdf.ts': /drawHeader\(doc, \{\s*docTitle[^}]*docNo:/,
  'sundry-receipt-pdf.ts': /generateA4ReceiptsPdf/,
  'supplier-bills-print.ts': /renderApBillInto/,
  'unmatched-payments-pdf.ts': /openListing\(/,
};

const NO_LETTERHEAD: Record<string, string> = {
  'packing-list-pdf.ts': 'its own multi-company sheet header, approved with the DO in PR #6305',
  'pod-photos-pdf.ts': 'a photo sheet with a title line, no company letterhead',
  'rack-label-pdf.ts': 'rack labels',
  'ds-sticker-pdf.ts': 'DS stickers (owner 2026-12-15), a label like the rack labels',
  'ds-print.ts': 'prints DS stickers through ds-sticker-pdf.ts, no page of its own',
  'sofa-corner-pdf.ts': 'a drawing placed inside the SO / PO body',
  'sofa-layout-pdf.ts': 'a drawing placed inside the SO / PO body',
  'purchase-order-pdf-render.ts': 'the frontend re-export of the shared PO renderer',
  'sales-order-pdf-render.ts': 'the frontend re-export of the shared SO renderer',
};

const SHARED_RENDERERS: Record<string, RegExp> = {
  'credit-note-pdf-render.ts': /drawHeader\(doc, \{\s*docTitle[^}]*docNo:/,
  'delivery-order-pdf-render.ts': /drawDocLetterhead\(doc, \{/,
  'delivery-return-pdf-render.ts': /drawHeader\(doc, \{\s*docTitle[^}]*docNo:/,
  'payment-voucher-pdf-render.ts': /drawHeader\(doc, \{\s*docTitle[^]*?docNo:/,
  'purchase-invoice-pdf-render.ts': /drawHeader\(doc, \{\s*docTitle[^}]*docNo:/,
  'grn-pdf-render.ts': /drawHeader\(doc, \{\s*docTitle[^}]*docNo:/,
  'purchase-order-pdf-render.ts': /drawDocLetterhead\(doc, \{/,
  'sales-invoice-pdf-render.ts': /drawHeader\(doc, \{\s*docTitle[^}]*docNo:/,
  'sales-order-pdf-render.ts': /drawHeader\(doc, \{\s*docTitle[^}]*docNo:/,
};

describe('no printed document keeps a private letterhead', () => {
  const libDir = dirname(fileURLToPath(import.meta.url));
  const sharedDir = resolve(libDir, '../../../../../shared/src/vendor/scm/lib');

  test('every document generator in vendor/scm/lib is listed, and goes through the shared header', () => {
    const files = readdirSync(libDir).filter((f) => /(-pdf|-print|-pdf-render)\.ts$/.test(f));
    for (const f of files) {
      if (NO_LETTERHEAD[f]) continue;
      expect(GENERATORS[f], `${f} is a new generator: draw its header with drawHeader / drawDocLetterhead and list it here`).toBeDefined();
      expect(readFileSync(resolve(libDir, f), 'utf8')).toMatch(GENERATORS[f]!);
    }
  });

  test('the shared renderers (also used by the AI Connector get_pdf) use the shared header', () => {
    for (const [f, re] of Object.entries(SHARED_RENDERERS)) {
      const src = readFileSync(resolve(sharedDir, f), 'utf8');
      expect(src).toMatch(re);
      expect(src).not.toMatch(/doc\.text\(COMPANY\.name, pageW \/ 2/);
      expect(src).not.toMatch(/for \(const line of COMPANY\.addressLines\)/);
    }
  });

  test('the payslip uses the shared header', () => {
    const src = readFileSync(resolve(libDir, '../../../pages/hr/payslipPdf.ts'), 'utf8');
    expect(src).toMatch(/drawHeader\(doc, \{\s*docTitle[^]*?docNo: null/);
  });
});
