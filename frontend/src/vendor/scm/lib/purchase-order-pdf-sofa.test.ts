// Regression guard for the PO PDF's sofa-layout schematic (owner 2026-06-23;
// dropped by #1212 owner 2026-07-24; REINSTATED per owner 2026-07-27 — the
// supplier PO must carry the source SO's sofa layout diagram). Renders a real
// PDF through the real generator with a geometry-less backend sofa (the SO-New
// shape: module-suffix SKUs, no x/y) and asserts the section actually drew —
// jsPDF streams are uncompressed, so the section title is greppable in the
// bytes. If someone removes the section again, this fails loudly instead of
// the diagram silently vanishing from supplier POs.
//
// Set SOFA_PDF_OUT=<path> to also write the rendered PDF for eyeballing.

import { describe, expect, it, vi } from 'vitest';
vi.mock('../../../hooks/useBranding', () => ({ ensureBrandingForActiveCompany: async () => {} }));
import { writeFileSync } from 'node:fs';
import { purchaseOrderPdfBase64 } from './purchase-order-pdf';
import { layoutDepth, motionMark } from './sofa-layout-pdf';
import { pdfRawText } from './pdf-raw-text';

const asItems = (rows: unknown[]) => rows as never;

const header = {
  po_number: '2990-PO-TEST-001',
  supplier_id: null,
  status: 'SUBMITTED',
  po_date: '2026-07-27',
  expected_at: '2026-08-22',
  currency: 'MYR',
  subtotal_sen: 207900,
  tax_sen: 0,
  total_sen: 207900,
  notes: 'From SOs: 2990-SO-2607-016',
  your_ref_no: '2990-SO-2607-016',
  purchase_location_name: 'KL',
  supplier: {
    code: '400-TEST',
    name: 'TEST SUPPLIER SDN. BHD.',
    address: '1 JALAN TEST, 47000 SUNGAI BULOH',
  },
} as never;

const sofaLine = (moduleId: string) => ({
  item_code: `XAMMAR-${moduleId}`,
  material_name: `SOFA XAMMAR ${moduleId}`,
  supplier_sku: `5531-${moduleId}`,
  qty: 1,
  unit_price_sen: 103950,
  line_total_sen: 103950,
  uom: 'UNIT',
  item_group: 'sofa',
  so_doc_no: '2990-SO-2607-016',
  variants: {},
});

