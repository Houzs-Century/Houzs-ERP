import { describe, expect, it } from "vitest";
import { attachmentFileError } from "./mcp-file-checks";
import { registerUploadTarget, UPLOAD_KIND, uploadBody, uploadTargetOf, type UploadTarget } from "./mcp-upload-targets";
import { decodeBase64, DOC_FILE_MIMES } from "../scm/lib/doc-files";
import { proposeUpload } from "./mcp-uploads";
import { bodyRefusal, confirmRouteAction, needsErpApproval, WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import { matchRoute, routeWritable, WRITE_CATALOG } from "./mcp-route-catalog";
import { admitMcpWrite, armAction, ROUTE_KIND } from "./mcp-inner";
import type { AuthUser } from "./auth";
import type { AuditInput } from "./audit";
import type { ModuleSwitches, PendingAction } from "./mcp-store";

const ascii = (s: string): number[] => [...s].map((ch) => ch.charCodeAt(0));
const b64 = (bytes: number[]): string => btoa(String.fromCharCode(...bytes));
const chunk = (type: string, data: number[]): number[] => [(data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255, ...ascii(type), ...data, 0, 0, 0, 0];
const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]), ...chunk("IDAT", [1, 2, 3]), ...chunk("IEND", [])];
const PNG = b64(PNG_BYTES);
const pdfOf = (body: string): string => b64([...ascii(`%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R ${body} >> endobj\n%%EOF\n`)]);
const EXE = b64([...ascii("MZ"), ...new Array<number>(60).fill(4)]);

const ZZ_TARGET: UploadTarget = {
  key: "zztest-photo",
  label: "ZZTEST photo on a service case",
  module: "service-cases",
  route: "PUT /api/assr/:id/attachments",
  method: "PUT",
  pattern: /^\/api\/assr\/[^/]+\/attachments$/,
  path: (id) => `/api/assr/${encodeURIComponent(id)}/attachments`,
  before: (id) => `/api/assr/${encodeURIComponent(id)}`,
  as: "raw",
};
registerUploadTarget(ZZ_TARGET);

const user = (perms: string[]): AuthUser => ({ id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: perms, permissions_set: new Set(perms), company: "HOUZS" }) as unknown as AuthUser;
const switchesWith = (high: boolean): ModuleSwitches => Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high }]));

type Seen = { rows: PendingAction[]; writes: { path: string; upload: boolean }[]; audits: AuditInput[] };
function deps(u: AuthUser, seen: Seen, high = true): RouteWriteDeps {
  return {
    user: u,
    read: async () => ({ ok: true, status: 200, value: { id: 101 } }),
    switches: async () => ({ master: true, modules: switchesWith(high) }),
    createPending: async (payload, summary) => {
      seen.rows.push({ id: `mcpx_${seen.rows.length + 1}`, kind: "route", payload, summary });
      return `mcpx_${seen.rows.length}`;
    },
    finish: async () => undefined,
    write: async (_id, _m, path, _b, _c, upload) => {
      seen.writes.push({ path, upload: !!upload });
      return { status: 200, body: { ok: true } };
    },
    audit: async (e) => {
      seen.audits.push(e);
    },
    now: () => Date.parse("2026-12-17T00:00:00Z"),
    approvalsUrl: () => "https://zztest.invalid/ai-connector?approvals=1",
  };
}
const newSeen = (): Seen => ({ rows: [], writes: [], audits: [] });
const req = (b: string, mime = "image/png", fileName = "zztest.png") => ({ target: "zztest-photo", id: "101", company: "HOUZS", file: { fileName, mime, b64: b } });

describe("upload extension point: the file checks", () => {
  it("passes a real PNG and a plain PDF; refuses a program, a wrong type, active PDF content and data hidden after the image", () => {
    expect(attachmentFileError("image/png", PNG, "zztest.png")).toBeNull();
    expect(attachmentFileError("application/pdf", pdfOf(""), "zztest.pdf")).toBeNull();
    expect(attachmentFileError("application/pdf", pdfOf(""), "zztest.pdf", true)).toMatch(/photos only/);
    expect(attachmentFileError("image/png", EXE, "zztest.png")).toMatch(/program/);
    expect(attachmentFileError("image/png", PNG, "zztest.exe")).toMatch(/program or script/);
    expect(attachmentFileError("image/jpeg", PNG, "zztest.jpg")).toMatch(/not the image\/jpeg/);
    expect(attachmentFileError("application/pdf", pdfOf("/OpenAction 3 0 R"), "zztest.pdf")).toMatch(/active content/);
    expect(attachmentFileError("application/pdf", pdfOf("/J#61vaScript (x)"), "zztest.pdf")).toMatch(/active content/);
    expect(attachmentFileError("image/png", b64([...PNG_BYTES, 1, 2, 3]), "zztest.png")).toMatch(/hidden after the end/);
  });
});

