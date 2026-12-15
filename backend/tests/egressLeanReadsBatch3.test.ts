import { describe, expect, test } from 'vitest';
import { MODULES } from '../src/scm/routes/outstanding';
import { GL_COLS } from '../src/scm/routes/accounting-dashboard';

const colsOf = (s: string) => s.split(',').map((c) => c.trim());

describe('egress column audit batch 3', () => {
  test('the Outstanding SO, PO and SI tabs read the columns the page shows, not the whole view', () => {
    expect(colsOf(MODULES.so!.cols).sort()).toEqual(['debtor_name', 'doc_no', 'is_outstanding', 'so_date', 'status', 'total_revenue_sen']);
    expect(colsOf(MODULES.po!.cols).sort()).toEqual(['expected_at', 'id', 'is_outstanding', 'po_date', 'po_number', 'qty_outstanding', 'status', 'total_sen']);
    expect(colsOf(MODULES.si!.cols).sort()).toEqual(['debtor_name', 'due_date', 'id', 'invoice_date', 'invoice_number', 'is_outstanding', 'outstanding_sen', 'paid_sen', 'so_doc_no', 'status', 'total_sen']);
    for (const slug of ['grn', 'pi', 'pr', 'do']) expect(MODULES[slug]!.cols).toBe('*');
  });

  test('the dashboard ledger read skips line_id and party_type', () => {
    expect(colsOf(GL_COLS)).not.toContain('line_id');
    expect(colsOf(GL_COLS)).not.toContain('party_type');
    expect(colsOf(GL_COLS)).toEqual(expect.arrayContaining(['account_type', 'party_code', 'party_name', 'posted']));
    expect(colsOf(GL_COLS)).not.toContain('reversed');
    expect(colsOf(GL_COLS)).not.toContain('reversed_by_je');
  });
});
