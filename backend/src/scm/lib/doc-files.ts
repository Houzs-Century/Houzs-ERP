// ----------------------------------------------------------------------------
// doc-files — ONE home for a money document's EVIDENCE: the files it keeps
// beside itself (a voucher's scanned bill, an AP invoice's supplier bill).
//
// Born 2026-09-06 when the AP invoice wanted what the PV already had (owner:
// 附件也一起做). routes/pv-files.ts (2026-09-03) was the only copy; a second
// document meant a second MIME allowlist, size cap, key layout and four
// handlers — so the copy became this factory. What differs per document is
// the spec: the index table and its FK column, the R2 key prefix, who may
// write, how the document loads, and the two refusals — a CLOSED document
// takes no more evidence, a LOCKED one keeps what it has.
//
// Bytes live in the SLIPS R2 bucket (the one binding that exists — see
// slips.ts's history) under <keyPrefix>/<company>/<doc>/<uuid>.<ext>; the
// index row's sort_no = attach order = print order. Reading rides the
// document's own guard; upload and delete take the spec's write keys.
// ----------------------------------------------------------------------------

import { hasHouzsPerm } from './houzs-perms';
import { requireActiveCompanyId, scopeToCompany } from './companyScope';
import { assertAuditWritable, auditUnavailableBody, compactChanges, fieldChange, recordEntityAudit, type EntityType } from './entity-audit';
import { isOfficeMime, OFFICE_FILE_EXT } from './office-files';
import type { PdfAttachment } from './pdf-attach';
import { linkScanFiles, type ScanFileKind } from './scan-files';
import { sha256Hex } from './scan-ocr';

type Row = Record<string, any>;

export const DOC_FILE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
export const MAX_DOC_FILE_BYTES = 20 * 1024 * 1024;

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf',
};

/** What a spec's loader hands back: the document's id and the two states the
    handlers refuse on — `closed` takes no more evidence (cancelled), `locked`
    keeps what it has (checked / approved / posted, as each document decides).
    `docNo` and `status` name it on the trail, for a spec that keeps one. */
export type DocForFiles = { id: string; closed: boolean; locked: boolean; docNo?: string | null; status?: string | null };

export type DocFilesSpec = {
  table: string;
  fkColumn: string;
  keyPrefix: string;
  writePerms: readonly string[];
  mayWrite?: (c: any) => boolean;
  load: (c: any) => Promise<{ doc: DocForFiles } | { resp: Response }>;
  closedRefusal: { error: string; message: string };
  lockedRefusal: { error: string; message: string };
  /** Set when the document must keep at least one file (a payment request's
      bill, owner 2026-10-01: 申请一定要有) — removing the last one is refused. */
  keepOne?: { error: string; message: string };
  /** Set when a removal goes on the document's own history (entity_audit_log):
      who removed which file (owner 2026-11-09, a voucher's file after its
      check). The trail must be writable first, or nothing is removed. */
  trail?: { entityType: EntityType };
  /** The scan kind whose kept original (scm.scan_files) an attached file links
      to by its bytes (HC-0006 T7), or null when this document is never scanned. */
  scanKind: ScanFileKind | null;
  takesOffice: boolean;
};

type Bucket = {
  put: (k: string, v: ArrayBuffer, o?: unknown) => Promise<unknown>;
  get: (k: string) => Promise<any>;
  delete: (k: string) => Promise<unknown>;
};

const bucketOf = (c: any): Bucket | undefined => (c.env as { SLIPS?: Bucket }).SLIPS;
const noBucket = (c: any): Response => c.json({ error: 'r2_not_configured', reason: 'R2 binding SLIPS not configured' }, 500);

export const decodeBase64 = (b64: string): Uint8Array | null => {
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch { return null; }
};

/** One file onto one document: the bytes under the document's own key, then its
 *  index row, last in attach order. The caller has checked the document, the
 *  type and the size. */
export async function storeDocFile(
  bucket: { put(k: string, v: ArrayBuffer, o?: { httpMetadata?: { contentType?: string } }): Promise<unknown> },
  sb: any,
  spec: Pick<DocFilesSpec, 'table' | 'fkColumn' | 'keyPrefix'>,
  f: { companyId: number; docId: string; fileName: string; mime: string; bytes: ArrayBuffer; createdBy: string },
): Promise<{ file: Row } | { error: 'load_failed' | 'save_failed'; reason: string }> {
  const { data: existing, error: exErr } = await sb.from(spec.table)
    .select('sort_no').eq('company_id', f.companyId).eq(spec.fkColumn, f.docId);
  if (exErr) return { error: 'load_failed', reason: exErr.message };
  const sortNo = ((existing ?? []) as Row[]).reduce((m, r) => Math.max(m, Number(r.sort_no ?? 0)), 0) + 1;

  const fileKey = `${spec.keyPrefix}/${f.companyId}/${f.docId}/${crypto.randomUUID()}.${EXT[f.mime] ?? OFFICE_FILE_EXT[f.mime]}`;
  await bucket.put(fileKey, f.bytes, { httpMetadata: { contentType: f.mime } });

  const { data: row, error: insErr } = await sb.from(spec.table).insert({
    company_id: f.companyId,
    [spec.fkColumn]: f.docId,
    file_key: fileKey,
    file_name: f.fileName,
    mime: f.mime,
    size_bytes: f.bytes.byteLength,
    sort_no: sortNo,
    created_by: f.createdBy,
  }).select('id, file_name, mime, size_bytes, sort_no').single();
  if (insErr || !row) return { error: 'save_failed', reason: insErr?.message ?? 'insert returned nothing' };
  return { file: row as Row };
}

