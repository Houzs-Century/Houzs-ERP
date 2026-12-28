import { ATTACHMENT_MIME } from "./mcp-file-checks";
import { registerUploadTarget, uploadTarget, type UploadTarget } from "./mcp-upload-targets";
import type { SlotDeps, SlotOut } from "./mcp-tool-slots";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as unknown[]).map(obj) : []);
const s = (v: unknown): string => (v === undefined || v === null ? "" : String(v).trim());
const lc = (v: unknown): string => s(v).toLowerCase();

/** One record kind the AI may attach a file to, and how its document number is found as the person. */
export type AttachKind = {
  target: UploadTarget;
  noun: string;
  list: string;
  listKey: string;
  numberKey: string;
  find?: (number: string) => Record<string, string>;
  note?: string;
  maxBytes?: number;
  byId?: { ask: string; names: (record: Obj, id: string) => string | null };
};

const docFiles = (key: string, label: string, module: string, base: string): UploadTarget => ({
  key,
  label,
  module,
  route: `POST ${base}/:id/files`,
  method: "POST",
  pattern: new RegExp(`^${base.replace(/[/-]/g, (ch) => `\\${ch}`)}/[^/]+/files$`),
  path: (id) => `${base}/${encodeURIComponent(id)}/files`,
  before: (id) => `${base}/${encodeURIComponent(id)}`,
  as: "json-b64",
});

const EXT_OF: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };
const rawFile = (key: string, label: string, module: string, base: string, category: string): UploadTarget => ({
  key,
  label,
  module,
  route: `PUT ${base}/:id/attachments`,
  method: "PUT",
  pattern: new RegExp(`^${base.replace(/[/-]/g, (ch) => `\\${ch}`)}/\\d{1,12}/attachments$`),
  path: (id) => `${base}/${encodeURIComponent(id)}/attachments`,
  before: (id) => `${base}/${encodeURIComponent(id)}`,
  as: "raw",
  query: (f) => ({ category, ext: EXT_OF[f.mime] ?? "", name: f.fileName }),
});

const ID = "[A-Za-z0-9_-]{1,64}";
const PAIR = "::";
const pathRe = (template: string): RegExp => new RegExp(`^${template.replace(/[/-]/g, (ch) => `\\${ch}`).replace(/:[A-Za-z]+/g, ID)}$`);
const fillPath = (template: string, id: string): string => {
  const ids = id.split(PAIR);
  return template.replace(/:[A-Za-z]+/g, () => encodeURIComponent(ids.shift() ?? ""));
};

/** A place named by the record's own id (or two ids joined by `::`) because it has no printed number (owner 2026-12-25). */
const byIdFile = (key: string, label: string, module: string, method: "POST" | "PUT", route: string, before: string, as: "raw" | "multipart", query: Record<string, string> = {}): UploadTarget => ({
  key,
  label,
  module,
  route: `${method} ${route}`,
  method,
  pattern: pathRe(route),
  path: (id) => fillPath(route, id),
  before: (id) => fillPath(before, id),
  as,
  imagesOnly: as === "multipart",
  sample: (route.match(/:[A-Za-z]+/g) ?? []).map(() => "1").join(PAIR),
  ...(as === "raw" ? { query: (f) => ({ ...query, ext: EXT_OF[f.mime] ?? "", name: f.fileName }) } : {}),
});

const has = (rows: unknown, id: string): Obj | undefined => arr(rows).find((x) => s(x.id) === id);
const second = (id: string): string => id.split(PAIR)[1] ?? "";

const bySearch = (number: string) => ({ q: number, page: "0", pageSize: "50" });
const byWords = (number: string) => ({ search: number, page: "1", per_page: "50" });

