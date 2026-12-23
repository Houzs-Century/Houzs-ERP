import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('credit-note scan reads ap_invoice_lines by its real columns', () => {
  it('selects only columns the table was created with', () => {
    const table = read('../../db/migrations-pg/20260906T1500_ap_invoices.sql')
      .match(/CREATE TABLE IF NOT EXISTS scm\.ap_invoice_lines \(([\s\S]*?)\n\);/)![1];
    const columns = new Set(table.split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean));
    const query = read('./credit-note-scan.ts').match(/from\('ap_invoice_lines'\)\s*\.select\('([^']+)'\)[^;]*?\.in\('([^']+)'/)!;
    for (const col of [...query[1].split(',').map((s) => s.trim()), query[2]]) expect(columns, col).toContain(col);
  });
});
