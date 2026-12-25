import { describe, expect, test } from 'vitest';

import { customerRefOf, salesOrderRefOf } from './customer-ref';

describe('customerRefOf — one order-reference rule for every relationship map', () => {
  test('ref leads — the owner ruled it is the correct customer-reference field', () => {
    expect(customerRefOf({ ref: 'HC11430', customer_so_no: 'X', po_doc_no: 'PO-9' })).toBe('HC11430');
  });

  test('falls back to customer_so_no then po_doc_no only when ref is absent', () => {
    expect(customerRefOf({ ref: null, customer_so_no: 'HC11430' })).toBe('HC11430');
    expect(customerRefOf({ ref: '', customer_so_no: '', po_doc_no: 'PO-9' })).toBe('PO-9');
  });

  test('empty when nothing is recorded', () => {
    expect(customerRefOf({})).toBe('');
    expect(customerRefOf(null)).toBe('');
    expect(customerRefOf(undefined)).toBe('');
  });

  test('trims whitespace', () => {
    expect(customerRefOf({ ref: '  HC11430  ' })).toBe('HC11430');
  });

  test('a header with ref AND the legacy columns resolves to ONE value everywhere', () => {
    const header = { ref: 'HC11430', customer_so_no: 'SRC-SO', po_doc_no: 'LEGACY-PO' };
    expect(customerRefOf(header)).toBe('HC11430');
    expect(customerRefOf(header)).not.toBe('LEGACY-PO');
    expect(customerRefOf(header)).not.toBe('SRC-SO');
  });
});

describe('salesOrderRefOf — a Sales Order shows the Ref No. last typed (owner 2026-12-10)', () => {
  test('the edited customer_so_no wins over the number the AutoCount import left in ref', () => {
    expect(salesOrderRefOf({ ref: 'AC-ORIGINAL-1', customer_so_no: 'EDITED-1' })).toBe('EDITED-1');
  });

  test('falls back to ref when the box holds nothing', () => {
    expect(salesOrderRefOf({ ref: 'AC-ORIGINAL-1', customer_so_no: null })).toBe('AC-ORIGINAL-1');
    expect(salesOrderRefOf({ ref: 'AC-ORIGINAL-1', customer_so_no: '   ' })).toBe('AC-ORIGINAL-1');
  });

  test('trims, and is empty when nothing is recorded', () => {
    expect(salesOrderRefOf({ customer_so_no: '  EDITED-1  ' })).toBe('EDITED-1');
    expect(salesOrderRefOf({})).toBe('');
    expect(salesOrderRefOf(null)).toBe('');
    expect(salesOrderRefOf(undefined)).toBe('');
  });

  test('a delivery document keeps its own copy: a merged invoice still reads its ref', () => {
    expect(customerRefOf({ ref: 'Merged from DO-A, DO-B', customer_so_no: 'EDITED-1' })).toBe('Merged from DO-A, DO-B');
  });
});