describe("upload extension point: targets and the write fence", () => {
  it("a target key registers once; only its own method and path match", () => {
    expect(() => registerUploadTarget(ZZ_TARGET)).toThrow(/twice/);
    expect(uploadTargetOf("PUT", "/api/assr/101/attachments")?.key).toBe("zztest-photo");
    expect(uploadTargetOf("POST", "/api/assr/101/attachments")).toBeNull();
    expect(uploadTargetOf("PUT", "/api/assr/101/attachments/thumb")).toBeNull();
  });

  it("the upload route stays closed to route writes; an armed upload is admitted only on a target's path, once", () => {
    expect(routeWritable("PUT", "/api/assr/101/attachments")).toBe(false);
    const now = Date.parse("2026-12-17T00:00:00Z");
    armAction("zz1", ROUTE_KIND, "tok", "PUT", "/api/assr/101/attachments", now);
    expect(admitMcpWrite({ method: "PUT", path: "/api/assr/101/attachments", actionId: "zz1", tokenId: "tok", now })).toBe(false);
    armAction("zz2", UPLOAD_KIND, "tok", "PUT", "/api/assr/101/attachments", now);
    expect(admitMcpWrite({ method: "PUT", path: "/api/assr/101/attachments", actionId: "zz2", tokenId: "tok", now })).toBe(true);
    expect(admitMcpWrite({ method: "PUT", path: "/api/assr/101/attachments", actionId: "zz2", tokenId: "tok", now })).toBe(false);
    armAction("zz3", UPLOAD_KIND, "tok", "PUT", "/api/assr/101", now);
    expect(admitMcpWrite({ method: "PUT", path: "/api/assr/101", actionId: "zz3", tokenId: "tok", now })).toBe(false);
  });

  it("builds the body in the route's own shape", () => {
    const raw = uploadBody(ZZ_TARGET, { fileName: "zztest.png", mime: "image/png", b64: PNG });
    expect(raw.contentType).toBe("image/png");
    expect((raw.body as Uint8Array).length).toBe(PNG_BYTES.length);
    const json = uploadBody({ ...ZZ_TARGET, as: "json", field: "photo" }, { fileName: "zztest.png", mime: "image/png", b64: PNG });
    expect(JSON.parse(json.body as string)).toEqual({ photo: `data:image/png;base64,${PNG}`, fileName: "zztest.png" });
    const form = uploadBody({ ...ZZ_TARGET, as: "multipart" }, { fileName: "zztest.png", mime: "image/png", b64: PNG });
    expect(form.contentType).toBeNull();
    expect(form.body).toBeInstanceOf(FormData);
  });

  it("json-b64 is the document file routes' shape: their parser takes it as it is (W4, 2026-12-17)", () => {
    for (const b64 of [PNG, `data:image/png;base64,${PNG}`, `${PNG.slice(0, 8)}\n${PNG.slice(8)}`]) {
      const out = uploadBody({ ...ZZ_TARGET, as: "json-b64" }, { fileName: "zztest.png", mime: "image/png", b64 });
      expect(out.contentType).toBe("application/json");
      const body = JSON.parse(out.body as string) as { fileName: string; mime: string; dataBase64: string };
      expect(Object.keys(body).sort()).toEqual(["dataBase64", "fileName", "mime"]);
      expect(body.dataBase64.startsWith("data:")).toBe(false);
      expect(DOC_FILE_MIMES.has(body.mime)).toBe(true);
      expect(Array.from(decodeBase64(body.dataBase64) ?? [])).toEqual(Array.from(PNG_BYTES));
    }
    const named = JSON.parse(uploadBody({ ...ZZ_TARGET, as: "json-b64", field: "photoBase64" }, { fileName: "zztest.png", mime: "image/png", b64: PNG }).body as string);
    expect(named).toEqual({ fileName: "zztest.png", mime: "image/png", photoBase64: PNG });
  });
});

