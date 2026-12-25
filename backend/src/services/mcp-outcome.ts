type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const words = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const list = (v: unknown): string[] => (Array.isArray(v) ? v : []).flatMap((x) => (typeof x === "string" || typeof x === "number" ? [String(x)] : []));

const countOf = (v: unknown): number => (Array.isArray(v) ? v.length : typeof v === "number" && v > 0 ? v : 0);

const stockAndAccounts = (b: Obj): string[] => {
  const stock = list(b.movementErrors);
  const racks = list(b.rackErrors);
  const accounts = (Array.isArray(b.acNotSent) ? b.acNotSent : []).map((p) => words(obj(p).message).replace(/^Saved\. /, "").replace(/\.$/, "")).filter(Boolean);
  return [
    ...(stock.length ? [`the stock did not move as it should (${stock.join("; ")})`] : []),
    ...(racks.length ? [`the racks were not updated (${racks.join("; ")})`] : []),
    ...(words(b.recountError) ? [`the received quantity on the PO was not recounted (${words(b.recountError)})`] : []),
    ...new Set(accounts),
  ];
};

export type SavedPart = { missed: string[]; check: string[]; savedNothing: boolean };

/**
 * What a 2xx answer says did NOT go through beside the change it saved. The ERP's own screens show these; the
 * routes answer them next to `ok: true`, so reading only the status calls a half-finished change done. An empty
 * list or a null is the same key on a clean save, and is not a miss.
 */
export function savedPart(body: unknown): SavedPart {
  const b = obj(body);
  const missed: string[] = [];
  if (b.error === "so_edit_lease_release_failed") missed.push("the order stays locked for up to a minute, and AutoCount and the delivery orders may not have the change");
  const dos = list(b.doCopyFailed);
  if (dos.length) missed.push(`it was not copied to delivery order ${dos.join(", ")}${words(b.doCopyError) ? ` (${words(b.doCopyError)})` : ""}`);
  const invoices = list(b.siCopyFailed);
  if (invoices.length) missed.push(`it was not copied to invoice ${invoices.join(", ")}`);
  const trip = obj(b.tripWiring);
  if (trip.failed === true) missed.push(`the lorry run may not be right${words(trip.reason) ? ` (${words(trip.reason)})` : ""}: check it on the Delivery Planning board`);
  if (words(b.no_do_hint)) missed.push(words(b.no_do_hint).replace(/\.$/, ""));
  if (words(b.knockOffFailed)) missed.push(words(b.knockOffFailed));
  const codes = list(b.autoCreateFailed);
  if (codes.length) missed.push(`these item codes were not created: ${codes.join(", ")}`);
  if (Number(b.moved) > 0 && Number(b.failed) > 0) missed.push(`${Number(b.failed)} of ${Number(b.moved) + Number(b.failed)} stop changes did not save, and the stop you moved may be one of them: look at both lorry runs`);
  if (b.moved !== 0 && words(b.crewSyncError)) missed.push(`the crew was not copied to the delivery orders (${words(b.crewSyncError)})`);
  const made = Array.isArray(b.created) ? b.created.map(obj) : [];
  for (const doc of [b, ...made]) missed.push(...stockAndAccounts(doc));
  for (const doc of made) if (doc.posted === false) missed.push(`${words(doc.grnNumber) || "the document"} is saved but NOT posted${words(doc.postError) ? ` (${words(doc.postError)})` : ""}`);
  const dropped = countOf(b.dropped);
  if (dropped) missed.push(`${dropped} of the new documents could not be saved`);
  const failed = b.moved === undefined ? countOf(b.failed) : 0;
  if (failed) missed.push(`${failed} did not go through`);
  const skipped = countOf(b.skipped);
  const madeNothing = Array.isArray(b.created) && made.length === 0 && b.total === 0;
  if (madeNothing) missed.push("the ERP answered without an error but created nothing");
  const written = Object.values(obj(b.written));
  return {
    missed,
    check: [...list(b.warnings), ...list(b.releaseWarnings), words(b.priceWarningMessage), skipped ? `the ERP left out ${skipped}` : ""].filter(Boolean),
    savedNothing: madeNothing || words(b.no_do_hint) !== "" && written.length > 0 && written.every((x) => x === false),
  };
}

export const PARTLY = "Partly done";

/** How a change that saved but missed something beside it begins. */
export const PARTLY_BUT = `${PARTLY}: the ERP saved the change under your name, but `;

export const PLEASE_CHECK = "Please check: ";

/** Is this saved result a change that went through only in part? */
export const isPartly = (text: string): boolean => text.startsWith(PARTLY);

/** The change was sent and the ERP answered with an error, or not at all: nobody can say from here whether it was saved. */
export const OUTCOME_UNKNOWN = "It is not known whether this was saved: the ERP had an error after the change was sent. Open the record in the ERP and check before trying again. Do not propose the same change again until then.";

/** The ERP failed before the change left the connector, so nothing can have been saved. */
export const NOT_SENT = "Not done: the ERP had an error before anything was sent, so nothing was changed. Read the record again and propose it again.";

/** True when nobody can say whether this text's write landed. */
export const isUnknownOutcome = (text: string): boolean => /^(?:It is not known whether this was saved|Not known: )/.test(text);

/** A 5xx, or no answer. 501 is a feature that is not set up, which never got as far as writing. */
export const unknownStatus = (status: number): boolean => status >= 500 && status !== 501;

