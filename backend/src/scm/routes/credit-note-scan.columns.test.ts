import { describe, expect, test } from 'vitest';
import scanSrc from './credit-note-scan.ts?raw';
import migrationSrc from '../../db/migrations-pg/20260906T1500_ap_invoices.sql?raw';

describe('credit-note scan reads ap_invoice_lines by its real columns', () => {
  test('names only columns the table was created with', () => {
    const table = migrationSrc.match(/CREATE TABLE IF NOT EXISTS scm\.ap_invoice_lines \(([\s\S]*?)\n\);/)?.[1] ?? '';
    const columns = table.split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
    const query = scanSrc.match(/from\('ap_invoice_lines'\)\s*\.select\('([^']+)'\)[^;]*?\.in\('([^']+)'/);
    expect(query).not.toBeNull();
    for (const col of [...(query?.[1] ?? '').split(',').map((s) => s.trim()), query?.[2] ?? '']) expect(columns, col).toContain(col);
  });
});
