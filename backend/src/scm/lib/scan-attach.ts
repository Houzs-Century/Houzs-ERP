import type { SupabaseClient as SupabaseClientGeneric } from '@supabase/supabase-js';
import type { Env } from '../env';
import { GRN_FILES, PURCHASE_INVOICE_FILES } from '../routes/flow-doc-files';
import { DOC_FILE_MIMES, storeDocFile } from './doc-files';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped service client every scm route uses (grn-scan-draft.ts)
type SupabaseClient = SupabaseClientGeneric<any, any, any>;

const SPEC = { GR: GRN_FILES, PI: PURCHASE_INVOICE_FILES } as const;

type ScanRow = { image_keys: string[] | null; file_name: string | null; page_from: number | null; page_to: number | null };

/** What the kept file is called on the document: the uploaded name, plus the
 *  pages it was cut from, or which photo it is when one scan had several. */
export function scanFileName(row: Pick<ScanRow, 'file_name' | 'page_from' | 'page_to'>, index: number, count: number): string {
  const full = row.file_name?.trim() || 'Scan';
  const dot = full.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [full.slice(0, dot), full.slice(dot)] : [full, ''];
  const pages = row.page_from == null ? '' : row.page_to == null || row.page_to === row.page_from ? ` p${row.page_from}` : ` p${row.page_from}-${row.page_to}`;
  return `${stem}${pages}${count > 1 ? ` (${index + 1})` : ''}${ext}`;
}

/** Puts the scanned original in the Files of every document the scan created.
 *  Each document gets its own copy of the bytes, so one scan can serve several
 *  documents and removing a document's file never removes the kept scan. The
 *  document already exists by now, so a failure is a sentence for the operator,
 *  never a refusal; null when every file is attached. */
export async function attachScanToDocs(
  env: Pick<Env, 'SO_ITEM_PHOTOS' | 'SLIPS'>,
  svc: SupabaseClient,
  f: { kind: keyof typeof SPEC; jobId: string; companyId: number | null; docs: ReadonlyArray<{ id: string; docNo: string }>; createdBy: string },
): Promise<string | null> {
  const failed = (docs: ReadonlyArray<{ docNo: string }>, why: string): string => {
    console.warn(`[scan attach ${f.kind}]`, f.jobId, why);
    return `The scan could not be attached to ${docs.map((d) => d.docNo).join(', ')}. Open it and attach the file by hand.`;
  };
  if (f.docs.length === 0) return null;
  try {
    const { companyId } = f;
    const slips = env.SLIPS;
    if (companyId == null || !slips) return failed(f.docs, companyId == null ? 'no company' : 'no file store');
    const { data, error } = await svc.from('scan_jobs').select('image_keys, file_name, page_from, page_to')
      .eq('id', f.jobId).eq('company_id', companyId).maybeSingle();
    if (error) return failed(f.docs, error.message);
    const row = data as ScanRow | null;
    const keys = row?.image_keys ?? [];
    if (!row || keys.length === 0) return failed(f.docs, 'no kept file on the scan');

    const originals: Array<{ fileName: string; mime: string; bytes: ArrayBuffer }> = [];
    for (const [i, key] of keys.entries()) {
      const obj = await env.SO_ITEM_PHOTOS.get(key);
      const mime = obj?.httpMetadata?.contentType ?? '';
      if (!obj || !DOC_FILE_MIMES.has(mime)) return failed(f.docs, `${key}: ${obj ? `type ${mime || 'unknown'}` : 'file missing'}`);
      originals.push({ fileName: scanFileName(row, i, keys.length), mime, bytes: await obj.arrayBuffer() });
    }

    const missed: Array<{ docNo: string }> = [];
    for (const doc of f.docs) {
      for (const o of originals) {
        const saved = await storeDocFile(slips, svc, SPEC[f.kind], { companyId, docId: doc.id, createdBy: f.createdBy, ...o });
        if ('error' in saved) { console.warn(`[scan attach ${f.kind}]`, doc.docNo, saved.reason); missed.push(doc); break; }
      }
    }
    return missed.length > 0 ? failed(missed, 'index row not saved') : null;
  } catch (e) {
    return failed(f.docs, (e as Error).message);
  }
}
