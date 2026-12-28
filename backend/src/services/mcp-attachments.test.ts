import { describe, expect, it, vi } from "vitest";
import type { AuthUser } from "./auth";
import type { DocRead } from "./mcp-get-document";
import { ATTACH_KINDS, proposeAttachment, recordIdOf, registerAttachmentTargets } from "./mcp-attachments";
import { matchRoute, WRITE_CATALOG } from "./mcp-route-catalog";
import { WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import type { ModuleSwitches, PendingAction } from "./mcp-store";
import { uploadAddress, uploadBody, uploadTarget, uploadTargetOf, type UploadTarget } from "./mcp-upload-targets";
import { proposeUpload, type UploadRequest } from "./mcp-uploads";

const ascii = (t: string): number[] => [...t].map((ch) => ch.charCodeAt(0));
const b64 = (bytes: number[]): string => btoa(String.fromCharCode(...bytes));
const chunk = (type: string, data: number[]): number[] => [(data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255, ...ascii(type), ...data, 0, 0, 0, 0];
const PNG = b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]), ...chunk("IDAT", [1, 2, 3]), ...chunk("IEND", [])]);
const EXE = b64([...ascii("MZ"), ...new Array<number>(60).fill(4)]);

const PI_ID = "11111111-2222-4333-8444-555555555555";
const LISTS: Partial<Record<string, Obj>> = {
  "/api/scm/purchase-invoices": { purchaseInvoices: [{ id: PI_ID, invoice_number: "ZZTEST-PI-0001" }, { id: "other", invoice_number: "ZZTEST-PI-00011" }] },
  "/api/scm/grns": { grns: [{ id: "g1", grn_number: "ZZTEST-GRN-1" }, { id: "g2", grn_number: "zztest-grn-1" }] },
  "/api/scm/payment-vouchers": { paymentVouchers: [] },
};
type Obj = Record<string, unknown>;
const reader = (status = 200) => {
  const calls: Array<[string, Obj | undefined]> = [];
  const read = async (path: string, query?: Obj): Promise<DocRead> => {
    calls.push([path, query]);
    if (status !== 200) return { ok: false, status, message: "no", note: "" };
    const v = LISTS[path];
    return v ? { ok: true, status: 200, value: v } : { ok: true, status: 200, value: { id: PI_ID } };
  };
  return { read, calls };
};

const user = { id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: ["*"], permissions_set: new Set(["*"]), page_access: {}, company: "HOUZS" } as unknown as AuthUser;
function routeDeps(rows: PendingAction[]): RouteWriteDeps {
  return {
    user,
    read: async () => ({ ok: true, status: 200, value: { id: PI_ID } }),
    switches: async () => ({ master: true, modules: Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }])) as ModuleSwitches }),
    twin: async () => ({ state: "none" }), createPending: async (payload, summary) => {
      rows.push({ id: `mcpx_${rows.length + 1}`, kind: "route", payload, summary });
      return `mcpx_${rows.length}`;
    },
    finish: async () => undefined,
    write: async () => ({ status: 200, body: { ok: true } }),
    audit: async () => undefined,
    now: () => Date.parse("2026-12-17T00:00:00Z"),
    approvalsUrl: () => "https://zztest.invalid/ai-connector?approvals=1",
  };
}
const slot = (rows: PendingAction[], read = reader().read) => ({ read, company: "HOUZS", proposeUpload: (req: UploadRequest) => proposeUpload(routeDeps(rows), req) });

describe("loading never fails on a refused target", () => {
  it("a target the upload registry refuses is logged and left out, and the others still register", async () => {
    vi.resetModules();
    const fresh = await import("./mcp-attachments");
    const freshTargets = await import("./mcp-upload-targets");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const skipped = fresh.registerAttachmentTargets((t) => {
      if (t.key === "grn") throw new Error("POST /api/scm/grns/:id/files is not never in the write catalog");
      freshTargets.registerUploadTarget(t);
    });
    expect(skipped).toEqual(["grn"]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/attachment target grn left out/), expect.stringMatching(/not never/));
    expect(freshTargets.uploadTarget("grn")).toBeUndefined();
    expect(freshTargets.uploadTarget("purchase_invoice")).toBeDefined();
    warn.mockRestore();
    vi.resetModules();
  });
});