/** One confirmation as stored, for the person and connection that own it. */
export type StoredConfirmation = { outcome: string; note: string; usedAt: string; expiresAt: string };

const ROWS_NOTE = /^(\d+) of (\d+) (rows|steps) changed/;

/** How a bulk change or a job is stored: what went through, and what did not, so a repeat never calls a half-finished one done. */
export const rowsNote = (n: { done: number; total: number; part: string; onlyInPart: number; unknown: number }): string =>
  `${n.done} of ${n.total} ${n.part}s changed${n.onlyInPart ? `, ${n.onlyInPart} of them only in part` : ""}${n.unknown ? `, ${n.unknown} not known` : ""}`;

/** What a repeated confirm or cancel of one's own confirmation is told: the answer it already got. Nothing runs again. */
export function repeatedAnswer(row: StoredConfirmation, clock: (iso: string) => string): { text: string; isError: boolean } {
  const http = Number(/^HTTP (\d{3})$/.exec(row.note)?.[1] ?? 0);
  const at = row.usedAt ? ` at ${clock(row.usedAt)} (Malaysia time)` : "";
  const why = row.note && !http ? ` (${row.note.replace(/^Not done:? ?/, "").replace(/\.$/, "")})` : "";
  const rows = ROWS_NOTE.exec(row.note);
  if (rows && (rows[1] !== rows[2] || row.note !== rows[0])) return { text: `Already run once${at}: ${row.note}. The approval list in the ERP shows each ${rows[3].slice(0, -1)}. Do not propose the whole change again; check any that are not known, then propose only what is still missing.`, isError: row.outcome !== "done" };
  if (row.outcome === "done") return { text: `Already done${at}: this was confirmed once and it ran once${isPartly(row.note) || row.note.includes(PLEASE_CHECK) ? `. ${row.note}` : "."} Do not propose it again.`, isError: false };
  if (row.outcome === "failed" && (unknownStatus(http) || isUnknownOutcome(row.note))) return { text: `Already sent once${at}. ${OUTCOME_UNKNOWN}`, isError: true };
  if (row.outcome === "failed") return { text: `Already answered${at}: it was not done${why}. Read the record again before proposing it again.`, isError: true };
  if (row.outcome === "cancelled" || row.outcome === "rejected") return { text: `Already ${row.outcome}${at}: nothing was changed.`, isError: true };
  if (row.usedAt) return { text: `Already confirmed${at}, and no result is saved yet. Look at the record in the ERP before doing anything else; do not propose it again until you have.`, isError: true };
  return { text: `This confirmation expired at ${clock(row.expiresAt)} (Malaysia time). Nothing was changed. Propose it again if the person still wants it.`, isError: true };
}

/** The write itself, with a lost reply read as "not known" instead of thrown away. */
export const noAnswerIsUnknown = (sent: Promise<{ status: number; body: unknown }>): Promise<{ status: number; body: unknown }> => sent.catch(() => ({ status: 500, body: null }));

const NUMBER_KEYS = ["docNo", "doc_no", "receiptNumber", "note_number", "grnNumber", "pvNumber", "invoiceNumber", "returnNumber", "adjustmentNo", "requestNo", "transferNo", "takeNo", "assr_no", "penaltyNo", "doNumber", "poNumber", "po_no", "code"];
const DOC_NUMBER = /^(?=.*\d)[A-Z0-9]+(?:[-/][A-Z0-9]+)+$/i;

/** The document numbers the ERP gave what a write opened: only these named fields, only a plain document number, never one the change itself sent. */
export function newNumbers(answer: unknown, sent: unknown): string[] {
  const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const b = obj(answer);
  if (obj(sent).targetPoId) return [];
  const given = JSON.stringify(sent ?? null);
  const found = [b, obj(b.data), obj(b.receipt), obj(b.note), ...(Array.isArray(b.created) ? b.created.map(obj) : [])].flatMap((o) => {
    const n = NUMBER_KEYS.map((k) => o[k]).find((v): v is string => typeof v === "string" && v.length <= 40 && DOC_NUMBER.test(v));
    return n && !given.includes(JSON.stringify(n)) ? [n] : [];
  });
  return [...new Set(found)];
}

/** One sentence naming what was opened, or nothing. */
export function newNumbersText(numbers: readonly string[]): string {
  if (!numbers.length) return "";
  const shown = numbers.slice(0, 5).join(", ");
  return ` New in the ERP: ${shown}${numbers.length > 5 ? ` and ${numbers.length - 5} more` : ""}.`;
}

/** Cut to `max` characters without ever cutting a document number short: a shortened number looks like a real one. */
export function cutKeepingNumbers(text: string, max: number): string {
  if (text.length <= max) return text;
  const at = / New in the ERP: [^.]*\./.exec(text)?.[0] ?? "";
  return text.replace(at, "").slice(0, max - at.length) + at;
}

/** Why the ERP refused a read: its sentence when it wrote one, else its short code in words. */
export function readRefusalText(status: number, body: unknown): string {
  const b = body && typeof body === "object" ? (body as { error?: unknown; message?: unknown }) : {};
  if (typeof b.message === "string" && b.message.trim()) return b.message.trim();
  if (typeof b.error === "string" && b.error.trim()) return b.error.trim().replace(/_/g, " ");
  return `HTTP ${status}`;
}