describe('purchase-order-pdf sofa layout (reinstated 2026-07-27)', () => {
  it('draws the orientation schematic for a geometry-less sofa PO', async () => {
    const b64 = await purchaseOrderPdfBase64(
      header,
      asItems([sofaLine('2A(LHF)'), sofaLine('L(RHF)')]),
    );
    const pdf = Buffer.from(b64, 'base64');
    const raw = pdfRawText(pdf);
    expect(raw).toContain('Sofa layout');
    expect(raw).toContain('viewed from above');
    expect(raw).toContain('front faces the TV');
    expect(raw).not.toContain('LHF·RHF');
    expect(raw).toContain('2A\\(LHF\\)');
    expect(raw).toContain('L\\(RHF\\)');
    expect(raw).toContain('2990-SO-2607-016');
    if (process.env.SOFA_PDF_OUT) writeFileSync(process.env.SOFA_PDF_OUT, pdf);
  });

  /* A geometry-bearing (POS-configured) sofa whose stored variants.summary has
     gone STALE — the config once read "L(LHF) + 2A(RHF)" but the build's lines
     are now L(LHF) + 1NA + 1A(P)(RHF). The caption must come from the actual
     drawn module codes, not the stale summary, or the supplier reads a piece
     that is not on the order. (PO 2990-PO-2609-030, owner 2026-09-18.) */
  it('captions a geometry sofa from its module codes, not a stale summary', async () => {
    const staleSummary = 'L(LHF) + 2A(RHF) · 24" · EZ/Colour KIV';
    const geoLine = (moduleId: string, x: number, cellIndex: number) => ({
      item_code: `SIYYP-${moduleId}`,
      material_name: `SOFA SIYYP ${moduleId}`,
      supplier_sku: `9053-${moduleId}`,
      qty: 1,
      unit_price_sen: 50000,
      line_total_sen: 50000,
      uom: 'UNIT',
      item_group: 'sofa',
      so_doc_no: '2990-SO-2608-040',
      variants: { x, y: 0, rot: 0, cellIndex, summary: staleSummary },
    });
    const b64 = await purchaseOrderPdfBase64(
      header,
      asItems([geoLine('L(LHF)', 0, 0), geoLine('1NA', 95, 1), geoLine('1A(P)(RHF)', 170, 2)]),
    );
    const raw = pdfRawText(Buffer.from(b64, 'base64'));
    expect(raw).toContain('Sofa layout');
    expect(raw).toContain('1NA');
    expect(raw).toContain('1A\\(P\\)\\(RHF\\)');
    expect(raw).not.toContain('2A\\(RHF\\)');
  });

  /* HC-SO-2609-221 (owner 2026-09-28): a U booked as five lines with the two
     corners on ONE "CNR x2" line. The diagram must count the line's qty as
     pieces (it drew one corner) and turn the run at the corners (it drew a
     straight row). */
  it('draws both corners of a "CNR x2" line', async () => {
    const line = (moduleId: string, qty = 1) => ({ ...sofaLine(moduleId), item_code: `8030-${moduleId}`, qty });
    const b64 = await purchaseOrderPdfBase64(
      header,
      asItems([line('1A(LHF)'), line('2NA'), line('1NA'), line('CNR', 2), line('1A(RHF)')]),
    );
    const pdf = Buffer.from(b64, 'base64');
    const raw = pdfRawText(pdf);
    expect(raw).toContain('Sofa layout');
    expect(raw.match(/CNR/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    if (process.env.SOFA_PDF_OUT) writeFileSync(process.env.SOFA_PDF_OUT.replace(/\.pdf$/, '-u.pdf'), pdf);
  });

  it('marks power seats with P on the plan', async () => {
    const line = (moduleId: string) => ({ ...sofaLine(moduleId), item_code: `DSL-8038-${moduleId}` });
    const b64 = await purchaseOrderPdfBase64(
      header,
      asItems([line('1A(P)(LHF)'), line('1A(P)(RHF)'), line('Console')]),
    );
    const pdf = Buffer.from(b64, 'base64');
    const raw = pdfRawText(pdf);
    expect(raw).toContain('Sofa layout');
    expect(raw.match(/\(P\) Tj/g)?.length ?? 0).toBe(2);
    if (process.env.SOFA_PDF_OUT) writeFileSync(process.env.SOFA_PDF_OUT.replace(/\.pdf$/, '-p.pdf'), pdf);
  });

  /* HC-0184, HC-PO-2610-438_R1 (Sim 2026-10-30): the ENZO console SKU is
     "9050-CONSOLE WOODEN", which never matched the "Console" module, so the
     layout left it out. Sim's sketch: CNR + 2NA + Console along the back,
     1A(LHF) forward under the corner, the stool free in front. */
  it('draws a CONSOLE WOODEN line as the console, the stool apart', async () => {
    const line = (moduleId: string) => ({
      ...sofaLine(moduleId),
      item_code: `9050-${moduleId}`,
      material_name: `SOFA ENZO ${moduleId}`,
      supplier_sku: `HOK5547-${moduleId}`,
      so_doc_no: 'HC-SO-2610-400',
    });
    const b64 = await purchaseOrderPdfBase64(
      header,
      asItems([line('1A(LHF)'), line('STOOL'), line('CNR'), line('2NA'), line('CONSOLE WOODEN')]),
    );
    const pdf = Buffer.from(b64, 'base64');
    const raw = pdfRawText(pdf);
    expect(raw).toMatch(/Console[^)]*\) Tj/);
    expect(raw).not.toContain('STOOL +');
    if (process.env.SOFA_PDF_OUT) writeFileSync(process.env.SOFA_PDF_OUT.replace(/\.pdf$/, '-console.pdf'), pdf);
  });

  it('draws a POS sofa at the depth its positions were laid out at', () => {
    const cells = (lx: number) => [
      { moduleId: '2A(LHF)', x: 0, y: 0, rot: 0 as const },
      { moduleId: 'L(RHF)', x: lx, y: 0, rot: 0 as const },
    ];
    expect(layoutDepth(cells(178), [undefined, '28', '28', '24'])).toBe('28');
    expect(layoutDepth(cells(158), [undefined, '28', '24', '24'])).toBe('24');
    expect(layoutDepth(cells(158), [undefined, undefined, undefined, '24'])).toBe('24');
    expect(layoutDepth(cells(178), [])).toBe('24');
  });

  it('reads the motion letter from the first paren group only', () => {
    expect(motionMark('1A(P)(LHF)')).toBe('P');
    expect(motionMark('1NA(R)')).toBe('R');
    expect(motionMark('1S(L)')).toBe('L');
    expect(motionMark('L(LHF)')).toBeNull();
    expect(motionMark('1A(LHF)')).toBeNull();
    expect(motionMark('Console')).toBeNull();
  });

  it('draws nothing sofa-shaped for a non-sofa PO', async () => {
    const b64 = await purchaseOrderPdfBase64(header, asItems([{
      item_code: 'ANGGN-FIRM-K',
      material_name: '2990 ANGGN-FIRM MATTRESS (183X190X35CM)',
      supplier_sku: 'NF-ANGGN-K',
      qty: 1,
      unit_price_sen: 127000,
      line_total_sen: 127000,
      uom: 'UNIT',
      item_group: 'mattress',
      so_doc_no: null,
      variants: {},
    }]));
    const raw = pdfRawText(Buffer.from(b64, 'base64'));
    expect(raw).not.toContain('Sofa layout');
  });

  it('draws no layout for 2990 bases sold by length, which have no backrest (8212, owner 2026-12-25)', async () => {
    const base = (moduleId: string, x: number, rot: 0 | 90, cellIndex: number) => ({
      ...sofaLine(moduleId),
      item_code: `8212-${moduleId}`,
      material_name: `SOFA 8212 ${moduleId}`,
      variants: { x, y: 0, rot, cellIndex, depth: 'DEFAULT', summary: '7FT + 6FT' },
    });
    const b64 = await purchaseOrderPdfBase64(header, asItems([base('7FT', 0, 0, 0), base('6FT', 213, 90, 1)]));
    expect(pdfRawText(Buffer.from(b64, 'base64'))).not.toContain('Sofa layout');
  });
});

