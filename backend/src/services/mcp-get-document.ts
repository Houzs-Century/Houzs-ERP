import { pdfKind, pickDateAmount, type PdfServerKind } from "./mcp-actions";
import { docTitle, fetchKind, typeWord } from "./mcp-quick";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (v == null ? "" : String(v).trim());

/** The largest PDF get_document embeds in its reply; a bigger file is left to its download link. */
export const EMBED_MAX_BYTES = 8 * 1024 * 1024;

/** An MCP embedded resource: the PDF bytes in the tool reply itself. */
export type ResourceItem = { type: "resource"; resource: { uri: string; mimeType: string; blob: string } };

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

function base64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The PDF as an embedded resource, or null (with the reason) when it is over the cap. */
export function embedPdf(bytes: Uint8Array, uri: string, maxBytes: number): { item: ResourceItem | null; note: string | null } {
  if (bytes.byteLength > maxBytes) {
    const mb = (n: number) => (n / 1024 / 1024).toFixed(1);
    return { item: null, note: `The PDF is ${mb(bytes.byteLength)} MB, over the ${mb(maxBytes)} MB that fits in a reply; use the download link.` };
  }
  return { item: { type: "resource", resource: { uri, mimeType: "application/pdf", blob: base64(bytes) } }, note: null };
}

/** At most this many files are attached to one get_document reply, and at most this many bytes of them. */
export const ATTACH_MAX_FILES = 10;
export const ATTACH_MAX_BYTES = 15 * 1024 * 1024;
/** Files past the embed caps still get a download link, until this much has been read for one reply. */
export const LINK_MAX_BYTES = 30 * 1024 * 1024;

export type ImageItem = { type: "image"; data: string; mimeType: string };

/** One file a document's page shows, and the ERP route (read as the person) that serves its bytes. */
export type AttachmentRef = { name: string; mimeType: string | null; size: number | null; path: string; probe: boolean; inline?: FetchedFile };

/** The documents whose pages keep files through the shared doc-files routes (`GET <doc>/:id/files`). */
export const FILE_LIST_TYPES = new Set(["grn", "purchase_invoice", "delivery_return", "credit_note", "payment_voucher"]);

/** `GET <doc>/:id/files` → one ref per file, in the page's order. */
export function filesListRefs(apiBase: string, body: unknown): AttachmentRef[] {
  return arr(obj(body).files)
    .map(obj)
    .filter((f) => str(f.id))
    .sort((a, b) => Number(a.sort_no ?? 0) - Number(b.sort_no ?? 0))
    .map((f) => ({
      name: str(f.file_name) || `file-${str(f.id)}`,
      mimeType: str(f.mime) || null,
      size: Number.isFinite(Number(f.size_bytes)) ? Number(f.size_bytes) : null,
      path: `${apiBase}/files/${encodeURIComponent(str(f.id))}`,
      probe: false,
    }));
}

/** A delivery order's POD photos (`GET /delivery-orders-mfg/:id/pod-photo/:n`); with no key list, one probe for the single legacy photo. */
export function doPodRefs(apiBase: string, detail: unknown): AttachmentRef[] {
  const keys = arr(header(detail).pod_photo_keys);
  const n = keys.length || 1;
  return Array.from({ length: Math.min(n, 30) }, (_, i) => ({ name: `POD photo ${i + 1}`, mimeType: null, size: null, path: `${apiBase}/pod-photo/${i}`, probe: keys.length === 0 }));
}

