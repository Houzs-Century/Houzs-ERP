import { ATTACHMENT_IMAGE_MIME, attachmentFileError } from "./mcp-file-checks";
import { registerUploadTarget, uploadTarget, type UploadTarget } from "./mcp-upload-targets";
import type { SlotDeps, SlotOut } from "./mcp-tool-slots";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as unknown[]).map(obj) : []);
const s = (v: unknown): string => (v === undefined || v === null ? "" : String(v).trim());
const lc = (v: unknown): string => s(v).toLowerCase();

/**
 * A sales-order LINE is named by two things, the order's document number and the line's own id, so this target's
 * `id` carries both with a separator no document number holds. A document number that does hold it is refused
 * before the split, never guessed at (owner 2026-12-24).
 */
export const LINE_SEP = "::";
export const linePart = (docNo: string, itemId: string): string => `${docNo}${LINE_SEP}${itemId}`;

/** The two halves of a line id, or null when it does not hold exactly two non-empty halves. */
export function lineParts(id: string): { docNo: string; itemId: string } | null {
  const bits = id.split(LINE_SEP);
  if (bits.length !== 2) return null;
  const [docNo, itemId] = bits as [string, string];
  return docNo && itemId ? { docNo, itemId } : null;
}

const SO_BASE = "/api/scm/mfg-sales-orders";

/** The photo place on a sales-order line: a multipart upload of ONE image, read back from the order's own page. */
export const SO_LINE_PHOTO: UploadTarget = {
  key: "so_line_photo",
  label: "photo on a sales-order line",
  module: "sales-orders",
  route: `POST ${SO_BASE}/:docNo/items/:itemId/photos`,
  method: "POST",
  pattern: new RegExp(`^${SO_BASE.replace(/[/-]/g, (ch) => `\\${ch}`)}/[^/]+/items/[^/]+/photos$`),
  path: (id) => {
    const p = lineParts(id);
    if (!p) throw new Error(`so_line_photo: ${id} is not a line`);
    return `${SO_BASE}/${encodeURIComponent(p.docNo)}/items/${encodeURIComponent(p.itemId)}/photos`;
  },
  before: (id) => {
    const p = lineParts(id);
    if (!p) throw new Error(`so_line_photo: ${id} is not a line`);
    return `${SO_BASE}/${encodeURIComponent(p.docNo)}`;
  },
  sample: linePart("1", "1"),
  as: "multipart",
  soLease: true,
  field: "file",
  imagesOnly: true,
};

/** Registers the line-photo place once per process (a second call is a no-op). */
export function registerLinePhotoTarget(register: (t: UploadTarget) => void = registerUploadTarget): boolean {
  if (uploadTarget(SO_LINE_PHOTO.key)) return true;
  try {
    register(SO_LINE_PHOTO);
    return true;
  } catch (e) {
    console.warn("[mcp] so_line_photo target left out:", e instanceof Error ? e.message : String(e));
    return false;
  }
}

/** One line of a sales order, as the card names it to the person. */
export type SoLine = { id: string; no: number; itemCode: string; description: string; photos: number; cancelled: boolean };

const lineOf = (x: Obj, at: number): SoLine => ({
  id: s(x.id),
  no: Number(x.line_no ?? x.lineNo ?? 0) || at + 1,
  itemCode: s(x.item_code ?? x.itemCode),
  description: s(x.description),
  photos: Array.isArray(x.photo_urls) ? (x.photo_urls as unknown[]).length : 0,
  cancelled: x.cancelled === true,
});

/**
 * What the handler does beyond the sales-order line itself, said on the card because it happens: the upload calls
 * scm/lib/so-photo-po-carry.ts, which puts the same photo on every purchase-order line bound to this line, except
 * on a cancelled purchase order. A card that named only the sales order would promise less than the handler does
 * (owner 2026-12-24).
 */
export const LOCK_LINE =
  "If a colleague has this order open for editing when you approve it, nothing is written and the card says so.";
export const PO_CARRY_LINE =
  "The ERP also tries to put the same photo on any purchase-order line bound to this one, which is what its own screen does; a cancelled purchase order is left alone. That part is best effort: if it does not go through, the photo is still on the sales-order line and nothing says so, so check the purchase order if it matters to you.";

/** How a line is described on the card: its number, its item code and what it is. */
export const lineLabel = (l: SoLine): string => `line ${l.no}${l.itemCode ? ` ${l.itemCode}` : ""}${l.description ? ` (${l.description})` : ""}`;

/**
 * The ONE line of this order the person means, read as the person. `line` is the line number as the order shows
 * it, `item_code` the code on it; one of them is required, because a photo on the wrong line of the right order
 * is still the wrong record. A cancelled line is refused: the ERP's own screen does not take a photo there.
 */