describe('seat size above the sofa layout and in a table beside it (owner 2026-12-17)', () => {
  const seatLine = (moduleId: string, variants: Record<string, unknown>) => ({
    ...sofaLine(moduleId), item_code: `8030-${moduleId}`, so_doc_no: 'HC-SO-2612-080', variants,
  });

  it('prints the seat size in inches and cm, at 1" = 2.5 cm', async () => {
    const v = { seatHeight: '24' };
    const b64 = await purchaseOrderPdfBase64(
      header,
      asItems([seatLine('1A(LHF)', v), seatLine('CNR', v), seatLine('1NA', v), seatLine('1A(RHF)', v)]),
    );
    const pdf = Buffer.from(b64, 'base64');
    const raw = pdfRawText(pdf);
    expect(raw).toContain('Seat size 24" \\(60 cm\\)');
    expect(raw).toContain('= 60 cm');
    expect(raw).toContain('1" = 2.5 cm');
    if (process.env.SOFA_PDF_OUT) writeFileSync(process.env.SOFA_PDF_OUT.replace(/\.pdf$/, '-seat.pdf'), pdf);
  });

  it('prints no seat size when the order carries none', async () => {
    const b64 = await purchaseOrderPdfBase64(header, asItems([sofaLine('2A(LHF)'), sofaLine('L(RHF)')]));
    const raw = pdfRawText(Buffer.from(b64, 'base64'));
    expect(raw).toContain('Sofa layout');
    expect(raw).not.toContain('Seat size');
    expect(raw).not.toContain('= 60 cm');
  });
});