describe("propose_attachment targets", () => {
  it("register once, and each is the document's own catalogued files route", () => {
    registerAttachmentTargets();
    registerAttachmentTargets();
    for (const k of Object.values(ATTACH_KINDS)) {
      const t = uploadTarget(k.target.key);
      expect(t).toBe(k.target);
      const path = k.target.path((k.target as UploadTarget).sample ?? "1");
      expect(k.target.pattern.test(path)).toBe(true);
      const hit = matchRoute(k.target.method, path);
      expect(hit && `${hit.route.method} ${hit.route.path}`).toBe(k.target.route);
      expect(uploadTargetOf(k.target.method, path)?.key).toBe(k.target.key);
      expect(k.target.pattern.test(`${path}/x`)).toBe(false);
    }
  });

  it("the files routes stay NEVER in the write catalog, so only these targets reach them (and registration cannot be refused)", () => {
    for (const k of Object.values(ATTACH_KINDS)) {
      const route = WRITE_CATALOG.find((r) => `${r.method} ${r.path}` === k.target.route);
      expect(route?.tier, k.target.route).toBe("never");
    }
  });

  it("on this catalog the upload registry's own asserts accept every target: nothing is skipped", async () => {
    vi.resetModules();
    const fresh = await import("./mcp-attachments");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(fresh.registerAttachmentTargets()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
    vi.resetModules();
  });

  it("sends the body the document file routes read: fileName, mime and plain base64", () => {
    const t = ATTACH_KINDS.purchase_invoice.target;
    const out = uploadBody(t, { fileName: "zztest.png", mime: "image/png", b64: PNG });
    expect(JSON.parse(String(out.body))).toEqual({ fileName: "zztest.png", mime: "image/png", dataBase64: PNG });
  });
});

describe("a service case and a project take the file as raw bytes, with its kind in the address", () => {
  const file = { fileName: "zztest a&b.png", mime: "image/png", b64: PNG };
  it("the address carries category, extension and name; the armed path does not", () => {
    const t = ATTACH_KINDS.service_case.target;
    const at = new URL(uploadAddress(t, t.path("42"), file), "https://zztest.invalid");
    expect(at.pathname).toBe("/api/assr/42/attachments");
    expect(Object.fromEntries(at.searchParams)).toEqual({ category: "complaint", ext: "png", name: "zztest a&b.png" });
    expect(uploadBody(t, file).contentType).toBe("image/png");
    expect(uploadAddress(ATTACH_KINDS.grn.target, "/api/scm/grns/g1/files", file)).toBe("/api/scm/grns/g1/files");
    expect(ATTACH_KINDS.project.target.pattern.test("/api/projects/checklist/attachments")).toBe(false);
  });

  it("the summary says the customer can see a file put on a service case", async () => {
    LISTS["/api/assr"] = { data: [{ id: 42, assr_no: "ZZTEST-ASSR-1" }] };
    const rows: PendingAction[] = [];
    const out = await proposeAttachment(slot(rows), { target: "service_case", number: "ZZTEST-ASSR-1", file_name: "a.png", mime: "image/png", base64: PNG });
    expect(out.isError, out.text).toBe(false);
    expect(rows[0]?.payload).toMatchObject({ tier: "high", method: "PUT", path: "/api/assr/42/attachments" });
    expect(String(rows[0]?.payload.summary)).toMatch(/customer can see this file/);
  });
});

describe("finding the document by its number, as the person", () => {
  it("exactly one record with that number", async () => {
    const kinds = ATTACH_KINDS;
    const { read, calls } = reader();
    expect(await recordIdOf(read, kinds.purchase_invoice, "zztest-pi-0001")).toEqual({ id: PI_ID });
    expect(calls[0]).toEqual(["/api/scm/purchase-invoices", { q: "zztest-pi-0001", page: "0", pageSize: "50" }]);
    expect(await recordIdOf(read, kinds.grn, "ZZTEST-GRN-1")).toMatchObject({ status: 409 });
    expect(await recordIdOf(read, kinds.payment_voucher, "ZZTEST-PV-1")).toMatchObject({ status: 404 });
    expect(await recordIdOf(reader(403).read, kinds.grn, "ZZTEST-GRN-1")).toMatchObject({ status: 403, problem: expect.stringMatching(/don't have access/) });
  });
});

describe("propose_attachment", () => {
  it("proposes ONE file on the record, always high tier, needing the ERP Approve", async () => {
    const rows: PendingAction[] = [];
    const out = await proposeAttachment(slot(rows), { target: "purchase_invoice", number: "ZZTEST-PI-0001", file_name: "zztest.png", mime: "image/png", base64: PNG });
    expect(out.isError, out.text).toBe(false);
    expect(JSON.parse(out.text).tier).toBe("high");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload.path).toBe(`/api/scm/purchase-invoices/${PI_ID}/files`);
    expect(rows[0]?.payload.tier).toBe("high");
    expect(rows[0]?.payload.upload).toMatchObject({ target: "purchase_invoice", id: PI_ID, mime: "image/png" });
  });

  it("proposes nothing for an unknown number, an unknown target, a missing file or a program", async () => {
    const rows: PendingAction[] = [];
    expect((await proposeAttachment(slot(rows), { target: "payment_voucher", number: "ZZTEST-PV-1", file_name: "a.png", mime: "image/png", base64: PNG })).status).toBe(404);
    expect((await proposeAttachment(slot(rows), { target: "sales_order", number: "X", file_name: "a.png", mime: "image/png", base64: PNG })).status).toBe(400);
    expect((await proposeAttachment(slot(rows), { target: "grn", number: "ZZTEST-GRN-1", file_name: "a.png", mime: "image/png", base64: "" })).status).toBe(400);
    expect((await proposeAttachment(slot(rows), { target: "purchase_invoice", number: "ZZTEST-PI-0001", file_name: "a.png", mime: "image/png", base64: EXE })).status).toBe(400);
    expect(rows).toEqual([]);
  });
});