export function makeDocFileHandlers(spec: DocFilesSpec) {
  const canWrite = (c: any): boolean => (spec.mayWrite ? spec.mayWrite(c) : spec.writePerms.some((k) => hasHouzsPerm(c, k)));
  const noPerm = (c: any): Response => c.json({ error: "You don't have permission to do that." }, 403);

  const upload = async (c: any): Promise<Response> => {
    if (!canWrite(c)) return noPerm(c);
    const bucket = bucketOf(c);
    if (!bucket) return noBucket(c);

    const found = await spec.load(c);
    if ('resp' in found) return found.resp;
    if (found.doc.closed) return c.json(spec.closedRefusal, 409);
    let body: any;
    try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
    const fileName = String(body.fileName ?? '').trim() || 'bill';
    /* Two spellings some tools write (owner 2026-10-15: attach 不到 pdf) read as the real one. */
    const mime = String(body.mime ?? '').trim().toLowerCase().replace(/^application\/x-pdf$/, 'application/pdf').replace(/^image\/jpg$/, 'image/jpeg');
    const b64 = String(body.dataBase64 ?? '');
    const office = spec.takesOffice && isOfficeMime(mime);
    if (!DOC_FILE_MIMES.has(mime) && !office) {
      const takes = spec.takesOffice ? 'an image, a PDF, an Excel or a Word file' : 'an image or a PDF';
      return c.json({ error: 'bad_mime', message: `${mime || '(none)'} is not ${takes}.` }, 400);
    }
    if (!b64) return c.json({ error: 'no_data' }, 400);
    const bytes = decodeBase64(b64);
    if (!bytes) return c.json({ error: 'bad_base64' }, 400);
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_DOC_FILE_BYTES) {
      return c.json({ error: 'bad_size', message: `Files are capped at ${MAX_DOC_FILE_BYTES / 1024 / 1024}MB.` }, 400);
    }

    const co = requireActiveCompanyId(c);
    if (!co.ok) return c.json({ error: 'no_company' }, 409);
    const sb = c.get('supabase');

    const saved = await storeDocFile(bucket, sb, spec, {
      companyId: co.companyId, docId: found.doc.id, fileName, mime, bytes: bytes.buffer as ArrayBuffer, createdBy: String(c.get('user')?.id ?? ''),
    });
    if ('error' in saved) return c.json(saved, 500);
    if (spec.scanKind && !office) {
      await linkScanFiles(sb, { companyId: co.companyId, kind: spec.scanKind, documentId: found.doc.id, keys: [], sha256: await sha256Hex(bytes.buffer as ArrayBuffer) });
    }
    return c.json({ ok: true, file: saved.file }, 201);
  };

  const list = async (c: any): Promise<Response> => {
    const found = await spec.load(c);
    if ('resp' in found) return found.resp;
    const sb = c.get('supabase');
    const { data, error } = await scopeToCompany(
      sb.from(spec.table).select('id, file_name, mime, size_bytes, sort_no, created_at, kind').eq(spec.fkColumn, found.doc.id), c,
    ).order('sort_no');
    if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
    return c.json({ files: data ?? [], locked: found.doc.locked });
  };

  const stream = async (c: any): Promise<Response> => {
    const bucket = bucketOf(c);
    if (!bucket) return noBucket(c);
    const found = await spec.load(c);
    if ('resp' in found) return found.resp;
    const sb = c.get('supabase');
    const { data: row, error } = await scopeToCompany(
      sb.from(spec.table).select('file_key, mime, file_name').eq(spec.fkColumn, found.doc.id).eq('id', c.req.param('fileId')), c,
    ).maybeSingle();
    if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
    if (!row) return c.json({ error: 'not_found' }, 404);
    const obj = await bucket.get((row as Row).file_key);
    if (!obj) return c.json({ error: 'object_missing', message: 'The index row exists but the stored file is gone.' }, 404);
    return new Response(obj.body, {
      headers: {
        'content-type': (row as Row).mime,
        'content-disposition': `${isOfficeMime(String((row as Row).mime)) ? 'attachment' : 'inline'}; filename="${String((row as Row).file_name).replace(/"/g, '')}"`,
        'cache-control': 'private, max-age=300',
      },
    });
  };

  const remove = async (c: any): Promise<Response> => {
    if (!canWrite(c)) return noPerm(c);
    const bucket = bucketOf(c);
    if (!bucket) return noBucket(c);
    const found = await spec.load(c);
    if ('resp' in found) return found.resp;
    if (found.doc.locked) return c.json(spec.lockedRefusal, 409);
    const sb = c.get('supabase');
    const { data: row, error } = await scopeToCompany(
      sb.from(spec.table).select('id, file_key, file_name, company_id').eq(spec.fkColumn, found.doc.id).eq('id', c.req.param('fileId')), c,
    ).maybeSingle();
    if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
    if (!row) return c.json({ error: 'not_found' }, 404);
    if (spec.keepOne) {
      const { data: all, error: allErr } = await scopeToCompany(sb.from(spec.table).select('id').eq(spec.fkColumn, found.doc.id), c);
      if (allErr) return c.json({ error: 'load_failed', reason: allErr.message }, 500);
      if (((all ?? []) as Row[]).length <= 1) return c.json(spec.keepOne, 409);
    }
    const companyId = Number((row as Row).company_id);
    if (spec.trail) {
      const pf = await assertAuditWritable(sb, { entityType: spec.trail.entityType, entityId: found.doc.id, action: 'UPDATE', companyId });
      if (!pf.ok) return c.json(auditUnavailableBody(), 409);
    }
    const { error: delErr } = await sb.from(spec.table)
      .delete().eq('company_id', (row as Row).company_id).eq('id', (row as Row).id);
    if (delErr) return c.json({ error: 'delete_failed', reason: delErr.message }, 500);
    await bucket.delete((row as Row).file_key);
    if (spec.trail) {
      await recordEntityAudit(sb, {
        entityType: spec.trail.entityType, entityId: found.doc.id, entityDocNo: found.doc.docNo ?? null,
        action: 'UPDATE', actor: c.get('houzsUser'), companyId,
        statusSnapshot: found.doc.status ?? null,
        fieldChanges: compactChanges([fieldChange('fileRemoved', (row as Row).file_name ?? null, null)]),
      });
    }
    return c.json({ ok: true });
  };

  return { upload, list, stream, remove };
}

