import { AI_CONNECTOR_VIA } from "./audit-session";
import type { AuthUser } from "./auth";
import { PENDING_TTL_MS } from "./mcp-actions";
import { attachmentFileError, safeFileName } from "./mcp-file-checks";
import { soDocOf, withSoLineLease } from "./mcp-so-lease";
import { uploadTarget, uploadTargetOf, type UploadSpec, type UploadTarget } from "./mcp-upload-targets";
import type { ModuleSwitches, PendingAction } from "./mcp-store";
import { gatesPass, routeOutcomeText, type RouteOut, type RouteWriteDeps } from "./mcp-route-writes";
import { WRITE_CATALOG } from "./mcp-route-catalog";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

/** What a slot tool sends to propose an attachment. */
export type UploadRequest = { target: string; id: string; company: string | null; file: UploadSpec; title?: string | null };

const ID = /^[A-Za-z0-9_.:-]{1,80}$/;

/** Is this pending route row an upload (built by proposeUpload)? */
export const isUploadRow = (row: PendingAction): boolean => Object.keys(obj(row.payload.upload)).length > 0;

const fail = (text: string, status: number, note: string, target: string): RouteOut => ({ text, isError: true, status, note, target });

/** Why this person cannot attach a file here today: the switches and their own permission, or null. */
export function uploadBlocked(user: AuthUser, sw: { master: boolean; modules: ModuleSwitches }, t: UploadTarget): string | null {
  if (!sw.master) return "AI actions are switched off by your admin.";
  const m = Object.prototype.hasOwnProperty.call(sw.modules, t.module) ? sw.modules[t.module] : { on: false, high: false };
  if (!m.on || !m.high) return `Attaching files in ${t.module} through the AI is switched off by your admin (it needs the module's high-risk switch).`;
  const route = WRITE_CATALOG.find((r) => `${r.method} ${r.path}` === t.route);
  if (!route) return `The upload route ${t.route} is not in the write catalog, so its permissions cannot be checked.`;
  const gate = gatesPass(user, route.gates, route.method);
  if (!gate.ok) return `Not available to your role: attaching here needs ${gate.gate} in the ERP (the same check as the ERP's own screen).`;
  return null;
}

/** propose for an attachment: the target, the file checks, switches, permission and a read of the record as the person. Always high tier. */
export async function proposeUpload(deps: RouteWriteDeps, req: UploadRequest): Promise<RouteOut> {
  const t = uploadTarget(req.target);
  const target = `propose upload ${req.target}`.slice(0, 200);
  if (!t) return fail(`${req.target} is not a place the AI may attach files to.`, 404, "unknown upload target", target);
  if (!ID.test(req.id)) return fail("id is the record's id or number.", 400, "bad id", target);
  const file = { ...req.file, fileName: safeFileName(req.file.fileName, String(req.file.mime).toLowerCase()), b64: String(req.file.b64).replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "") };
  const bad = attachmentFileError(req.file.mime, file.b64, req.file.fileName, t.imagesOnly);
  if (bad) return fail(bad, 400, "file refused", target);
  const gate = uploadBlocked(deps.user, await deps.switches(), t);
  if (gate) return fail(gate, 403, "switched off or no permission", target);
  const before = await deps.read(t.before(req.id), req.company);
  if (!before.ok) return fail(`Not proposed: the record could not be read as you (${before.status === 404 ? "it does not exist or is not in your scope" : before.message}).`, before.status, `before-read ${before.status}`, target);
  const path = t.path(req.id);
  const bytes = Math.floor((file.b64.length * 3) / 4);
  const summary = [req.title ?? `Attach ${file.fileName} as ${t.label}`, `Company: ${req.company ?? "your current company"}`, `Module: ${t.module}; risk: high (a file): it is finished only by your own Approve click on the approval list in the ERP`, `File: ${file.fileName} (${file.mime}, ${Math.max(1, Math.round(bytes / 1024))} KB)`].join("\n");
  const logLine = `${t.method} ${path}`.slice(0, 200);
  const payload: Obj = { company: req.company, method: t.method, path, body: {}, beforePath: t.before(req.id), fingerprint: null, tier: "high", module: t.module, summary, upload: { target: t.key, id: req.id, fileName: file.fileName, mime: String(file.mime).toLowerCase(), b64: file.b64 } };
  const confirmationId = await deps.createPending(payload, logLine, PENDING_TTL_MS);
  return { text: JSON.stringify({ confirmationId, expiresInMinutes: PENDING_TTL_MS / 60_000, tier: "high", summary, next: "Show this summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes." }), isError: false, status: 200, note: "", target: `propose ${logLine}`.slice(0, 200) };
}