describe("upload extension point: propose, then only the person's ERP Approve runs it", () => {
  it("refuses an unknown target, a bad file, the module's high-risk switch off and a missing permission; nothing is filed", async () => {
    const seen = newSeen();
    expect((await proposeUpload(deps(user(["*"]), seen), { ...req(PNG), target: "zztest-none" })).status).toBe(404);
    expect((await proposeUpload(deps(user(["*"]), seen), req(EXE))).status).toBe(400);
    expect((await proposeUpload(deps(user(["*"]), seen, false), req(PNG))).status).toBe(403);
    expect((await proposeUpload(deps(user(["service_cases.read"]), seen), req(PNG))).status).toBe(403);
    expect(seen.rows).toEqual([]);
  });

  it("the target's catalog route gates decide, page-access areas included: a PI edit area passes, view-only or no area is refused (W4, 2026-12-17)", async () => {
    const pi: UploadTarget = { key: "zztest-pi-file", label: "ZZTEST file on a purchase invoice", module: "purchasing", route: "POST /api/scm/purchase-invoices/:id/files", method: "POST", pattern: /^\/api\/scm\/purchase-invoices\/[^/]+\/files$/, path: (id) => `/api/scm/purchase-invoices/${encodeURIComponent(id)}/files`, before: (id) => `/api/scm/purchase-invoices/${encodeURIComponent(id)}`, as: "json-b64" };
    registerUploadTarget(pi);
    const buyer = (level: string | null): AuthUser => ({ ...user([]), scm_l2_configured: true, page_access: level ? { "scm.procurement.pi": level } : { "scm.procurement.grn": "edit" } }) as unknown as AuthUser;
    const piReq = { ...req(PNG), target: pi.key };
    const ok = newSeen();
    const passed = await proposeUpload(deps(buyer("edit"), ok), piReq);
    expect(passed.isError, passed.text).toBe(false);
    expect(ok.rows[0]?.payload.tier).toBe("high");
    for (const level of ["view", null]) {
      const seen = newSeen();
      const out = await proposeUpload(deps(buyer(level), seen), piReq);
      expect(out.status, String(level)).toBe(403);
      expect(out.text).toMatch(/edit access to "Purchase Invoices"/);
      expect(seen.rows).toEqual([]);
    }
    const lost = newSeen();
    expect((await proposeUpload(deps(user(["*"]), lost), { ...piReq })).isError).toBe(false);
    const missing: UploadTarget = { ...pi, key: "zztest-no-route", route: "POST /api/zztest/none", pattern: /^\/api\/zztest\/none$/ };
    expect(() => registerUploadTarget(missing)).toThrow(/not POST \/api\/zztest\/none/);
  });

  it("files a high-tier proposal that needs the ERP Approve; confirm from the chat runs nothing; the Approve runs ONE upload, audited without the bytes", async () => {
    const seen = newSeen();
    const out = await proposeUpload(deps(user(["service_cases.write"]), seen), req(PNG));
    expect(out.isError).toBe(false);
    expect(JSON.parse(out.text).tier).toBe("high");
    const row = seen.rows[0];
    expect(needsErpApproval(row)).toBe(true);
    const chat = await confirmRouteAction(deps(user(["service_cases.write"]), seen), row, "zz-client", false);
    expect(chat.isError).toBe(true);
    expect(seen.writes).toEqual([]);
    const approved = await confirmRouteAction(deps(user(["service_cases.write"]), seen), row, "erp-approval", true);
    expect(approved.isError).toBe(false);
    expect(seen.writes).toEqual([{ path: "/api/assr/101/attachments", upload: true }]);
    const done = seen.audits.find((a) => a.action === "ai_connector.write");
    expect(done?.meta).toMatchObject({ upload: "zztest-photo", tier: "high", file: { name: "zztest.png", mime: "image/png" } });
    expect(JSON.stringify(seen.audits)).not.toContain(PNG);
  });

  it("a row whose path was changed after propose is refused at the Approve", async () => {
    const seen = newSeen();
    await proposeUpload(deps(user(["*"]), seen), req(PNG));
    const row = { ...seen.rows[0], payload: { ...seen.rows[0].payload, path: "/api/assr/202/attachments" } };
    const out = await confirmRouteAction(deps(user(["*"]), seen), row, "erp-approval", true);
    expect(out.isError).toBe(true);
    expect(seen.writes).toEqual([]);
  });
});

describe("registerUploadTarget refuses a target the catalog does not back as never (round-5 review 2026-12-17)", () => {
  const base: UploadTarget = { key: "zztest-grn-file", label: "ZZTEST file on a GRN", module: "purchasing", route: "POST /api/scm/grns/:id/files", method: "POST", pattern: /^\/api\/scm\/grns\/[^/]+\/files$/, path: (id) => `/api/scm/grns/${encodeURIComponent(id)}/files`, before: (id) => `/api/scm/grns/${encodeURIComponent(id)}`, as: "json-b64" };

  it("every document /:id/files upload route is never in the catalog, so propose_change cannot reach it", () => {
    for (const doc of ["ap-invoices", "credit-notes", "delivery-returns", "grns", "payment-requests", "payment-vouchers", "product-requests", "purchase-invoices", "purchase-returns"]) {
      expect(matchRoute("POST", `/api/scm/${doc}/1/files`)?.route.tier, doc).toBe("never");
    }
  });

  it("a route key that is not the one its path matches throws", () => {
    expect(() => registerUploadTarget({ ...base, key: "zztest-wrong-route", route: "POST /api/scm/purchase-invoices/:id/files" })).toThrow(/matches catalog route POST \/api\/scm\/grns\/:id\/files/);
  });

  it("a route that is not never throws", () => {
    const normal = WRITE_CATALOG.find((r) => r.method === "POST" && r.tier === "normal" && /^\/api\/[a-z-]+$/.test(r.path));
    expect(normal).toBeDefined();
    const path = String(normal?.path);
    expect(() => registerUploadTarget({ ...base, key: "zztest-normal-route", route: `POST ${path}`, pattern: new RegExp(`^${path}$`), path: () => path })).toThrow(/must be never/);
  });

  it("a pattern that misses its own path throws; a correct never target registers", () => {
    expect(() => registerUploadTarget({ ...base, key: "zztest-bad-pattern", pattern: /^\/api\/zztest$/ })).toThrow(/pattern/);
    expect(() => registerUploadTarget(base)).not.toThrow();
  });
});

