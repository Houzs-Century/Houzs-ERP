type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const words = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const list = (v: unknown): string[] => (Array.isArray(v) ? v : []).flatMap((x) => (typeof x === "string" || typeof x === "number" ? [String(x)] : []));

export type SavedPart = { missed: string[]; check: string[]; savedNothing: boolean };

/**
 * What a 2xx answer says did NOT go through beside the change it saved. The ERP's own screens show these; the
 * routes answer them next to `ok: true`, so reading only the status calls a half-finished change done. An empty
 * list or a null is the same key on a clean save, and is not a miss.
 */
export function savedPart(body: unknown): SavedPart {
  const b = obj(body);
  const missed: string[] = [];
  const dos = list(b.doCopyFailed);
  if (dos.length) missed.push(`it was not copied to delivery order ${dos.join(", ")}${words(b.doCopyError) ? ` (${words(b.doCopyError)})` : ""}`);
  const invoices = list(b.siCopyFailed);
  if (invoices.length) missed.push(`it was not copied to invoice ${invoices.join(", ")}`);
  const trip = obj(b.tripWiring);
  if (trip.failed === true) missed.push(`the lorry run was not set${words(trip.reason) ? ` (${words(trip.reason)})` : ""}`);
  if (words(b.no_do_hint)) missed.push(words(b.no_do_hint).replace(/\.$/, ""));
  if (words(b.knockOffFailed)) missed.push(words(b.knockOffFailed));
  const codes = list(b.autoCreateFailed);
  if (codes.length) missed.push(`these item codes were not created: ${codes.join(", ")}`);
  if (Number(b.moved) > 0 && Number(b.failed) > 0) missed.push(`${Number(b.failed)} of ${Number(b.moved) + Number(b.failed)} stop changes did not save, and the stop you moved may be one of them: look at both lorry runs`);
  if (b.moved !== 0 && words(b.crewSyncError)) missed.push(`the crew was not copied to the delivery orders (${words(b.crewSyncError)})`);
  const written = Object.values(obj(b.written));
  return {
    missed,
    check: [...list(b.warnings), ...list(b.releaseWarnings), words(b.priceWarningMessage)].filter(Boolean),
    savedNothing: words(b.no_do_hint) !== "" && written.length > 0 && written.every((x) => x === false),
  };
}

export const PARTLY = "Partly done";

export const PLEASE_CHECK = "Please check: ";

/** Is this saved result a change that went through only in part? */
export const isPartly = (text: string): boolean => text.startsWith(PARTLY);
