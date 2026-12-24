import { matchRoute } from "./mcp-route-catalog";

/** The armed-call kind of an upload (services/mcp-inner.ts admits it only for a registered target's path). */
export const UPLOAD_KIND = "upload";

/** One file the person gave the AI: a photo or a PDF, base64. */
export type UploadSpec = { fileName: string; mime: string; b64: string };

/**
 * One place a file may be attached through the AI (owner 2026-12-17, the upload extension point). The upload
 * routes stay NEVER in the write catalog; only a registered target's own path is admitted, for an upload this
 * server built, always high tier (the person's Approve in the ERP), with the module switch and the gates of `route`:
 * the catalog key ("POST /api/scm/purchase-invoices/:id/files") of the upload route, whose permission and page-access
 * area gates (scmAreaGuard included) are checked with the same gatesPass as every proposal.
 */
export type UploadTarget = {
  key: string;
  label: string;
  module: string;
  route: string;
  method: "POST" | "PUT";
  pattern: RegExp;
  path(id: string): string;
  before(id: string): string;
  as: "json" | "json-b64" | "multipart" | "raw";
  field?: string;
  imagesOnly?: boolean;
  /** An id of this target's own shape, for the registry's own path probe: a place named by two things cannot build a path from "1". */
  sample?: string;
  /** True where the route refuses a writer who does not hold the record's edit lock (the sales-order line routes). */
  soLease?: boolean;
  query?(f: UploadSpec): Record<string, string>;
};

const TARGETS = new Map<string, UploadTarget>();

/**
 * Adds an attachment place (a work area does this while registering its tools). Throws on a key used twice, on a
 * `route` that is not the catalog route its own path matches, and on a route whose catalog tier is not never, so
 * propose_change can never reach an upload route (round-5 review 2026-12-17).
 */
export function registerUploadTarget(t: UploadTarget): void {
  if (TARGETS.has(t.key)) throw new Error(`upload target registered twice: ${t.key}`);
  /* Probed with an id of this target's own shape: a place named by two things (an order and one of its lines)
     cannot build a path from a bare "1", and building one anyway would check a path nobody asked for
     (owner 2026-12-24). */
  const probe = t.path(t.sample ?? "1");
  const hit = matchRoute(t.method, probe);
  const key = hit ? `${hit.route.method} ${hit.route.path}` : "none";
  if (key !== t.route) throw new Error(`upload target ${t.key}: its path matches catalog route ${key}, not ${t.route}`);
  if (hit?.route.tier !== "never") throw new Error(`upload target ${t.key}: catalog route ${key} must be never, so only the upload target reaches it`);
  if (!t.pattern.test(probe)) throw new Error(`upload target ${t.key}: its pattern does not match its own path`);
  TARGETS.set(t.key, t);
}

/** Every registered attachment place. */
export const uploadTargets = (): UploadTarget[] => [...TARGETS.values()];

/** The registered target this exact call belongs to, or null. */
export function uploadTargetOf(method: string, path: string): UploadTarget | null {
  const p = path.split("?")[0] ?? "";
  return uploadTargets().find((t) => t.method === method.toUpperCase() && t.pattern.test(p)) ?? null;
}

/**
 * The inner request body for one upload, in the shape its route reads. `json-b64` is the shape of the document file
 * routes (scm/lib/doc-files.ts): `{ fileName, mime, dataBase64 }` (or `field`), pure base64 with no data: prefix,
 * because the route decodes it with atob and refuses a missing mime with 400 bad_mime.
 */
export function uploadBody(t: UploadTarget, f: UploadSpec): { body: BodyInit; contentType: string | null } {
  if (t.as === "json-b64") return { body: JSON.stringify({ fileName: f.fileName, mime: f.mime, [t.field ?? "dataBase64"]: f.b64.replace(/^data:[^;,]*;base64,/, "").replace(/\s+/g, "") }), contentType: "application/json" };
  if (t.as === "json") return { body: JSON.stringify({ [t.field ?? "file"]: `data:${f.mime};base64,${f.b64}`, fileName: f.fileName }), contentType: "application/json" };
  const bytes = Uint8Array.from(atob(f.b64), (ch) => ch.charCodeAt(0));
  if (t.as === "raw") return { body: bytes, contentType: f.mime };
  const form = new FormData();
  form.append(t.field ?? "file", new Blob([bytes], { type: f.mime }), f.fileName);
  return { body: form, contentType: null };
}

/** The address an upload is sent to: its path plus what the route reads from the query. */
export function uploadAddress(t: UploadTarget, path: string, f: UploadSpec): string {
  const q = t.query ? new URLSearchParams(t.query(f)).toString() : "";
  return q ? `${path}?${q}` : path;
}

/** The registered target with this key, or undefined. */
export const uploadTarget = (key: string): UploadTarget | undefined => TARGETS.get(key);
