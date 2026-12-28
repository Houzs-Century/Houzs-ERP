import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

/*
 * 20261222T0900_scm_release_pdrs_on_cancelled_pco (ticket 2990-0088).
 *
 * A PC Order cancelled before PR 6754 left its product request at PCO_ISSUED, pointing at the
 * CANCELLED order. The fix must release exactly those rows, company-scoped, with one audit row
 * each, and a replay must write nothing.
 */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

async function migrationSql(suffix: string): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) {
    throw new Error(`expected exactly one *${suffix} migration, found ${files.length}: ${files.join(', ')}`);
  }
  return readFile(join(migrationsDir, files[0]!), 'utf8');
}

const PCO_CANCELLED_C1 = '00000000-0000-0000-0000-00000000a001';
const PCO_LIVE_C1 = '00000000-0000-0000-0000-00000000a002';
const PCO_CANCELLED_C2 = '00000000-0000-0000-0000-00000000a003';
const R_STUCK = '00000000-0000-0000-0000-00000000b001';
const R_LIVE_PCO = '00000000-0000-0000-0000-00000000b002';
const R_OTHER_COMPANY = '00000000-0000-0000-0000-00000000b003';
const R_PO_ISSUED = '00000000-0000-0000-0000-00000000b004';
const R_APPROVED = '00000000-0000-0000-0000-00000000b005';

let sql: Sql;

beforeAll(async () => {
  if (!url) return;
  const parsed = new URL(url);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error('PG integration tests refuse any non-local TEST_DATABASE_URL');
  }
  if (parsed.pathname !== '/houzs_test') {
    throw new Error('PG integration tests require the disposable houzs_test database');
  }
  sql = postgres(url, { max: 1 });
  await sql.unsafe(`
    CREATE SCHEMA IF NOT EXISTS scm;
    DROP TABLE IF EXISTS scm.entity_audit_log, scm.product_requests, scm.purchase_consignment_orders CASCADE;
    CREATE TABLE scm.purchase_consignment_orders (
      id uuid PRIMARY KEY, company_id bigint NOT NULL, pc_number text NOT NULL, status text NOT NULL
    );
    CREATE TABLE scm.product_requests (
      id uuid PRIMARY KEY, company_id bigint NOT NULL, request_no text NOT NULL, status text NOT NULL,
      pco_id uuid REFERENCES scm.purchase_consignment_orders(id), po_id uuid,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE scm.entity_audit_log (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint, entity_type text NOT NULL,
      entity_id text NOT NULL, entity_doc_no text, action text NOT NULL, actor_id uuid,
      actor_name_snapshot text, field_changes jsonb NOT NULL DEFAULT '[]'::jsonb, status_snapshot text,
      source text DEFAULT 'web', note text, created_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO scm.purchase_consignment_orders (id, company_id, pc_number, status) VALUES
      ('${PCO_CANCELLED_C1}', 1, 'HC-PCO-2612-038', 'CANCELLED'),
      ('${PCO_LIVE_C1}',      1, 'HC-PCO-2612-039', 'SUBMITTED'),
      ('${PCO_CANCELLED_C2}', 2, 'HC-PCO-2612-040', 'CANCELLED');
    INSERT INTO scm.product_requests (id, company_id, request_no, status, pco_id, po_id) VALUES
      ('${R_STUCK}',         1, 'PDR-2612-027', 'PCO_ISSUED', '${PCO_CANCELLED_C1}', NULL),
      ('${R_LIVE_PCO}',      1, 'PDR-2612-028', 'PCO_ISSUED', '${PCO_LIVE_C1}', NULL),
      ('${R_OTHER_COMPANY}', 2, 'PDR-2612-029', 'PCO_ISSUED', '${PCO_CANCELLED_C1}', NULL),
      ('${R_PO_ISSUED}',     1, 'PDR-2612-030', 'PO_ISSUED', NULL, NULL),
      ('${R_APPROVED}',      1, 'PDR-2612-031', 'APPROVED', NULL, NULL);
  `);
});

afterAll(async () => {
  if (sql) await sql.end();
});

describePg('20261222T0900 release PDRs stuck on a cancelled PC Order', () => {
  test('frees only the company-scoped PCO_ISSUED row on a CANCELLED order, with one audit row', async () => {
    await sql.unsafe(await migrationSql('_scm_release_pdrs_on_cancelled_pco.sql'));

    const rows = await sql<{ id: string; status: string; pco_id: string | null }[]>`
      SELECT id, status, pco_id FROM scm.product_requests ORDER BY request_no`;
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));

    expect(byId[R_STUCK]).toEqual({ id: R_STUCK, status: 'APPROVED', pco_id: null });
    expect(byId[R_LIVE_PCO]).toEqual({ id: R_LIVE_PCO, status: 'PCO_ISSUED', pco_id: PCO_LIVE_C1 });
    expect(byId[R_OTHER_COMPANY]).toEqual({ id: R_OTHER_COMPANY, status: 'PCO_ISSUED', pco_id: PCO_CANCELLED_C1 });
    expect(byId[R_PO_ISSUED]).toEqual({ id: R_PO_ISSUED, status: 'PO_ISSUED', pco_id: null });
    expect(byId[R_APPROVED]).toEqual({ id: R_APPROVED, status: 'APPROVED', pco_id: null });

    const audit = await sql<{ entity_id: string; company_id: string; status_snapshot: string; source: string; note: string; field_changes: { field: string; from: unknown; to: unknown }[] }[]>`
      SELECT entity_id, company_id, status_snapshot, source, note, field_changes
        FROM scm.entity_audit_log WHERE entity_type = 'PRODUCT_REQUEST'`;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      entity_id: R_STUCK, company_id: '1', status_snapshot: 'APPROVED', source: 'migration', note: 'HC-PCO-2612-038 cancelled',
    });
    expect(audit[0]!.field_changes).toEqual([
      { field: 'status', from: 'PCO_ISSUED', to: 'APPROVED' },
      { field: 'pcoNumber', from: 'HC-PCO-2612-038', to: null },
    ]);
  });

  test('a replay writes nothing more', async () => {
    const before = await sql<{ n: string }[]>`SELECT count(*)::text AS n FROM scm.entity_audit_log`;
    await sql.unsafe(await migrationSql('_scm_release_pdrs_on_cancelled_pco.sql'));
    const after = await sql<{ n: string }[]>`SELECT count(*)::text AS n FROM scm.entity_audit_log`;
    expect(after[0]!.n).toBe(before[0]!.n);
  });
});