/** The confirm for an upload row: everything checked again, the person's ERP Approve, ONE armed call, one audit row (file name, type and size, never the bytes). */
export async function confirmUpload(deps: RouteWriteDeps, row: PendingAction, clientId: string, approvedInErp: boolean): Promise<RouteOut> {
  const p = row.payload;
  const u = obj(p.upload);
  const method = String(p.method ?? "");
  const path = String(p.path ?? "");
  const company = typeof p.company === "string" ? p.company : null;
  const target = `confirm ${row.summary}`.slice(0, 200);
  const t = uploadTarget(String(u.target ?? ""));
  const refuse = async (text: string, status: number, note: string): Promise<RouteOut> => {
    await deps.finish(row.id, "failed", note);
    await deps.audit({ action: "ai_connector.write_refused", entityType: t?.module ?? "ai_connector", entityId: path.slice(0, 200), summary: `Through the AI Connector, refused at confirm (${note}): ${row.summary}`.slice(0, 500), meta: { via: AI_CONNECTOR_VIA, confirmationId: row.id, clientId, method, path, company, reason: note, status }, actorId: deps.user.id, actorEmail: deps.user.email });
    return fail(text, status, note, target);
  };
  const id = String(u.id ?? "");
  if (!t || !ID.test(id) || t.method !== method || t.path(id) !== path || uploadTargetOf(method, path)?.key !== t.key) return refuse("That attachment cannot be done through the AI.", 400, "upload target mismatch");
  const file: UploadSpec = { fileName: String(u.fileName ?? ""), mime: String(u.mime ?? ""), b64: String(u.b64 ?? "") };
  const bad = attachmentFileError(file.mime, file.b64, file.fileName, t.imagesOnly);
  if (bad) return refuse(bad, 400, "file refused");
  const gate = uploadBlocked(deps.user, await deps.switches(), t);
  if (gate) return refuse(gate, 403, "switched off or no permission");
  if (!approvedInErp) return refuse("Not done: attaching a file runs only from your Approve click on the approval list in the ERP.", 403, "high risk outside the ERP approval");
  const before = await deps.read(t.before(id), company);
  if (!before.ok) return refuse("Not done: the record could not be read as you any more.", before.status, `before-read ${before.status}`);
  const held = t.soLease ? await writeHoldingTheLock(deps, row.id, path, company, (lease) => deps.write(row.id, method, path, null, company, { target: t, file }, lease)) : await deps.write(row.id, method, path, null, company, { target: t, file });
  if ("problem" in held) return refuse(held.problem, held.status, "edit lock");
  const res = held;
  const out = routeOutcomeText(res.status, res.body);
  if (!out.ok) return refuse(out.text, res.status, `HTTP ${res.status}`);
  await deps.finish(row.id, "done", `HTTP ${res.status}`);
  await deps.audit({ action: "ai_connector.write", entityType: t.module, entityId: path.slice(0, 200), summary: `Through the AI Connector (approved by the person in the ERP): ${row.summary}`.slice(0, 500), meta: { via: AI_CONNECTOR_VIA, confirmationId: row.id, clientId, method, path, upload: t.key, tier: "high", company, status: res.status, file: { name: file.fileName, mime: file.mime, bytes: Math.floor((file.b64.length * 3) / 4) } }, actorId: deps.user.id, actorEmail: deps.user.email });
  return { text: `${out.text}${stuckLockNote(res.body)}`, isError: false, status: res.status, note: "", target };
}

const stuckLockNote = (body: unknown): string => {
  const note = (body as { mcpNote?: unknown } | null)?.mcpNote;
  return typeof note === "string" && note ? ` ${note}` : "";
};

/** The sales-order line routes demand the order's edit lock; the confirm reserves one around the call and gives it back (owner 2026-12-24). */
/* The order route answers {salesOrder, items, pwpCodes}, so the version is under salesOrder, which is where the
   ERP's own screen reads it (so-versioned-mutation.ts). Reading the top level found 0 every time and refused every
   approved photo, so the shape is asserted here rather than assumed (owner 2026-12-24). */
export function soVersionOf(value: unknown): number | null {
  const body = (value ?? {}) as { salesOrder?: { version?: unknown } | null; version?: unknown };
  const raw = Number(body.salesOrder?.version ?? body.version ?? 0);
  return Number.isInteger(raw) && raw >= 1 ? raw : null;
}

async function writeHoldingTheLock(
  deps: RouteWriteDeps,
  rowId: string,
  path: string,
  company: string | null,
  run: (lease: string) => Promise<{ status: number; body: unknown }>,
): Promise<{ status: number; body: unknown } | { problem: string; status: number }> {
  const docNo = soDocOf(path);
  if (!docNo) return { problem: "That change cannot be done through the AI.", status: 400 };
  const order = await deps.read(`/api/scm/mfg-sales-orders/${encodeURIComponent(docNo)}`, company);
  if (!order.ok) return { problem: "Not done: the order could not be read as you any more.", status: order.status };
  const version = soVersionOf(order.value);
  if (version === null) return { problem: "Not done: the order did not say which version it is on.", status: 409 };
  return await withSoLineLease(deps, { rowId, docNo, company, version }, run);
}
