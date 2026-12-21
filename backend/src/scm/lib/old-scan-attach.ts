import type { Env } from '../env';
import { getSupabaseService } from '../../db/supabase';
import { GRN_FILES, PURCHASE_INVOICE_FILES } from '../routes/flow-doc-files';
import { attachScanToDocs } from './scan-attach';

/** app_config row holding the documents still waiting for their old scan.
 *  Row absent = nothing to do. Written once by scripts/attach-old-scans.mjs. */
export const OLD_SCANS_KEY = 'scm.old_scan_attach';

/** created_by of every file this pass puts on a document. */
export const OLD_SCANS_ACTOR = 'old-scan-attach';

const DOCS_A_RUN = 40;
const FILES = { GR: GRN_FILES, PI: PURCHASE_INVOICE_FILES } as const;

export type OldScanDoc = { kind: 'GR' | 'PI'; jobId: string; companyId: number; docId: string; docNo: string };
export type OldScanState = { total: number; attached: number; hadFiles: string[]; missed: string[]; todo: OldScanDoc[] };

/** Puts the kept original on documents scanned before scans attached themselves
 *  (owner 2026-12-21). Each document is taken off the list once, whatever
 *  happened to it, so a file somebody removes later never comes back; one that
 *  already has a file is left alone. */
export async function attachOldScans(env: Env): Promise<{ done: number; left: number }> {
  const svc = getSupabaseService(env);
  // company-scope: app_config is a global key/value config table, not per-company data.
  const { data, error } = await svc.from('app_config').select('value').eq('key', OLD_SCANS_KEY).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { done: 0, left: 0 };
  const state = JSON.parse((data as { value: string }).value) as OldScanState;
  const batch = state.todo.slice(0, DOCS_A_RUN);
  if (batch.length === 0) return { done: 0, left: 0 };

  for (const d of batch) {
    const spec = FILES[d.kind];
    const { data: files, error: filesErr } = await svc.from(spec.table).select('id').eq('company_id', d.companyId).eq(spec.fkColumn, d.docId).limit(1);
    if (filesErr) throw new Error(filesErr.message);
    if (files.length > 0) { state.hadFiles.push(d.docNo); continue; }
    const problem = await attachScanToDocs(env, svc, {
      kind: d.kind, jobId: d.jobId, companyId: d.companyId, docs: [{ id: d.docId, docNo: d.docNo }], createdBy: OLD_SCANS_ACTOR,
    });
    if (problem) state.missed.push(d.docNo);
    else state.attached += 1;
  }
  state.todo = state.todo.slice(batch.length);
  // company-scope: app_config is a global key/value config table, not per-company data.
  const { error: saveErr } = await svc.from('app_config')
    .update({ value: JSON.stringify(state), updated_at: new Date().toISOString() }).eq('key', OLD_SCANS_KEY);
  if (saveErr) throw new Error(saveErr.message);
  return { done: batch.length, left: state.todo.length };
}
