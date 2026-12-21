import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { DELIVERY_TYPES } from '../src/scm/lib/delivery-type';

const MIGRATIONS = new URL('../src/db/migrations-pg/', import.meta.url);
const sqlFiles = () => readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
const read = (f: string) => readFileSync(new URL(f, MIGRATIONS), 'utf8');

describe('scm.delivery_type', () => {
  test("the enum carries exactly the code's values, in its order", () => {
    const creating = sqlFiles().filter((f) => /CREATE TYPE scm\.delivery_type AS ENUM \(/.test(read(f)));
    expect(creating).toHaveLength(1);
    const list = /CREATE TYPE scm\.delivery_type AS ENUM \(([^)]*)\)/.exec(read(creating[0]!))![1]!;
    expect([...list.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual([...DELIVERY_TYPES]);
  });

  test('every existing DO becomes LORRY: the column is NOT NULL with default LORRY', () => {
    const adding = sqlFiles().filter((f) => /ADD COLUMN IF NOT EXISTS delivery_type /.test(read(f)));
    expect(adding).toHaveLength(1);
    const sql = read(adding[0]!);
    expect(sql).toMatch(/ALTER TABLE scm\.delivery_orders\s+ADD COLUMN IF NOT EXISTS delivery_type scm\.delivery_type NOT NULL DEFAULT 'LORRY';/);
    expect(sql).toMatch(/-- REVERSAL:/);
  });
});
