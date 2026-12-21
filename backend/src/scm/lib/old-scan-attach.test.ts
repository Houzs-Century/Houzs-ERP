import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../env';

const h = vi.hoisted(() => ({ svc: null as unknown }));
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => h.svc }));

import { attachOldScans, OLD_SCANS_ACTOR, OLD_SCANS_KEY, type OldScanDoc, type OldScanState } from './old-scan-attach';

type Row = Record<string, unknown>;
const fake = <T,>(v: unknown): T => v as T;

let tables: Record<string, Row[]>;
let kept: Map<string, string>;
let env: Env;

function query(table: string) {
  const preds: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  let added: Row | null = null;
  const run = () => {
    const rows = (tables[table] ??= []);
    if (added) { rows.push(added); return { data: [added], error: null }; }
    const hit = rows.filter((r) => preds.every((p) => p(r)));
    if (patch) for (const r of hit) Object.assign(r, patch);
    return { data: hit, error: null };
  };
  const one = async () => { const { data, error } = run(); return { data: data[0] ?? null, error }; };
  const q = {
    select: () => q, limit: () => q,
    insert: (r: Row) => { added = r; return q; },
    update: (p: Row) => { patch = p; return q; },
    eq: (col: string, v: unknown) => { preds.push((r) => String(r[col]) === String(v)); return q; },
    maybeSingle: one, single: one,
    then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, no),
  };
  return q;
}

const doc = (n: number, kind: 'GR' | 'PI' = 'PI'): OldScanDoc => ({ kind, jobId: `job-${n}`, companyId: 2, docId: `doc-${n}`, docNo: `DOC-${n}` });
const start = (todo: OldScanDoc[]) => {
  const state: OldScanState = { total: todo.length, attached: 0, hadFiles: [], missed: [], todo };
  tables.app_config = [{ key: OLD_SCANS_KEY, value: JSON.stringify(state) }];
  tables.scan_jobs = todo.map((d) => ({ id: d.jobId, company_id: d.companyId, image_keys: [`scan-jobs/${d.jobId}/0`], file_name: 'bill.pdf', page_from: null, page_to: null }));
  for (const d of todo) kept.set(`scan-jobs/${d.jobId}/0`, d.jobId);
};
const state = () => JSON.parse(String(tables.app_config[0].value)) as OldScanState;

beforeEach(() => {
  tables = {};
  kept = new Map();
  h.svc = { from: query };
  const bucket = {
    get: async (k: string) => (kept.has(k) ? { httpMetadata: { contentType: 'application/pdf' }, arrayBuffer: async () => new TextEncoder().encode(kept.get(k)).buffer } : null),
    put: async (k: string) => { kept.set(k, 'copy'); },
  };
  env = fake<Env>({ SO_ITEM_PHOTOS: bucket, SLIPS: bucket });
});

describe('attachOldScans', () => {
  test('does nothing until the list has been written', async () => {
    expect(await attachOldScans(env)).toEqual({ done: 0, left: 0 });
    expect(tables.app_config).toEqual([]);
  });

  test('puts the kept original on the PI and on the GRN, under one name of its own', async () => {
    start([doc(1), doc(2, 'GR')]);
    expect(await attachOldScans(env)).toEqual({ done: 2, left: 0 });
    expect(tables.purchase_invoice_files).toMatchObject([{ purchase_invoice_id: 'doc-1', company_id: 2, file_name: 'bill.pdf', created_by: OLD_SCANS_ACTOR }]);
    expect(tables.grn_files).toMatchObject([{ grn_id: 'doc-2', company_id: 2, created_by: OLD_SCANS_ACTOR }]);
    expect(kept.has('scan-jobs/job-1/0')).toBe(true);
    expect(state()).toMatchObject({ total: 2, attached: 2, missed: [], todo: [] });
  });

  test('leaves a document that already has a file alone', async () => {
    start([doc(1)]);
    tables.purchase_invoice_files = [{ id: 'f', company_id: 2, purchase_invoice_id: 'doc-1' }];
    await attachOldScans(env);
    expect(tables.purchase_invoice_files).toHaveLength(1);
    expect(state()).toMatchObject({ attached: 0, hadFiles: ['DOC-1'], todo: [] });
  });

  test('names a document whose original is gone and goes on with the rest', async () => {
    start([doc(1), doc(2)]);
    kept.delete('scan-jobs/job-1/0');
    await attachOldScans(env);
    expect(state()).toMatchObject({ attached: 1, missed: ['DOC-1'], todo: [] });
  });

  test('takes 40 a run, and a file removed later does not come back', async () => {
    start(Array.from({ length: 45 }, (_, i) => doc(i)));
    expect(await attachOldScans(env)).toEqual({ done: 40, left: 5 });
    tables.purchase_invoice_files = [];
    expect(await attachOldScans(env)).toEqual({ done: 5, left: 0 });
    expect(await attachOldScans(env)).toEqual({ done: 0, left: 0 });
    expect(tables.purchase_invoice_files).toHaveLength(5);
  });
});