export async function soLineOf(read: SlotDeps["read"], docNo: string, want: { line: number; itemCode: string }): Promise<{ line: SoLine } | { problem: string; status: number }> {
  const r = await read(`${SO_BASE}/${encodeURIComponent(docNo)}`);
  if (!r.ok) return { problem: r.status === 404 ? `there is no sales order ${docNo} you can open` : r.status === 403 ? "you don't have access to sales orders" : `sales order ${docNo} could not be read (${r.status})`, status: r.status };
  const body = obj(r.value);
  const rows = arr(body.items).length ? arr(body.items) : arr(obj(body.data).items);
  const lines = rows.map(lineOf).filter((l) => l.id);
  if (!lines.length) return { problem: `sales order ${docNo} has no lines the ERP showed`, status: 404 };
  const hits = want.line > 0 ? lines.filter((l) => l.no === want.line) : lines.filter((l) => lc(l.itemCode) === lc(want.itemCode));
  if (!hits.length) return { problem: want.line > 0 ? `sales order ${docNo} has no line ${want.line}` : `sales order ${docNo} has no line with item code ${want.itemCode}`, status: 404 };
  if (hits.length > 1) return { problem: `sales order ${docNo} has ${hits.length} lines with item code ${want.itemCode} (lines ${hits.map((l) => l.no).join(", ")}): give the line number instead`, status: 409 };
  const only = hits[0] as SoLine;
  if (only.cancelled) return { problem: `${lineLabel(only)} of ${docNo} is cancelled, and the ERP's own screen takes no photo on a cancelled line`, status: 409 };
  return { line: only };
}

/** propose_line_photo: find the order and the one line as the person, then propose ONE photo on it (always high tier). */
export async function proposeLinePhoto(deps: Pick<SlotDeps, "read" | "proposeUpload" | "company">, args: Obj): Promise<SlotOut> {
  const docNo = s(args.doc_no).slice(0, 60);
  const target = `propose_line_photo ${docNo}`.slice(0, 200);
  const fail = (text: string, status: number, note: string): SlotOut => ({ text, isError: true, status, note, target });
  if (!docNo) return fail("Give the sales order's document number.", 400, "bad input");
  if (docNo.includes(LINE_SEP)) return fail(`A sales order number cannot hold "${LINE_SEP}".`, 400, "bad input");
  const line = Number(args.line ?? 0) || 0;
  const itemCode = s(args.item_code);
  if (line <= 0 && !itemCode) return fail("Say which line: give line (the line number on the order) or item_code.", 400, "bad input");
  const b64 = s(args.base64).replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  if (!b64) return fail("Give the photo's content as base64.", 400, "bad input");
  const bad = attachmentFileError(lc(args.mime), b64, s(args.file_name) || "photo", true);
  if (bad) return fail(bad, 400, "file refused");
  registerLinePhotoTarget();
  const found = await soLineOf(deps.read, docNo, { line, itemCode });
  if ("problem" in found) return fail(`Nothing was proposed: ${found.problem}.`, found.status, "line not found");
  const l = found.line;
  const out = await deps.proposeUpload({
    target: SO_LINE_PHOTO.key,
    id: linePart(docNo, l.id),
    company: deps.company,
    file: { fileName: s(args.file_name) || "photo", mime: lc(args.mime), b64 },
    title: `Add a photo to ${lineLabel(l)} of sales order ${docNo}. It has ${l.photos} photo${l.photos === 1 ? "" : "s"} now, so it would have ${l.photos + 1}. Look at the photo on this card before you approve it: it is the photo that goes in. Nothing already there is replaced or removed. ${PO_CARRY_LINE} ${LOCK_LINE}`,
  });
  return { ...out, target: out.target || target };
}

/** The propose_line_photo tool definition. */
export const PROPOSE_LINE_PHOTO_TOOL = {
  name: "propose_line_photo",
  title: "Add a photo to one line of a sales order (needs the person's Approve)",
  description:
    "The person gave you ONE photo of a product and asked you to put it on ONE line of ONE sales order. Send doc_no (the order's document number), line (the line number on the order) or item_code (the code on that line), and file_name, mime and base64 (the photo itself). Only an image, at most 5 MB; mime says which kinds. The ERP reads the order as the person, finds that one line, and refuses if the order or the line is not theirs to change, if the item code is on more than one line (give the line number instead) or if the line is cancelled. Then the photo is proposed: show the summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes. A photo is high risk, so it goes in only after the person presses Approve in the ERP, where they SEE the photo on the approval card first. Never send a photo you were not given, and never one of a different product: the photo is evidence about that line. Nothing already on the line is replaced or removed.",
  inputSchema: {
    type: "object",
    properties: {
      doc_no: { type: "string", description: "The sales order's document number, as the ERP shows it" },
      line: { type: "integer", minimum: 1, description: "The line number on the order (use this when an item code is on more than one line)" },
      item_code: { type: "string", description: "The item code on the line, instead of its number" },
      file_name: { type: "string", description: "What to call the photo" },
      mime: { type: "string", enum: [...ATTACHMENT_IMAGE_MIME], description: "The photo's type" },
      base64: { type: "string", description: "The photo's content, base64, with no data: prefix" },
      company: { type: "string", enum: ["HOUZS", "2990"], description: "The company the order is in (default: the person's current one)" },
    },
    required: ["doc_no", "file_name", "mime", "base64"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
};