/** A service case's attachments, from its detail read (`attachments[]`), served by `GET /api/assr/attachments/<key>`. */
export function assrRefs(detail: unknown): AttachmentRef[] {
  return arr(obj(detail).attachments)
    .map(obj)
    .filter((a) => str(a.r2_key) && !a.archived_at)
    .map((a) => ({
      name: str(a.file_name) || "attachment",
      mimeType: str(a.content_type) || null,
      size: null,
      path: `/api/assr/attachments/${str(a.r2_key).split("/").map(encodeURIComponent).join("/")}`,
      probe: false,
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
export function inlineImageRefs(detail: unknown): AttachmentRef[] {
  const out: AttachmentRef[] = [];
  const walk = (v: unknown, key: string, depth: number): void => {
    if (depth > 6 || out.length >= 20) return;
    if (typeof v === "string") {
      const m = DATA_URL.exec(v.trim());
      if (!m) return;
      const body = fromBase64(m[2]);
      out.push({ name: key.replace(/_/g, " ") || "image", mimeType: m[1].toLowerCase(), size: body.byteLength, path: "", probe: false, inline: { status: 200, contentType: m[1].toLowerCase(), body } });
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${key} ${i + 1}`, depth + 1));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v as Obj)) walk(x, k, depth + 1);
  };
  walk(detail, "", 0);
  return out;
}

/** A product model's gallery (`GET /api/scm/product-models/:id/photos`), primary first, as the product page shows it. */
export function productPhotoRefs(code: string, body: unknown): AttachmentRef[] {
  return arr(obj(body).photos)
    .map(obj)
    .filter((p) => str(p.url).startsWith("/api/"))
    .map((p, i) => ({ name: `${code} photo ${i + 1}${p.is_primary ? " (main)" : ""}`, mimeType: null, size: null, path: str(p.url), probe: false }));
}

export type FetchedFile = { status: number; contentType: string; body: Uint8Array };
export type ListedFile = { name: string; mimeType: string | null; size: number | null; downloadUrl: string | null; embedded: boolean; note?: string };

const EMBEDDABLE_IMAGE = /^image\/(jpeg|png|webp|gif)$/;

/**
 * Read each file as the person and attach it: an image as an MCP image, anything else as an embedded resource,
 * each also parked behind a 15-minute link. Past ATTACH_MAX_FILES / ATTACH_MAX_BYTES a file is link-only; past
 * LINK_MAX_BYTES it is left to the ERP page. A refused or missing file is listed with the reason, never guessed.
 */
export async function collectAttachments(
  refs: readonly AttachmentRef[],
  fetchFile: (path: string) => Promise<FetchedFile>,
  store: (bytes: Uint8Array, contentType: string, name: string) => Promise<string>,
  page: string,
  caps: { files: number; bytes: number; linkBytes: number } = { files: ATTACH_MAX_FILES, bytes: ATTACH_MAX_BYTES, linkBytes: LINK_MAX_BYTES },
): Promise<{ items: Array<ImageItem | ResourceItem>; listed: ListedFile[]; leftOut: number }> {
  const items: Array<ImageItem | ResourceItem> = [];
  const listed: ListedFile[] = [];
  let embeddedBytes = 0;
  let readBytes = 0;
  let leftOut = 0;
  for (const ref of refs) {
    if (ref.size != null && readBytes + ref.size > caps.linkBytes) {
      leftOut += 1;
      listed.push({ name: ref.name, mimeType: ref.mimeType, size: ref.size, downloadUrl: page, embedded: false, note: "Too much for one reply; open it on the ERP page." });
      continue;
    }
    const got = ref.inline ?? (await fetchFile(ref.path));
    if ((got.status === 404 || got.status === 400) && ref.probe) continue;
    if (got.status !== 200) {
      const why = got.status === 401 || got.status === 403 ? "no permission" : `not readable (HTTP ${got.status})`;
      listed.push({ name: ref.name, mimeType: ref.mimeType, size: ref.size, downloadUrl: null, embedded: false, note: why });
      continue;
    }
    const mime = (got.contentType.split(";")[0] || ref.mimeType || "application/octet-stream").trim().toLowerCase();
    readBytes += got.body.byteLength;
    if (readBytes > caps.linkBytes) {
      leftOut += 1;
      listed.push({ name: ref.name, mimeType: mime, size: got.body.byteLength, downloadUrl: page, embedded: false, note: "Too much for one reply; open it on the ERP page." });
      continue;
    }
    const url = await store(got.body, mime, ref.inline ? `${ref.name}.${mime.split("/")[1] ?? "bin"}` : ref.name);
    const fits = items.length < caps.files && embeddedBytes + got.body.byteLength <= caps.bytes;
    if (fits) {
      embeddedBytes += got.body.byteLength;
      items.push(EMBEDDABLE_IMAGE.test(mime) ? { type: "image", data: base64(got.body), mimeType: mime } : { type: "resource", resource: { uri: url, mimeType: mime, blob: base64(got.body) } });
    } else leftOut += 1;
    listed.push({ name: ref.name, mimeType: mime, size: got.body.byteLength, downloadUrl: url, embedded: fits });
  }
  return { items, listed, leftOut };
}

export type DocRead = { ok: true; status: number; value: unknown } | { ok: false; status: number; message: string; note: string };
export type DocPdf =
  | { ok: true; bytes: Uint8Array; filename: string; pages: number; download: string; expiresAt: string; note: string }
  | { ok: false; refused: true; status: number; message: string; note: string }
  | { ok: false; refused: false; why: string; note: string };

/** Everything get_document reads or writes, each as the signed-in person (routes/mcp.ts binds them). */
export type GetDocumentDeps = {
  origin: string;
  read(path: string, query?: Record<string, unknown>): Promise<DocRead>;
  readRaw(path: string): Promise<{ status: number; value: unknown }>;
  printout(type: string, id: string): Promise<{ isError: boolean; text: string; note: string }>;
  renderPdf(kind: PdfServerKind, type: string, id: string): Promise<DocPdf>;
  fetchFile(path: string): Promise<FetchedFile>;
  store(bytes: Uint8Array, contentType: string, name: string): Promise<string>;
};

export type GetDocumentReply = { text: string; isError: boolean; status: number; note: string; target: string; attached: Array<ImageItem | ResourceItem> };

/** The kept original scans a page opens with "View original" (`GET /api/scm/scan-files/<kind>/doc/:documentId`). */
export function scanFileRefs(kind: string, body: unknown, label: string): AttachmentRef[] {
  return arr(obj(body).files)
    .map(obj)
    .filter((f) => str(f.id))
    .map((f, i, all) => ({
      name: all.length > 1 ? `${label} ${i + 1}` : label,
      mimeType: str(f.mime) || null,
      size: Number.isFinite(Number(f.size_bytes)) ? Number(f.size_bytes) : null,
      path: `/api/scm/scan-files/${kind}/${encodeURIComponent(str(f.id))}/content`,
      probe: false,
    }));
}

/** Photos uploaded on a sales or purchase order's lines (`items[].photo_urls`), served by `<doc>/items/:itemId/photos/:key`. */
export function linePhotoRefs(apiPath: string, detail: unknown): AttachmentRef[] {
  const top = obj(detail);
  const lines = (LINE_KEYS.map((k) => top[k]).find(Array.isArray) as unknown[] | undefined) ?? [];
  return lines.map(obj).flatMap((l) => {
    const itemId = str(l.id);
    const keys = arr(l.photo_urls).map(str).filter(Boolean);
    const code = str(l.item_code) || `line ${str(l.line_no) || itemId}`;
    return itemId ? keys.map((k, i) => ({ name: `${code} photo ${i + 1}`, mimeType: null, size: null, path: `${apiPath}/items/${encodeURIComponent(itemId)}/photos/${encodeURIComponent(k)}`, probe: false })) : [];
  });
}

const SCAN_KINDS: Record<string, { kind: string; label: string }> = {
  sales_order: { kind: "so", label: "Original order (scan)" },
  payment_voucher: { kind: "pv", label: "Original voucher (scan)" },
};

async function refsOf(deps: GetDocumentDeps, type: string, id: string, apiPath: string, detail: unknown): Promise<{ refs: AttachmentRef[]; error: string | null }> {
  const refs: AttachmentRef[] = [];
  const errors: string[] = [];
  const scan = SCAN_KINDS[type] as { kind: string; label: string } | undefined;
  if (scan) {
    const list = await deps.read(`/api/scm/scan-files/${scan.kind}/doc/${encodeURIComponent(id)}`);
    if (list.ok) refs.push(...scanFileRefs(scan.kind, list.value, scan.label));
    else errors.push(list.status === 401 || list.status === 403 ? "no permission to the original scans" : list.message);
  }
  if (type === "sales_order" || type === "purchase_order") refs.push(...linePhotoRefs(apiPath, detail));
  if (type === "sales_order") refs.push({ name: "Payment slip", mimeType: null, size: null, path: `${apiPath}/slip-url`, probe: true });
  if (FILE_LIST_TYPES.has(type)) {
    const list = await deps.read(`${apiPath}/files`);
    if (list.ok) refs.push(...filesListRefs(apiPath, list.value));
    else errors.push(list.status === 401 || list.status === 403 ? "no permission to the files" : list.message);
  }
  if (type === "delivery_order") refs.push(...doPodRefs(apiPath, detail));
  if (type === "assr_case") {
    const raw = await deps.readRaw(apiPath);
    if (raw.status === 200) refs.push(...assrRefs(raw.value));
    else errors.push(`files not readable (HTTP ${raw.status})`);
  }
  return { refs, error: errors.length ? errors.join("; ") : null };
}

type Opened = { out: Obj; page: string; refs: () => Promise<{ refs: AttachmentRef[]; error: string | null }> };
type Refusal = { refused: { message: string; status: number; note: string } };

const encSeg = encodeURIComponent;

async function openProduct(deps: GetDocumentDeps, hit: DocumentHit): Promise<Opened | Refusal> {
  const list = await deps.read("/api/scm/mfg-products", { search: hit.id });
  if (!list.ok) return { refused: { message: list.message, status: list.status, note: list.note } };
  const row = arr(obj(list.value).products).map(obj).find((p) => norm(str(p.code)) === norm(hit.id));
  if (!row) return { refused: { message: `Product ${hit.id} is not in the company you are working in.`, status: 404, note: "not found" } };
  const code = str(row.code);
  const out: Obj = { record: `Product ${code}`, type: "product", code, name: str(row.name) || null, category: str(row.category) || null, description: str(row.description) || null, model: str(row.model_name) || null };
  const modelId = str(row.model_id);
  return {
    out,
    page: `${deps.origin}/scm/products?focus=${encSeg(code)}`,
    refs: async () => {
      if (!modelId) return { refs: [], error: null };
      const photos = await deps.read(`/api/scm/product-models/${encSeg(modelId)}/photos`);
      if (photos.ok) return { refs: productPhotoRefs(code, photos.value), error: null };
      return { refs: [], error: photos.status === 401 || photos.status === 403 ? "no permission to the photos" : photos.message };
    },
  };
}

async function openUser(deps: GetDocumentDeps, hit: DocumentHit): Promise<Opened | Refusal> {
  const list = await deps.read("/api/users", { q: hit.title });
  if (!list.ok) return { refused: { message: list.message, status: list.status, note: list.note } };
  const row = arr(obj(list.value).users).map(obj).find((u) => str(u.id) === hit.id);
  if (!row) return { refused: { message: `${hit.title} is not someone you can open in the ERP.`, status: 404, note: "not found" } };
  const out: Obj = { record: `Staff ${str(row.name) || hit.title}`, type: "user", name: str(row.name) || hit.title, role: str(row.role_name) || null, position: str(row.position_name) || null, email: str(row.email) || null };
  return {
    out,
    page: `${deps.origin}/team?focus=${encSeg(hit.id)}`,
    refs: async () => ({ refs: [{ name: "Profile picture", mimeType: null, size: null, path: `/api/users/${encSeg(hit.id)}/profile-pic`, probe: true }], error: null }),
  };
}

/**
 * get_document: one document or record by its exact number, code or name — key data, the PDF for a trading document,
 * and the files on it (uploads, photos, signatures), all read as the person through the routes its ERP page uses.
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
  const attached: Array<ImageItem | ResourceItem> = [];
  const notes: string[] = [];
  let opened: Opened;

  if (RECORD_TYPES.has(hit.type)) {
    const r = hit.type === "product" ? await openProduct(deps, hit) : await openUser(deps, hit);
    if ("refused" in r) return fail(r.refused.message, r.refused.status, r.refused.note);
    opened = r;
  } else {
    const kind = fetchKind(hit.type);
    if (!kind) return fail(`A ${hit.type.replace(/_/g, " ")} has no record to open here.`, 400, "");
    const apiPath = kind.api(hit.id);
    const seen = await deps.read(apiPath);
    if (!seen.ok) return fail(seen.message, seen.status, seen.note);
    const out: Obj = documentSummary(hit.type, hit.id, seen.value);
    const spec = pdfKind(hit.type);
    if (!spec) out.pdf = "This record has no printout.";
    else if (!spec.server) {
      const printed = await deps.printout(hit.type, hit.id);
      out.printout = printed.isError ? printed.text : (JSON.parse(printed.text || "{}") as unknown);
      if (printed.note) notes.push(printed.note);
    } else {
      const r = await deps.renderPdf(spec.server, hit.type, hit.id);
      if (!r.ok && r.refused) return fail(r.message, r.status, r.note);
      if (!r.ok) {
        out.pdf = `${r.why} Open the page and press Print / PDF there.`;
        notes.push(r.note);
      } else {
        const embed = embedPdf(r.bytes, r.download, EMBED_MAX_BYTES);
        if (embed.item) attached.push(embed.item);
        out.pdf = { download: r.download, filename: r.filename, pages: r.pages, expiresAt: r.expiresAt, embedded: embed.item !== null, ...(embed.note ? { why: embed.note } : {}) };
        notes.push(r.note);
      }
    }
    opened = {
      out,
      page: deps.origin + kind.page(hit.id),
      refs: async () => {
        const files = await refsOf(deps, hit.type, hit.id, apiPath, seen.value);
        return { refs: [...inlineImageRefs(seen.value), ...files.refs], error: files.error };
      },
    };
  }

  const out: Obj = { ...opened.out, page: opened.page };
  if (withFiles) {
    const { refs, error } = await opened.refs();
    const files = await collectAttachments(refs, deps.fetchFile, deps.store, opened.page);
    attached.push(...files.items);
    out.attachments = files.listed;
    if (files.leftOut) out.attachmentsNote = `${files.leftOut} file(s) not attached to this reply (at most ${ATTACH_MAX_FILES} files / ${ATTACH_MAX_BYTES / 1024 / 1024} MB per reply); use their links.`;
    if (error) out.attachmentsError = error;
    notes.push(`files ${files.items.length}/${files.listed.length}`);
  }
  out.howTo = "The PDF and files are attached to this reply where they fit; every link works for 15 minutes. A video comes as a file with its own type.";
  return { text: JSON.stringify(out).slice(0, MAX_TEXT_CHARS), isError: false, status: 200, note: notes.filter(Boolean).join(" "), target: `${target} -> ${hit.type}:${hit.id}`.slice(0, 200), attached };
}

/** The text part's cap (routes/mcp.ts MAX_RESULT_CHARS); the attached files are not counted against it. */
export const MAX_TEXT_CHARS = 100_000;
