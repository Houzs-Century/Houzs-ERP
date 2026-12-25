import { pdfKind, pickDateAmount, type PdfServerKind } from "./mcp-actions";
import { filePart, partArg, type FileItem, type ImageItem, type ResourceItem } from "./mcp-file-parts";
import { docTitle, fetchKind, typeWord } from "./mcp-quick";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (v == null ? "" : String(v).trim());

export type { ImageItem, ResourceItem };

export type DocumentHit = { type: string; id: string; title: string; subtitle: string };

const norm = (s: string): string => s.trim().toUpperCase();

/** Records get_document opens besides the fetch kinds: a product (its photos) and a member of staff (their picture). */
export const RECORD_TYPES = new Set(["product", "user"]);
const openable = (type: string): boolean => !!fetchKind(type) || RECORD_TYPES.has(type);

/**
 * The one search hit whose number, code or name is exactly `number` (case and spaces ignored), among the types
 * get_document can open. A near miss is not taken: the other hits come back as candidates for the person to choose from.
 */
export function pickDocumentHit(searchBody: unknown, number: string): { hit: DocumentHit | null; candidates: string[] } {
  const hits = arr(obj(searchBody).hits)
    .map(obj)
    .filter((h) => openable(str(h.type)) && str(h.id))
    .map((h) => ({ type: str(h.type), id: str(h.id), title: str(h.title), subtitle: str(h.subtitle) }));
  const want = norm(number);
  const names = (h: DocumentHit): string[] => [h.title, h.id, ...h.title.split(" · ")].map(norm);
  const exact = hits.filter((h) => names(h).includes(want));
  const sameType = exact.length > 1 ? exact.filter((h) => h.type === exact[0].type && h.id === exact[0].id) : exact;
  return { hit: exact.length > 0 && sameType.length === exact.length ? exact[0] : null, candidates: hits.slice(0, 10).map((h) => `${typeWord(h.type)} ${h.title || h.id}`) };
}

const STATUS_KEYS = ["status", "doc_status", "state"];
const PARTY_KEYS = ["debtor_name", "customer_name", "party_name", "payee_name", "supplier_name", "name"];
const LINE_KEYS = ["items", "lines", "line_items"];
const LINE_SHOWN = 30;

function header(detail: unknown): Obj {
  const top = obj(detail);
  const nested = Object.values(top).find((v) => v && typeof v === "object" && !Array.isArray(v));
  return nested ? obj(nested) : top;
}

function firstOf(level: Obj, keys: readonly string[]): string | null {
  for (const k of keys) {
    const v = str(level[k]);
    if (v) return v;
  }
  return null;
}

function lineOf(l: Obj): Obj {
  const out: Obj = {};
  const code = firstOf(l, ["item_code", "code", "debit_account_code", "account_code"]);
  const desc = firstOf(l, ["description", "material_name", "name"]);
  const qty = l.qty ?? l.qty_received ?? l.qty_returned ?? l.quantity;
  const sen = l.line_total_sen ?? l.total_sen ?? l.amount_sen ?? l.refund_sen;
  if (code) out.code = code;
  if (desc) out.description = desc.slice(0, 160);
  if (qty != null && Number.isFinite(Number(qty))) out.qty = Number(qty);
  if (sen != null && Number.isFinite(Number(sen))) out.amountRM = Math.round(Number(sen)) / 100;
  return out;
}

/** A document's key data from its detail read: number, date, status, party, amount and its lines (at most 30). */
export function documentSummary(type: string, rowId: string, detail: unknown): Obj {
  const top = obj(detail);
  const h = header(detail);
  const supplier = obj(h.supplier);
  const { date, amountRM } = pickDateAmount(detail);
  const lineArr = LINE_KEYS.map((k) => top[k]).find(Array.isArray) as unknown[] | undefined;
  const lines = (lineArr ?? []).map(obj);
  const out: Obj = {
    document: docTitle(type, rowId, detail),
    type,
    date,
    status: firstOf(h, STATUS_KEYS),
    party: firstOf(h, PARTY_KEYS) ?? (str(supplier.name) || null),
    amountRM,
    lineCount: lines.length,
    lines: lines.slice(0, LINE_SHOWN).map(lineOf),
  };
  if (lines.length > LINE_SHOWN) out.linesNote = `First ${LINE_SHOWN} of ${lines.length} lines; the PDF has them all.`;
  return out;
}