/**
 * A document's stored files as print attachments, sort order. A row whose R2
 * object is gone becomes a notice page (the index said it existed; paper must
 * say it didn't print). `label` prefixes each file's name so the notice page
 * can say WHICH document's file it was — the bundle prints a voucher's own
 * files unlabelled and the bills it pays under their invoice number.
 */
export type DocAttachmentRef = { key: string; fileName: string; mime: string };

/** The index half of loadDocAttachments: which files, in sort order, named
 *  under `label` — no bytes yet, so a caller can fetch many docs' bytes in one
 *  bounded wave (pv-files.ts print bundle). */
export async function listDocAttachmentRefs(
  c: any,
  spec: Pick<DocFilesSpec, 'table' | 'fkColumn'>,
  docId: string,
  label: string,
): Promise<{ refs: DocAttachmentRef[] } | { error: string }> {
  const sb = c.get('supabase');
  const { data: fileRows, error: listErr } = await scopeToCompany(
    sb.from(spec.table).select('file_key, file_name, mime, sort_no').eq(spec.fkColumn, docId), c,
  ).order('sort_no');
  if (listErr) return { error: listErr.message };
  return {
    refs: ((fileRows ?? []) as Row[]).map((row) => ({
      key: String(row.file_key),
      fileName: label ? `${label} · ${String(row.file_name)}` : String(row.file_name),
      mime: String(row.mime),
    })),
  };
}

/** The bytes half: one R2 read. A gone object becomes a notice entry — the
 *  index said it existed, so paper must say it did not print. */
export async function fetchDocAttachment(bucket: Pick<Bucket, 'get'>, ref: DocAttachmentRef): Promise<PdfAttachment> {
  if (isOfficeMime(ref.mime)) return { fileName: ref.fileName, mime: ref.mime, bytes: new ArrayBuffer(0) };
  const obj = await bucket.get(ref.key);
  if (!obj) return { fileName: `${ref.fileName} (stored file missing)`, mime: 'application/x-missing', bytes: new ArrayBuffer(0) };
  const bytes: ArrayBuffer = typeof obj.arrayBuffer === 'function'
    ? await obj.arrayBuffer()
    : await new Response(obj.body).arrayBuffer();
  return { fileName: ref.fileName, mime: ref.mime, bytes };
}

export async function loadDocAttachments(
  c: any,
  bucket: Pick<Bucket, 'get'>,
  spec: Pick<DocFilesSpec, 'table' | 'fkColumn'>,
  docId: string,
  label = '',
): Promise<{ files: PdfAttachment[] } | { error: string }> {
  const listed = await listDocAttachmentRefs(c, spec, docId, label);
  if ('error' in listed) return listed;
  const files: PdfAttachment[] = [];
  for (const ref of listed.refs) files.push(await fetchDocAttachment(bucket, ref));
  return { files };
}