describe("no AI write can name an existing stored file (round-5 review 2026-12-17)", () => {
  const STORAGE_KEY = /(r2_?key|photo_?keys?|file_?keys?|attachment_?keys?|storage_?(path|key)|img_?key|thumb_?key|media_?refs|photo_?refs|invoice_?refs|quote_?refs)$/i;

  it("every route whose body takes a storage key refuses that key, except the proof-of-delivery routes the owner opened", () => {
    /* Owner 2026-12-22 opened signing and completing a delivery. A photo key there is safe to pass on: the ERP
       itself (scm/lib/pod-photo-claim.ts) only accepts a key that was uploaded for THAT stop, so a key the AI
       invented, or one belonging to another delivery, is refused by the route whatever the AI sends. */
    const open = WRITE_CATALOG.filter((r) => r.tier !== "never" && !r.opened).flatMap((r) => (r.body ?? []).filter((k) => STORAGE_KEY.test(k) && !(r.refuseKeys ?? []).includes(k)).map((k) => `${r.method} ${r.path} ${k}`));
    expect(open).toEqual([]);
    const openedWithKeys = WRITE_CATALOG.filter((r) => r.opened && (r.body ?? []).some((k) => STORAGE_KEY.test(k)) && !(r.refuseKeys ?? []).some((k) => STORAGE_KEY.test(k))).map((r) => `${r.method} ${r.path}`);
    expect(openedWithKeys.sort()).toEqual(["POST /api/scm/delivery-jobs/:sourceType/:sourceId/:leg/add-photos", "POST /api/scm/delivery-jobs/:sourceType/:sourceId/:leg/complete", "POST /api/scm/delivery-orders-mfg/:id/delivery-issue", "POST /api/scm/delivery-orders-mfg/:id/pod-photos"]);
    /* Opening a route does not lift its own refused keys: the invoice footer takes bank details, never a logo file. */
    const branding = WRITE_CATALOG.find((r) => r.method === "PUT" && r.path === "/api/branding") as (typeof WRITE_CATALOG)[number];
    const logoKey = (branding.body ?? []).find((k) => STORAGE_KEY.test(k)) as string;
    expect(bodyRefusal(branding, { [logoKey]: "zztest/logo.png" })).toMatch(/cannot be sent through the AI/);
  });

  it("proof of delivery is opened at high and a site photo on a project is still never", () => {
    for (const [m, p] of [["POST", "/api/scm/delivery-orders-mfg/1/pod-photos"], ["POST", "/api/scm/delivery-jobs/do/1/1/add-photos"], ["POST", "/api/scm/delivery-jobs/do/1/1/complete"]]) {
      expect(matchRoute(m, p)?.route.tier, p).toBe("high");
    }
    expect(matchRoute("POST", "/api/projects/1/phase-photos")?.route.tier, "a project site photo is an upload").toBe("never");
  });

  it("a storage key in the body is refused outside the opened delivery routes", () => {
    const wo = matchRoute("POST", "/api/scm/delivery-orders-mfg/1/delivery-issue")?.route;
    expect(wo).toBeDefined();
    if (!wo) return;
    expect(String(bodyRefusal(wo, { kinds: ["damaged"], note: "ZZTEST" }))).not.toMatch(/photoKeys/);
    const other = WRITE_CATALOG.find((r) => !r.opened && r.tier !== "never" && (r.body ?? []).some((k) => STORAGE_KEY.test(k) && (r.refuseKeys ?? []).includes(k)));
    if (other) {
      const key = (other.body ?? []).find((k) => STORAGE_KEY.test(k)) as string;
      expect(bodyRefusal(other, { [key]: ["zztest/other-do.jpg"] })).toMatch(new RegExp(`${key} cannot be sent through the AI`));
    }
  });
});