export type FetchedFile = { status: number; contentType: string; body: Uint8Array };

/** One file a record's page shows: its key within the record, and the route (read as the person) that serves it, or its bytes when stored on the record. */
export type FileRef = { key: string; name: string; mimeType: string | null; size: number | null; path: string; inline?: FetchedFile };

/** The documents whose pages keep files through the shared doc-files routes (`GET <doc>/:id/files`). */
export const FILE_LIST_TYPES = new Set(["grn", "purchase_invoice", "delivery_return", "credit_note", "payment_voucher"]);

const num = (v: unknown): number | null => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/** `GET <doc>/:id/files` → one ref per file, in the page's order. */
export function filesListRefs(apiBase: string, body: unknown): FileRef[] {
  return arr(obj(body).files)
    .map(obj)
    .filter((f) => str(f.id))
    .sort((a, b) => Number(a.sort_no ?? 0) - Number(b.sort_no ?? 0))
    .map((f) => ({ key: `file/${str(f.id)}`, name: str(f.file_name) || `file-${str(f.id)}`, mimeType: str(f.mime) || null, size: num(f.size_bytes), path: `${apiBase}/files/${encodeURIComponent(str(f.id))}` }));
}

/** A delivery order's POD photos (`GET /delivery-orders-mfg/:id/pod-photo/:n`), counted from the unredacted row (the legacy single key is an `r2_key`). */
export function doPodRefs(apiBase: string, rawDetail: unknown): FileRef[] {
  const h = header(rawDetail);
  const n = arr(h.pod_photo_keys).length || (str(h.pod_r2_key) ? 1 : 0);
  return Array.from({ length: Math.min(n, 30) }, (_, i) => ({ key: `pod/${i}`, name: `POD photo ${i + 1}`, mimeType: null, size: null, path: `${apiBase}/pod-photo/${i}` }));
}

/** A service case's attachments, from its unredacted detail read (`attachments[]`), served by `GET /api/assr/attachments/<key>`. */
export function assrRefs(rawDetail: unknown): FileRef[] {
  return arr(obj(rawDetail).attachments)
    .map(obj)
    .filter((a) => str(a.r2_key) && !a.archived_at)
    .map((a) => ({
      key: `assr/${str(a.id) || str(a.r2_key)}`,
      name: str(a.file_name) || "attachment",
      mimeType: str(a.content_type) || null,
      size: null,
      path: `/api/assr/attachments/${str(a.r2_key).split("/").map(encodeURIComponent).join("/")}`,
    }));
}

