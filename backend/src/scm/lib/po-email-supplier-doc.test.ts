import { describe, expect, test } from 'vitest';
import { buildSupplierDocumentEmail, buildPurchaseOrderEmail, type PoEmailRow } from './po-email';

const row: PoEmailRow = {
  id: 'p1', po_number: '2990-PCO-2610-001', revision: null, status: 'SUBMITTED',
  total_sen: 123450, currency: 'MYR', po_date: '2026-10-07',
  supplier: { name: 'ACME', email: 'buy@acme.com', email2: 'ops@acme.com', email3: null },
};

describe('supplier document email', () => {
  test('a PC Order goes out under its own name, to the same recipients as a PO', () => {
    const pco = buildSupplierDocumentEmail(row, 'Houzs', null, { docTypeLabel: 'Purchase Consignment Order', noLabel: 'PC Order No.' })!;
    expect(pco.subject).toBe('Houzs — Purchase Consignment Order 2990-PCO-2610-001');
    expect(pco.html).toContain('PC Order No.');
    expect(pco.to).toBe('buy@acme.com');
    expect(pco.cc).toEqual(['ops@acme.com']);
  });

  test('the PO email is unchanged', () => {
    expect(buildPurchaseOrderEmail(row, 'Houzs')!.subject).toBe('Houzs — Purchase Order 2990-PCO-2610-001');
  });
});
