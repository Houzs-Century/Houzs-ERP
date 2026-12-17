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

/** The places propose_attachment reaches: the file list beside a purchase invoice, a goods receipt and a payment voucher. */
export const ATTACH_KINDS: Record<"purchase_invoice" | "grn" | "payment_voucher", AttachKind> = {
  purchase_invoice: { target: docFiles("purchase_invoice", "file on a purchase invoice", "purchasing", "/api/scm/purchase-invoices"), noun: "purchase invoice", list: "/api/scm/purchase-invoices", listKey: "purchaseInvoices", numberKey: "invoice_number" },
  grn: { target: docFiles("grn", "file on a goods receipt (GRN)", "purchasing", "/api/scm/grns"), noun: "goods receipt", list: "/api/scm/grns", listKey: "grns", numberKey: "grn_number" },
  payment_voucher: { target: docFiles("payment_voucher", "file on a payment voucher", "accounting", "/api/scm/payment-vouchers"), noun: "payment voucher", list: "/api/scm/payment-vouchers", listKey: "paymentVouchers", numberKey: "pv_number" },
};

/** Registers the attachment places once per process (a second call is a no-op). A place the upload registry refuses is logged and left out, never stopping the connector from loading; the keys left out are returned. */
export function registerAttachmentTargets(register: (t: UploadTarget) => void = registerUploadTarget): string[] {
  const skipped: string[] = [];
  for (const k of Object.values(ATTACH_KINDS)) {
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
  const r = await read(kind.list, { q: number, page: "1", pageSize: "50" });
  if (!r.ok) return { problem: r.status === 403 ? `you don't have access to ${kind.noun}s` : `${kind.noun}s could not be read (${r.status})`, status: r.status };
  const hits = arr(obj(r.value)[kind.listKey]).filter((x) => lc(x[kind.numberKey]) === lc(number) && s(x.id));
  const ids = [...new Set(hits.map((x) => s(x.id)))];
  if (ids.length === 1) return { id: ids[0] as string };
  return ids.length ? { problem: `${number} names more than one ${kind.noun}`, status: 409 } : { problem: `no ${kind.noun} ${number} you can open`, status: 404 };
}

/** propose_attachment: find the record by its number as the person, then propose ONE file on it through its own upload route (always high tier). */
export async function proposeAttachment(deps: Pick<SlotDeps, "read" | "proposeUpload" | "company">, args: Obj): Promise<SlotOut> {
  const target = `propose_attachment ${s(args.target)} ${s(args.number)}`.slice(0, 200);
  const kind = (ATTACH_KINDS as Partial<Record<string, AttachKind>>)[s(args.target)];
  if (!kind) return { text: `target must be one of: ${Object.keys(ATTACH_KINDS).join(", ")}.`, isError: true, status: 400, note: "bad input", target };
  const number = s(args.number).slice(0, 60);
  if (!number) return { text: `Give the ${kind.noun} number.`, isError: true, status: 400, note: "bad input", target };
  if (!s(args.base64)) return { text: "Give the file's content as base64.", isError: true, status: 400, note: "bad input", target };
  registerAttachmentTargets();
  const found = await recordIdOf(deps.read, kind, number);
  if ("problem" in found) return { text: `Nothing was proposed: ${found.problem}.`, isError: true, status: found.status, note: "record not found", target };
  const out = await deps.proposeUpload({
    target: kind.target.key,
    id: found.id,
    company: deps.company,
    file: { fileName: s(args.file_name) || "file", mime: lc(args.mime), b64: s(args.base64) },
    title: `Attach ${s(args.file_name) || "a file"} to ${kind.noun} ${number}`,
  });
  return { ...out, target: out.target || target };
}

/** The propose_attachment tool definition. */
export const PROPOSE_ATTACHMENT_TOOL = {
  name: "propose_attachment",
  title: "Attach a photo or PDF to a purchase invoice, goods receipt or payment voucher (needs the person's Approve)",
  description:
    "The person gave you ONE photo or PDF and asked you to attach it to ONE document. Send target (purchase_invoice, grn or payment_voucher), number (the document's number as the ERP shows it: for purchase_invoice the ERP's own PI number, NOT the supplier's invoice reference; for grn the GRN number; for payment_voucher the PV number), file_name, mime and base64 (the file's content). The ERP finds the document by its number as the person and checks the file (an allowed type, content that matches it, nothing executable, at most 5 MB). Then the attachment is proposed: show the summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes. Attaching a file is high risk, so it is then done only after the person presses Approve in the ERP. Nothing is replaced or removed.",
  inputSchema: {
    type: "object",
    properties: {
      target: { type: "string", enum: Object.keys(ATTACH_KINDS) },
      company: { type: "string", enum: ["HOUZS", "2990"], description: "The company the document belongs to (default: the person's current company)" },
      number: { type: "string", description: "The ERP's own document number: the PI number (not the supplier's invoice reference), the GRN number or the PV number" },
      file_name: { type: "string", description: "The file's name, e.g. invoice.pdf" },
      mime: { type: "string", enum: [...ATTACHMENT_MIME] },
      base64: { type: "string", description: "The file's content, base64 (a data: URL prefix is accepted)" },
    },
    required: ["target", "number", "file_name", "mime", "base64"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
};