const DATA_URL = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i;

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Images stored on the record itself as data URLs (a signature pad's capture), found anywhere in its detail read. */
export function inlineImageRefs(detail: unknown): FileRef[] {
  const out: FileRef[] = [];
  const walk = (v: unknown, key: string, depth: number): void => {
    if (depth > 6 || out.length >= 20) return;
    if (typeof v === "string") {
      const m = DATA_URL.exec(v.trim());
      if (!m) return;
      const body = fromBase64(m[2]);
      const mime = m[1].toLowerCase();
      out.push({ key: `inline/${out.length}`, name: key.replace(/_/g, " ") || "image", mimeType: mime, size: body.byteLength, path: "", inline: { status: 200, contentType: mime, body } });
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${key} ${i + 1}`, depth + 1));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v as Obj)) walk(x, k, depth + 1);
  };
  walk(detail, "", 0);
  return out;
}

/** A product model's gallery (`GET /api/scm/product-models/:id/photos`), primary first, as the product page shows it. */
export function productPhotoRefs(code: string, body: unknown): FileRef[] {
  return arr(obj(body).photos)
    .map(obj)
    .filter((p) => str(p.url).startsWith("/api/"))
    .map((p, i) => ({ key: `photo/${str(p.id) || str(p.url)}`, name: `${code} photo ${i + 1}${p.is_primary ? " (main)" : ""}`, mimeType: null, size: null, path: str(p.url) }));
}

/** The kept original scans a page opens with "View original" (`GET /api/scm/scan-files/<kind>/doc/:documentId`). */
export function scanFileRefs(kind: string, body: unknown, label: string): FileRef[] {
  return arr(obj(body).files)
    .map(obj)
    .filter((f) => str(f.id))
    .map((f, i, all) => ({
      key: `scan/${str(f.id)}`,
      name: all.length > 1 ? `${label} ${i + 1}` : label,
      mimeType: str(f.mime) || null,
      size: num(f.size_bytes),
      path: `/api/scm/scan-files/${kind}/${encodeURIComponent(str(f.id))}/content`,
    }));
}

/** Photos uploaded on a sales or purchase order's lines (`items[].photo_urls`), served by `<doc>/items/:itemId/photos/:key`. */
export function linePhotoRefs(apiPath: string, detail: unknown): FileRef[] {
  const top = obj(detail);
  const lines = (LINE_KEYS.map((k) => top[k]).find(Array.isArray) as unknown[] | undefined) ?? [];
  return lines.map(obj).flatMap((l) => {
    const itemId = str(l.id);
    const keys = arr(l.photo_urls).map(str).filter(Boolean);
    const code = str(l.item_code) || `line ${str(l.line_no) || itemId}`;
    return itemId ? keys.map((k, i) => ({ key: `line/${itemId}/${k}`, name: `${code} photo ${i + 1}`, mimeType: null, size: null, path: `${apiPath}/items/${encodeURIComponent(itemId)}/photos/${encodeURIComponent(k)}` })) : [];
  });
}

export type DocRead = { ok: true; status: number; value: unknown } | { ok: false; status: number; message: string; note: string };
export type DocPdf =
  | { ok: true; bytes: Uint8Array; filename: string; pages: number; note: string }
  | { ok: false; refused: true; status: number; message: string; note: string }
  | { ok: false; refused: false; why: string; note: string };

/** Everything get_document / get_file read or write, each as the signed-in person (routes/mcp.ts binds them). */
export type GetDocumentDeps = {
  origin: string;
  read(path: string, query?: Record<string, unknown>): Promise<DocRead>;
  readRaw(path: string, query?: Record<string, unknown>): Promise<{ status: number; value: unknown }>;
  printout(type: string, id: string): Promise<{ isError: boolean; text: string; note: string; attached: FileItem[] }>;
  renderPdf(kind: PdfServerKind, type: string, id: string): Promise<DocPdf>;
  fetchFile(path: string): Promise<FetchedFile>;
};

export type GetDocumentReply = { text: string; isError: boolean; status: number; note: string; target: string; attached: FileItem[] };

const SCAN_KINDS: Record<string, { kind: string; label: string }> = {
  sales_order: { kind: "so", label: "Original order (scan)" },
  payment_voucher: { kind: "pv", label: "Original voucher (scan)" },
};

const refusedMsg = (status: number, what: string, message: string): string => (status === 401 || status === 403 ? `no permission to the ${what}` : message);

async function documentRefs(deps: GetDocumentDeps, type: string, id: string, apiPath: string, detail: unknown): Promise<{ refs: FileRef[]; error: string | null }> {
  const refs: FileRef[] = [...inlineImageRefs(detail)];
  const errors: string[] = [];
  const scan = SCAN_KINDS[type] as { kind: string; label: string } | undefined;
  if (scan) {
    const list = await deps.read(`/api/scm/scan-files/${scan.kind}/doc/${encodeURIComponent(id)}`);
    if (list.ok) refs.push(...scanFileRefs(scan.kind, list.value, scan.label));
    else errors.push(refusedMsg(list.status, "original scans", list.message));
  }
  if (type === "sales_order" || type === "purchase_order") refs.push(...linePhotoRefs(apiPath, detail));
  if (type === "sales_order" && str(header(detail).slip_key)) refs.push({ key: "slip", name: "Payment slip", mimeType: null, size: null, path: `${apiPath}/slip-url` });
  if (FILE_LIST_TYPES.has(type)) {
    const list = await deps.read(`${apiPath}/files`);
    if (list.ok) refs.push(...filesListRefs(apiPath, list.value));
    else errors.push(refusedMsg(list.status, "files", list.message));
  }
  if (type === "delivery_order" || type === "assr_case") {
    const raw = await deps.readRaw(apiPath);
    if (raw.status !== 200) errors.push(`files not readable (HTTP ${raw.status})`);
    else refs.push(...(type === "delivery_order" ? doPodRefs(apiPath, raw.value) : assrRefs(raw.value)));
  }
  return { refs, error: errors.length ? errors.join("; ") : null };
}

type Opened = { out: Obj; page: string; pdf: boolean; refs: () => Promise<{ refs: FileRef[]; error: string | null }> };
type Refusal = { refused: { message: string; status: number; note: string } };

const encSeg = encodeURIComponent;
const refusal = (message: string, status: number, note: string): Refusal => ({ refused: { message, status, note } });

async function openProduct(deps: GetDocumentDeps, code: string): Promise<Opened | Refusal> {
  const list = await deps.read("/api/scm/mfg-products", { search: code });
  if (!list.ok) return refusal(list.message, list.status, list.note);
  const row = arr(obj(list.value).products).map(obj).find((p) => norm(str(p.code)) === norm(code));
  if (!row) return refusal(`Product ${code} is not in the company you are working in.`, 404, "not found");
  const c = str(row.code);
  const modelId = str(row.model_id);
  return {
    out: { record: `Product ${c}`, type: "product", code: c, name: str(row.name) || null, category: str(row.category) || null, description: str(row.description) || null, model: str(row.model_name) || null },
    page: `${deps.origin}/scm/products?focus=${encSeg(c)}`,
    pdf: false,
    refs: async () => {
      if (!modelId) return { refs: [], error: null };
      const photos = await deps.read(`/api/scm/product-models/${encSeg(modelId)}/photos`);
      return photos.ok ? { refs: productPhotoRefs(c, photos.value), error: null } : { refs: [], error: refusedMsg(photos.status, "photos", photos.message) };
    },
  };
}

async function openUser(deps: GetDocumentDeps, userId: string, name: string | null): Promise<Opened | Refusal> {
  const q = name ? { q: name } : undefined;
  const list = await deps.read("/api/users", q);
  if (!list.ok) return refusal(list.message, list.status, list.note);
  const row = arr(obj(list.value).users).map(obj).find((u) => str(u.id) === userId);
  if (!row) return refusal("That person is not someone you can open in the ERP.", 404, "not found");
  return {
    out: { record: `Staff ${str(row.name)}`, type: "user", name: str(row.name) || null, role: str(row.role_name) || null, position: str(row.position_name) || null, email: str(row.email) || null },
    page: `${deps.origin}/team?focus=${encSeg(userId)}`,
    pdf: false,
    refs: async () => {
      const raw = await deps.readRaw("/api/users", q);
      const me = arr(obj(raw.value).users).map(obj).find((u) => str(u.id) === userId);
      return { refs: me && str(me.profile_pic_r2_key) ? [{ key: "picture", name: "Profile picture", mimeType: null, size: null, path: `/api/users/${encSeg(userId)}/profile-pic` }] : [], error: null };
    },
  };
}

/** Opens one record as the person, through the reads its ERP page makes; a refused or missing read is passed through. */
export async function openRecord(deps: GetDocumentDeps, type: string, id: string, name: string | null): Promise<Opened | Refusal> {
  if (type === "product") return openProduct(deps, id);
  if (type === "user") return openUser(deps, id, name);
  const kind = fetchKind(type);
  if (!kind) return refusal(`A ${type.replace(/_/g, " ")} has no record to open here.`, 400, "");
  const apiPath = kind.api(id);
  const seen = await deps.read(apiPath);
  if (!seen.ok) return refusal(seen.message, seen.status, seen.note);
  return { out: documentSummary(type, id, seen.value), page: deps.origin + kind.page(id), pdf: true, refs: () => documentRefs(deps, type, id, apiPath, seen.value) };
}

/** `<type>:<recordId>:<fileKey>`: the file's owning record travels with it, so get_file can re-open that record first. */
export const fileIdOf = (type: string, id: string, key: string): string => `${type}:${id}:${key}`;

export function parseFileId(fileId: string): { type: string; id: string; key: string } | null {
  const a = fileId.indexOf(":");
  const b = a < 0 ? -1 : fileId.indexOf(":", a + 1);
  if (a <= 0 || b <= a + 1 || b === fileId.length - 1) return null;
  return { type: fileId.slice(0, a), id: fileId.slice(a + 1, b), key: fileId.slice(b + 1) };
}

const MIME_BY_EXT: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic", pdf: "application/pdf", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", csv: "text/csv", txt: "text/plain", mp4: "video/mp4" };

/** A file type from a name or key's extension; null when it has none we know. */
export function mimeFromName(name: string): string | null {
  const m = /\.([a-z0-9]{2,5})(?:$|[?#])/i.exec(name);
  return m ? (MIME_BY_EXT[m[1].toLowerCase()] ?? null) : null;
}

/** How many listed files get_document reads to learn a missing type or size. */
export const FILE_FACTS_MAX = 12;

/**
 * Fill a missing mimeType / size (owner 2026-12-14): read the file through the same route get_file uses, as the person,
 * for at most FILE_FACTS_MAX files; past that, or when the read fails, the type comes from the name. Kept scans are never
 * read here (opening one records a view), and they carry both facts already.
 */
export async function fillFileFacts(deps: Pick<GetDocumentDeps, "fetchFile">, refs: FileRef[]): Promise<FileRef[]> {
  const todo = refs.filter((r) => !r.inline && !r.key.startsWith("scan/") && (r.mimeType === null || r.size === null)).slice(0, FILE_FACTS_MAX);
  const learned = new Map<string, { mimeType: string | null; size: number | null }>();
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(
      todo.slice(i, i + 4).map(async (r) => {
        const got = await deps.fetchFile(r.path);
        if (got.status === 200) learned.set(r.key, { mimeType: got.contentType.split(";")[0].trim().toLowerCase() || null, size: got.body.byteLength });
      }),
    );
  }
  return refs.map((r) => {
    const l = learned.get(r.key);
    const mimeType = r.mimeType ?? l?.mimeType ?? mimeFromName(r.path) ?? mimeFromName(r.name);
    return { ...r, mimeType: mimeType === "application/octet-stream" ? (mimeFromName(r.name) ?? mimeType) : mimeType, size: r.size ?? l?.size ?? null };
  });
}

/**
 * get_document: one document or record by its exact number, code or name — key data, the PDF for a trading document,
 * and the LIST of files its ERP page shows ({fileId, name, mimeType, sizeKB}); the files themselves come one at a time from get_file.
 */
export async function runGetDocument(deps: GetDocumentDeps, number: string, withFiles: boolean): Promise<GetDocumentReply> {
  const target = `document:${number}`.slice(0, 200);
  const fail = (msg: string, status: number, note: string): GetDocumentReply => ({ text: msg, isError: true, status, note, target, attached: [] });
  if (!number) return fail("Give a document number or a code, e.g. HC-SO-2611-011.", 400, "");
  const found = await deps.read("/api/search", { q: number });
  if (!found.ok) return fail(found.message, found.status, found.note);
  const { hit, candidates } = pickDocumentHit(found.value, number);
  if (!hit) {
    return fail(candidates.length ? `Nothing is numbered or named exactly "${number}". Close matches: ${candidates.join("; ")}.` : `Nothing numbered "${number}" that you can open.`, 404, "not found");
  }
  const opened = await openRecord(deps, hit.type, hit.id, hit.title || null);
  if ("refused" in opened) return fail(opened.refused.message, opened.refused.status, opened.refused.note);
  const out: Obj = { ...opened.out, page: opened.page };
  const attached: FileItem[] = [];
  const notes: string[] = [];

  const spec = opened.pdf ? pdfKind(hit.type) : null;
  if (opened.pdf && !spec) out.pdf = "This record has no printout.";
  else if (spec && !spec.server) {
    const printed = await deps.printout(hit.type, hit.id);
    out.printout = printed.isError ? printed.text : (JSON.parse(printed.text || "{}") as unknown);
    attached.push(...printed.attached);
    if (printed.note) notes.push(printed.note);
  } else if (spec?.server) {
    const r = await deps.renderPdf(spec.server, hit.type, hit.id);
    if (!r.ok && r.refused) return fail(r.message, r.status, r.note);
    if (!r.ok) {
      out.pdf = `${r.why} Open the page and press Print / PDF there.`;
      notes.push(r.note);
    } else {
      const got = await filePart({ bytes: r.bytes, fileName: r.filename, mimeType: "application/pdf", uriKind: hit.type, uriId: hit.id, part: 1, callFor: (k) => `get_pdf {type: "${hit.type}", id: "${hit.id}", part: ${k}}` });
      if (got.ok) {
        attached.push(got.item);
        out.pdf = { ...got.meta, pageCount: r.pages };
      } else out.pdf = got.message;
      notes.push(r.note);
    }
  }

  if (withFiles) {
    const listed = await opened.refs();
    const { error } = listed;
    const refs = await fillFileFacts(deps, listed.refs);
    out.files = refs.map((f) => ({ fileId: fileIdOf(hit.type, hit.id, f.key), name: f.name, mimeType: f.mimeType, sizeKB: f.size == null ? null : Math.max(1, Math.round(f.size / 1024)) }));
    if (error) out.filesError = error;
    if (refs.length) out.filesHowTo = "Call get_file {id: fileId} for the file the person wants; it comes back as the image or the file itself. A file over 10 MB comes in parts: get_file {id, part: 2} and so on.";
    notes.push(`files listed ${refs.length}`);
  }
  return { text: JSON.stringify(out).slice(0, MAX_TEXT_CHARS), isError: false, status: 200, note: notes.filter(Boolean).join(" "), target: `${target} -> ${hit.type}:${hit.id}`.slice(0, 200), attached };
}

/**
 * get_file: ONE file by the fileId get_document listed. The owning record is re-opened as the person and its files
 * re-listed; only a file in that list is served, through the route the page uses. The id alone is never trusted.
 * The reply carries the file itself; over 10 MB it comes in parts (`part` 1..N).
 */
export async function runGetFile(deps: GetDocumentDeps, fileId: string, partIn: unknown): Promise<GetDocumentReply> {
  const target = `file:${fileId}`.slice(0, 200);
  const fail = (msg: string, status: number, note: string): GetDocumentReply => ({ text: msg, isError: true, status, note, target, attached: [] });
  const parsed = parseFileId(fileId.trim());
  if (!parsed) return fail("Use a fileId exactly as get_document listed it.", 400, "bad id");
  const part = partArg(partIn);
  if (part === null) return fail("part is a whole number from 1.", 400, "bad part");
  const opened = await openRecord(deps, parsed.type, parsed.id, null);
  if ("refused" in opened) return fail(opened.refused.message, opened.refused.status, opened.refused.note);
  const { refs } = await opened.refs();
  const ref = refs.find((f) => f.key === parsed.key);
  if (!ref) return fail("That file is not on this record (or no longer is). Call get_document again for the current list.", 404, "not listed");
  const got = ref.inline ?? (await deps.fetchFile(ref.path));
  if (got.status === 401 || got.status === 403) return fail("Not available to your role: you do not have permission for this file in the ERP.", got.status, "no permission");
  if (got.status !== 200) return fail(`The file could not be read (HTTP ${got.status}). Open it on the ERP page: ${opened.page}`, got.status, `file HTTP ${got.status}`);
  const mime = (got.contentType.split(";")[0] || ref.mimeType || "application/octet-stream").trim().toLowerCase();
  const fileName = ref.inline ? `${ref.name}.${mime.split("/")[1] ?? "bin"}` : ref.name;
  const sent = await filePart({ bytes: got.body, fileName, mimeType: mime, uriKind: parsed.type, uriId: parsed.id, part, callFor: (k) => `get_file {id: "${fileId.trim()}", part: ${k}}` });
  if (!sent.ok) return fail(sent.message, sent.status, `file ${got.body.byteLength}B refused`);
  return { text: JSON.stringify({ ...sent.meta, record: opened.page }), isError: false, status: 200, note: sent.note, target, attached: [sent.item] };
}

/** The text part's cap (routes/mcp.ts MAX_RESULT_CHARS); the attached PDF and file are not counted against it. */
export const MAX_TEXT_CHARS = 100_000;