/** The places propose_attachment reaches: the file list beside each document, and the attachments of a service case and a project. */
export const ATTACH_KINDS = {
  purchase_invoice: { target: docFiles("purchase_invoice", "file on a purchase invoice", "purchasing", "/api/scm/purchase-invoices"), noun: "purchase invoice", list: "/api/scm/purchase-invoices", listKey: "purchaseInvoices", numberKey: "invoice_number", find: bySearch },
  grn: { target: docFiles("grn", "file on a goods receipt (GRN)", "purchasing", "/api/scm/grns"), noun: "goods receipt", list: "/api/scm/grns", listKey: "grns", numberKey: "grn_number", find: bySearch },
  payment_voucher: { target: docFiles("payment_voucher", "file on a payment voucher", "accounting", "/api/scm/payment-vouchers"), noun: "payment voucher", list: "/api/scm/payment-vouchers", listKey: "paymentVouchers", numberKey: "pv_number", find: bySearch },
  ap_invoice: { target: docFiles("ap_invoice", "file on an AP invoice", "accounting", "/api/scm/ap-invoices"), noun: "AP invoice", list: "/api/scm/ap-invoices", listKey: "rows", numberKey: "invoiceNumber", find: () => ({ kind: "API" }) },
  credit_note: { target: docFiles("credit_note", "file on a credit note", "accounting", "/api/scm/credit-notes"), noun: "credit note", list: "/api/scm/credit-notes", listKey: "rows", numberKey: "note_number" },
  payment_request: { target: docFiles("payment_request", "file on a payment request", "accounting", "/api/scm/payment-requests"), noun: "payment request", list: "/api/scm/payment-requests", listKey: "requests", numberKey: "request_no" },
  product_request: { target: docFiles("product_request", "file on a product request", "purchasing", "/api/scm/product-requests"), noun: "product request", list: "/api/scm/product-requests", listKey: "requests", numberKey: "request_no" },
  purchase_return: { target: docFiles("purchase_return", "file on a purchase return", "purchasing", "/api/scm/purchase-returns"), noun: "purchase return", list: "/api/scm/purchase-returns", listKey: "purchaseReturns", numberKey: "return_number" },
  delivery_return: { target: docFiles("delivery_return", "file on a delivery return", "delivery", "/api/scm/delivery-returns"), noun: "delivery return", list: "/api/scm/delivery-returns", listKey: "deliveryReturns", numberKey: "return_number" },
  service_case: { target: rawFile("service_case", "complaint file on a service case", "service-cases", "/api/assr", "complaint"), noun: "service case", list: "/api/assr", listKey: "data", numberKey: "assr_no", find: byWords, note: "The customer can see this file on their own case page." },
  project: { target: rawFile("project", "file on a project", "projects", "/api/projects", "other"), noun: "project", list: "/api/projects", listKey: "data", numberKey: "code", find: byWords },
  payment_request_official: { target: { ...docFiles("payment_request_official", "official invoice on a payment request", "accounting", "/api/scm/payment-requests"), route: "POST /api/scm/payment-requests/:id/official-doc", pattern: pathRe("/api/scm/payment-requests/:id/official-doc"), path: (id) => fillPath("/api/scm/payment-requests/:id/official-doc", id) }, noun: "payment request", list: "/api/scm/payment-requests", listKey: "requests", numberKey: "request_no", note: "This is the official invoice after a proforma was paid; the ERP also puts it on the vouchers and AP invoices of the same bill, marks their owed official invoice as received, and may send the file to its outside AI reader to compare the invoice number and total" },
  project_task: {
    target: byIdFile("project_task", "file on a project task", "projects", "PUT", "/api/projects/checklist/:itemId/attachments", "/api/record-reads/project-checklist/:itemId", "raw"),
    noun: "project task", list: "", listKey: "", numberKey: "",
    byId: { ask: "the task's id (checklist[].id on GET /api/projects/<project id>)", names: (r, id) => (s(r.id) === id && s(r.title) ? `the task "${s(r.title)}" on project #${s(r.project_id)}` : null) },
  },
  lorry_document: {
    target: byIdFile("lorry_document", "file on a lorry's road tax, insurance or inspection record", "fleet", "PUT", "/api/fleet-maintenance/vehicles/:id/compliance/:docId/attachments", "/api/fleet-maintenance/vehicles/:id", "raw"),
    noun: "lorry document", list: "", listKey: "", numberKey: "",
    byId: {
      ask: "<lorry id>::<document id>, both from GET /api/fleet-maintenance/vehicles/<lorry id> (compliance.<type>.history[].id)",
      names: (r, id) => {
        const hit = Object.entries(obj(r.compliance)).find(([, v]) => has(obj(v).history, second(id)));
        return hit ? `the ${hit[0].toLowerCase().replace(/_/g, " ")} record of lorry ${s(obj(r.vehicle).plate) || id.split(PAIR)[0]}` : null;
      },
    },
  },
  lorry_work_order: {
    target: byIdFile("lorry_work_order", "photo or paper on a lorry work order", "fleet", "PUT", "/api/fleet-work-order-files/:woId", "/api/record-reads/lorry-work-orders/:woId", "raw", { kind: "photo" }),
    noun: "lorry work order", list: "", listKey: "", numberKey: "", note: "It is filed under the work order's photos, not its quote or invoice",
    byId: { ask: "the work order's id", names: (r, id) => (s(r.id) === id ? `work order ${s(r.wo_no) || `#${id}`}` : null) },
  },
  lorry_breakdown: {
    target: byIdFile("lorry_breakdown", "photo or paper on a lorry breakdown", "fleet", "PUT", "/api/fleet-breakdown-files/:caseId", "/api/record-reads/lorry-breakdown-cases/:caseId", "raw"),
    noun: "lorry breakdown", list: "", listKey: "", numberKey: "",
    byId: { ask: "the breakdown case's id", names: (r, id) => (s(r.id) === id ? `breakdown ${s(r.case_no) || `#${id}`}` : null) },
  },
  product_model_photo: {
    target: byIdFile("product_model_photo", "main photo of a product model", "products", "POST", "/api/scm/product-models/:id/photo", "/api/scm/product-models/:id", "multipart"),
    maxBytes: 2 * 1024 * 1024, noun: "product model", list: "", listKey: "", numberKey: "", note: "It REPLACES the model's main photo if it has one",
    byId: { ask: "the product model's id", names: (r, id) => { const m = Object.keys(obj(r.model)).length ? obj(r.model) : r; return s(m.id) === id ? `the product model ${s(m.name) || s(m.model_code) || id}` : null; } },
  },
  po_line_photo: {
    target: byIdFile("po_line_photo", "photo on a purchase order line", "purchasing", "POST", "/api/scm/mfg-purchase-orders/:id/items/:itemId/photos", "/api/scm/mfg-purchase-orders/:id", "multipart"),
    noun: "purchase order line", list: "", listKey: "", numberKey: "",
    byId: { ask: "<purchase order id>::<line id>, both from GET /api/scm/mfg-purchase-orders/<id>", names: (r, id) => { const l = has(r.items, second(id)); const po = obj(r.purchaseOrder); return l && s(po.id) === id.split(PAIR)[0] && lc(po.status) !== "cancelled" ? `line ${s(l.item_code) || second(id)} of purchase order ${s(po.po_number) || id.split(PAIR)[0]}` : null; } },
  },
} satisfies Record<string, AttachKind>;

/** Registers the attachment places once per process (a second call is a no-op). A place the upload registry refuses is logged and left out, never stopping the connector from loading; the keys left out are returned. */
export function registerAttachmentTargets(register: (t: UploadTarget) => void = registerUploadTarget): string[] {
  const skipped: string[] = [];
  for (const k of Object.values(ATTACH_KINDS) as AttachKind[]) {
    if (uploadTarget(k.target.key)) continue;
    try {
      register(k.target);
    } catch (e) {
      skipped.push(k.target.key);
      console.warn(`[mcp] attachment target ${k.target.key} left out:`, e instanceof Error ? e.message : String(e));
    }
  }
  return skipped;
}

/** The record's id for a printed document number, read as the person: exactly one record with that number, or the reason there is none. */
export async function recordIdOf(read: SlotDeps["read"], kind: AttachKind, number: string): Promise<{ id: string } | { problem: string; status: number }> {
  const r = await read(kind.list, kind.find?.(number));
  if (!r.ok) return { problem: r.status === 403 ? `you don't have access to ${kind.noun}s` : `${kind.noun}s could not be read (${r.status})`, status: r.status };
  const hits = arr(obj(r.value)[kind.listKey]).filter((x) => lc(x[kind.numberKey]) === lc(number) && s(x.id));
  const ids = [...new Set(hits.map((x) => s(x.id)))];
  if (ids.length === 1) return { id: ids[0] as string };
  return ids.length ? { problem: `${number} names more than one ${kind.noun}`, status: 409 } : { problem: `no ${kind.noun} ${number} you can open`, status: 404 };
}

/** The record a place names by id, read as the person: its id and the words the card calls it by, or why not. */
export async function recordByIdOf(read: SlotDeps["read"], kind: AttachKind, id: string): Promise<{ id: string; name: string } | { problem: string; status: number }> {
  const parts = (kind.target.sample ?? "1").split(PAIR).length;
  const ask = kind.byId?.ask ?? "";
  if (id.split(PAIR).length !== parts || !id.split(PAIR).every((x) => new RegExp(`^${ID}$`).test(x))) return { problem: `number must be ${ask}`, status: 400 };
  const r = await read(kind.target.before(id));
  if (!r.ok) return { problem: r.status === 404 ? `no ${kind.noun} ${id} you can open` : `the ${kind.noun} could not be read as you (${r.status})`, status: r.status };
  const name = kind.byId?.names(obj(r.value), id);
  return name ? { id, name } : { problem: `the ${kind.noun} ${id} is not on the record it was said to be on, or that record is cancelled or was not named by its own id`, status: 404 };
}

/** propose_attachment: find the record by its number as the person, then propose ONE file on it through its own upload route (always high tier). */
export async function proposeAttachment(deps: Pick<SlotDeps, "read" | "proposeUpload" | "company">, args: Obj): Promise<SlotOut> {
  const target = `propose_attachment ${s(args.target)} ${s(args.number)}`.slice(0, 200);
  const kind = (ATTACH_KINDS as Partial<Record<string, AttachKind>>)[s(args.target)];
  if (!kind) return { text: `target must be one of: ${Object.keys(ATTACH_KINDS).join(", ")}.`, isError: true, status: 400, note: "bad input", target };
  const number = s(args.number).slice(0, 60);
  if (!number) return { text: `Give the ${kind.noun} number.`, isError: true, status: 400, note: "bad input", target };
  if (!s(args.base64)) return { text: "Give the file's content as base64.", isError: true, status: 400, note: "bad input", target };
  if (kind.maxBytes && Math.floor((s(args.base64).length * 3) / 4) > kind.maxBytes) return { text: `Nothing was proposed: the ERP takes at most ${kind.maxBytes / 1024 / 1024} MB for a ${kind.noun}.`, isError: true, status: 413, note: "file too large", target };
  registerAttachmentTargets();
  const found = kind.byId ? await recordByIdOf(deps.read, kind, number) : await recordIdOf(deps.read, kind, number);
  if ("problem" in found) return { text: `Nothing was proposed: ${found.problem}.`, isError: true, status: found.status, note: "record not found", target };
  const out = await deps.proposeUpload({
    target: kind.target.key,
    id: found.id,
    company: deps.company,
    file: { fileName: s(args.file_name) || "file", mime: lc(args.mime), b64: s(args.base64) },
    title: `Attach ${s(args.file_name) || "a file"} to ${"name" in found ? found.name : `${kind.noun} ${number}`}${kind.note ? `. ${kind.note}` : ""}`,
  });
  return { ...out, target: out.target || target };
}

/** The propose_attachment tool definition. */
export const PROPOSE_ATTACHMENT_TOOL = {
  name: "propose_attachment",
  title: "Attach a photo or PDF to a document, service case or project (needs the person's Approve)",
  description:
    "The person gave you ONE photo or PDF and asked you to attach it to ONE document. Send target (which kind of record), number (the record's own number as the ERP shows it, NOT the supplier's invoice reference; for project its project code; for service_case its case number), file_name, mime and base64 (the file's content). The ERP finds the document by its number as the person and checks the file (an allowed type, content that matches it, nothing executable, at most 5 MB). Then the attachment is proposed: show the summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes. Attaching a file is high risk, so it is then done only after the person presses Approve in the ERP. Nothing is replaced or removed.",
  inputSchema: {
    type: "object",
    properties: {
      target: { type: "string", enum: Object.keys(ATTACH_KINDS) },
      company: { type: "string", enum: ["HOUZS", "2990"], description: "The company the document belongs to (default: the person's current company)" },
      number: { type: "string", description: "The ERP's own number of the record (PI, GRN, PV, AP invoice, credit note, request, return or service case number, or the project code), never the supplier's invoice reference. " + Object.entries(ATTACH_KINDS as Record<string, AttachKind>).filter(([, k]) => k.byId).map(([key, k]) => `For ${key}: ${k.byId?.ask}.`).join(" ") },
      file_name: { type: "string", description: "The file's name, e.g. invoice.pdf" },
      mime: { type: "string", enum: [...ATTACHMENT_MIME] },
      base64: { type: "string", description: "The file's content, base64 (a data: URL prefix is accepted)" },
    },
    required: ["target", "number", "file_name", "mime", "base64"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
};
