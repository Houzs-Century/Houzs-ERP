import { describe, expect, it } from "vitest";
import type { AuthUser } from "./auth";
import type { DocRead } from "./mcp-get-document";
import { approvalView } from "./mcp-approvals";
import { matchRoute } from "./mcp-route-catalog";
import { WRITE_MODULES, type RouteWriteDeps } from "./mcp-route-writes";
import { AWAITING_APPROVAL, pendingFileRow, type ModuleSwitches, type PendingAction } from "./mcp-store";
import { servableFile } from "./mcp-file-checks";
import { registerUploadTarget, uploadAddress, uploadBody, uploadTargetOf } from "./mcp-upload-targets";
import { confirmUpload, proposeUpload, type UploadRequest } from "./mcp-uploads";
import { LEASE_HELD, LEASE_MOVED, soVersionOf } from "./mcp-so-lease";
import { OUTCOME_UNKNOWN } from "./mcp-outcome";
import { innerWriteHeaders, MCP_ACTION_HEADER } from "./mcp-inner";
import { SO_EDIT_LEASE_HEADER } from "../scm/lib/so-edit-lease";
import { LOCK_LINE, PO_CARRY_LINE, LINE_SEP, lineParts, linePart, proposeLinePhoto, registerLinePhotoTarget, SO_LINE_PHOTO, soLineOf } from "./mcp-line-photos";

type Obj = Record<string, unknown>;
const ascii = (t: string): number[] => [...t].map((ch) => ch.charCodeAt(0));
const b64 = (bytes: number[]): string => btoa(String.fromCharCode(...bytes));
const chunk = (type: string, data: number[]): number[] => [(data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255, ...ascii(type), ...data, 0, 0, 0, 0];
const PNG = b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]), ...chunk("IDAT", [1, 2, 3]), ...chunk("IEND", [])]);
const PDF = b64([...ascii("%PDF-1.4\n"), ...new Array<number>(40).fill(32)]);
const EXE = b64([...ascii("MZ"), ...new Array<number>(60).fill(4)]);

const DOC = "ZZTEST-SO-0001";
const L1 = "aaaaaaaa-1111-4111-8111-111111111111";
const L2 = "bbbbbbbb-2222-4222-8222-222222222222";
const ORDER = {
  salesOrder: { doc_no: DOC, version: 7 },
  pwpCodes: [],
  items: [
    { id: L1, line_no: 1, item_code: "ZZTEST-SOFA", description: "3 seater", photo_urls: ["so-items/x/1.jpg"], cancelled: false },
    { id: L2, line_no: 2, item_code: "ZZTEST-TABLE", description: "coffee table", photo_urls: null, cancelled: false },
    { id: "cc", line_no: 3, item_code: "ZZTEST-SOFA", description: "2 seater", photo_urls: null, cancelled: false },
    { id: "dd", line_no: 4, item_code: "ZZTEST-GONE", description: "cancelled one", photo_urls: null, cancelled: true },
  ],
};

/* pendingFileRow's one SELECT, against rows in memory; every statement it ran is kept, so a test can see what it
   filtered on (owner 2026-12-24). */
function fakeDb(rows: Array<Record<string, unknown>>): { prepare: (sql: string) => { bind: (...a: unknown[]) => { first: <T>() => Promise<T | null> } }; ran: string[] } {
  const ran: string[] = [];
  return {
    ran,
    prepare: (sql: string) => {
      ran.push(sql.trim());
      /* The fake filters on the columns THIS statement names, in their order, so a predicate dropped from the SQL
         is really dropped here too (owner 2026-12-24). */
      const cols = [...sql.matchAll(/([a-z_]+) = \?/g)].map((m) => m[1] as string);
      const lits = [...sql.matchAll(/([a-z_]+) = '([^']*)'/g)].map((m) => [m[1] as string, m[2] as string] as const);
      return {
        bind: (...a: unknown[]) => ({
          first: async <T,>(): Promise<T | null> => (rows.find((r) => cols.every((col, i) => r[col] === a[i]) && lits.every(([col, v]) => r[col] === v)) ?? null) as T | null,
        }),
      };
    },
  };
}

const user = { id: 9, email: "zztest@houzs.test", name: "ZZTEST Staff", status: "active", permissions: ["*"], permissions_set: new Set(["*"]), page_access: {}, company: "HOUZS" } as unknown as AuthUser;

type Call = { method: string; path: string; upload: unknown; lease: string | null; body: unknown };
type Harness = { held: () => string | null; rows: PendingAction[]; reads: string[]; writes: Call[]; deps: RouteWriteDeps; slot: { read: (p: string, q?: Obj) => Promise<DocRead>; company: string | null; proposeUpload: (r: UploadRequest) => Promise<ReturnType<typeof proposeUpload>> extends never ? never : ReturnType<typeof proposeUpload> } };

function harness(opts: { releaseFails?: boolean; throwOnPost?: boolean; order?: Obj | null; status?: number; heldBy?: string; failPost?: boolean } = {}): Harness {
  const rows: PendingAction[] = [];
  const reads: string[] = [];
  const writes: Call[] = [];
  let held: string | null = opts.heldBy ?? null;
  let version = Number((ORDER as { salesOrder: { version: number } }).salesOrder.version);
  const read = async (path: string): Promise<DocRead> => {
    reads.push(path);
    if (opts.status && opts.status !== 200) return { ok: false, status: opts.status, message: "no", note: "" };
    const order = opts.order === undefined ? ORDER : opts.order;
    if (path === `/api/scm/mfg-sales-orders/${DOC}`) return order ? { ok: true, status: 200, value: order } : { ok: false, status: 404, message: "no", note: "" };
    return { ok: false, status: 404, message: "no", note: "" };
  };
  const deps: RouteWriteDeps = {
    user,
    read: read as RouteWriteDeps["read"],
    switches: async () => ({ master: true, modules: Object.fromEntries(WRITE_MODULES.map((m) => [m, { on: true, high: true }])) as ModuleSwitches }),
    createPending: async (payload: Obj, summary: string) => {
      rows.push({ id: `mcpx_${rows.length + 1}`, kind: "route", payload, summary });
      return `mcpx_${rows.length}`;
    },
    finish: async () => undefined,
    /* Not a stub that says 201: the sales-order line routes refuse a writer who does not hold the order's edit
       lock, and this fake refuses on the same rule, so a write that forgets the lock fails here too
       (requireSoLineWriteLease, owner 2026-12-24). */
    write: async (_id: string, method: string, path: string, body: unknown, _company: unknown, upload: unknown, lease?: string | null) => {
      writes.push({ method, path, upload, lease: lease ?? null, body });
      if (opts.throwOnPost && method === "POST") throw new Error("the network went away mid-write");
      const b = (body ?? {}) as Obj;
      if (method === "PATCH" && path === `/api/scm/mfg-sales-orders/${DOC}`) {
        if (Number(b.version) !== version) return { status: 409, body: { error: "so_version_conflict", currentVersion: version } };
        if (b.reserveLineWrites === true) {
          if (held) return { status: 409, body: { error: "so_edit_lease_conflict", reason: "held" } };
          held = String(b.lineWriteLeaseToken ?? "");
          version += 1;
          return { status: 200, body: { ok: true, reserved: true, version, leaseToken: held } };
        }
        if (b.completeLineWrites === true) {
          if (opts.releaseFails) return { status: 500, body: { error: "update_failed" } };
          if (held !== String(b.lineWriteLeaseToken ?? "")) return { status: 409, body: { error: "so_edit_lease_conflict" } };
          held = null;
          return { status: 200, body: { ok: true, released: true, version } };
        }
        return { status: 200, body: { ok: true } };
      }
      if (!lease || lease !== held) return { status: 409, body: { error: "so_edit_lease_conflict", reason: lease ? "held" : "missing" } };
      if (opts.failPost) return { status: 500, body: { error: "boom" } };
      return { status: 201, body: { photoKey: "so-items/x/new.png" } };
    },
    audit: async () => undefined,
    now: () => Date.parse("2026-12-24T00:00:00Z"),
    approvalsUrl: () => "https://zztest.invalid/ai-connector?approvals=1",
  } as unknown as RouteWriteDeps;
  return { rows, reads, writes, deps, held: () => held, slot: { read: read as Harness["slot"]["read"], company: "HOUZS", proposeUpload: (req: UploadRequest) => proposeUpload(deps, req) } as Harness["slot"] };
}

const ask = (h: Harness, args: Obj) => proposeLinePhoto(h.slot, { doc_no: DOC, file_name: "front.png", mime: "image/png", base64: PNG, ...args });

describe("the photo place is a real catalog route the AI cannot reach any other way", () => {
  it("registers against the real catalog: the route it names, and never tier", () => {
    expect(registerLinePhotoTarget()).toBe(true);
    const hit = matchRoute("POST", SO_LINE_PHOTO.path(linePart(DOC, L1)));
    expect(hit && `${hit.route.method} ${hit.route.path}`).toBe(SO_LINE_PHOTO.route);
    expect(hit?.route.tier).toBe("never");
  });

  it("the registry still refuses a place whose route the AI could reach any other way", () => {
    const open = matchRoute("POST", "/api/assr");
    expect(open?.route.tier).not.toBe("never");
    expect(() =>
      registerUploadTarget({ ...SO_LINE_PHOTO, key: "zztest_open_route", route: "POST /api/assr", pattern: /^\/api\/assr$/, sample: "1", path: () => "/api/assr", before: () => "/api/assr" }),
    ).toThrow(/must be never/);
    expect(() => registerUploadTarget({ ...SO_LINE_PHOTO, key: "zztest_wrong_route", route: "POST /api/nowhere" })).toThrow(/not POST \/api\/nowhere/);
  });

  it("its own path is the one the registry matches it by", () => {
    expect(registerLinePhotoTarget()).toBe(true);
    expect(uploadTargetOf("POST", SO_LINE_PHOTO.path(linePart(DOC, L1)))?.key).toBe(SO_LINE_PHOTO.key);
    expect(uploadTargetOf("POST", "/api/scm/mfg-sales-orders/X/items/Y/photos/Z")).toBe(null);
    expect(uploadTargetOf("DELETE", SO_LINE_PHOTO.path(linePart(DOC, L1)))).toBe(null);
  });

  it("sends the photo as multipart under the field the handler reads", async () => {
    const { body, contentType } = uploadBody(SO_LINE_PHOTO, { fileName: "front.png", mime: "image/png", b64: PNG });
    expect(contentType).toBe(null);
    expect(body).toBeInstanceOf(FormData);
    const f = (body as FormData).get("file");
    expect(f).toBeInstanceOf(Blob);
    expect((f as File).name).toBe("front.png");
    expect((f as Blob).type).toBe("image/png");
    expect([...new Uint8Array(await (f as Blob).arrayBuffer())]).toEqual([...atob(PNG)].map((ch) => ch.charCodeAt(0)));
    expect(uploadAddress(SO_LINE_PHOTO, "/p", { fileName: "f", mime: "image/png", b64: PNG })).toBe("/p");
  });
});

describe("finding the one line the person means", () => {
  it("by line number, and by an item code that is on one line only", async () => {
    const h = harness();
    expect(await soLineOf(h.slot.read, DOC, { line: 2, itemCode: "" })).toEqual({ line: { id: L2, no: 2, itemCode: "ZZTEST-TABLE", description: "coffee table", photos: 0, cancelled: false } });
    expect(await soLineOf(h.slot.read, DOC, { line: 0, itemCode: "zztest-table" })).toEqual({ line: { id: L2, no: 2, itemCode: "ZZTEST-TABLE", description: "coffee table", photos: 0, cancelled: false } });
  });

  it("refuses an item code on two lines instead of picking one", async () => {
    const out = await soLineOf(harness().slot.read, DOC, { line: 0, itemCode: "ZZTEST-SOFA" });
    expect(out).toEqual({ problem: `sales order ${DOC} has 2 lines with item code ZZTEST-SOFA (lines 1, 3): give the line number instead`, status: 409 });
  });

  it("refuses a cancelled line, a line that is not there, and an order that is not the person's", async () => {
    const h = harness();
    expect(await soLineOf(h.slot.read, DOC, { line: 4, itemCode: "" })).toEqual({ problem: `line 4 ZZTEST-GONE (cancelled one) of ${DOC} is cancelled, and the ERP's own screen takes no photo on a cancelled line`, status: 409 });
    expect(await soLineOf(h.slot.read, DOC, { line: 9, itemCode: "" })).toEqual({ problem: `sales order ${DOC} has no line 9`, status: 404 });
    expect(await soLineOf(harness({ order: null }).slot.read, DOC, { line: 1, itemCode: "" })).toEqual({ problem: `there is no sales order ${DOC} you can open`, status: 404 });
    expect(await soLineOf(harness({ status: 403 }).slot.read, DOC, { line: 1, itemCode: "" })).toEqual({ problem: "you don't have access to sales orders", status: 403 });
  });
});

describe("a line id names one line of one order", () => {
  it("splits into its two halves, and nothing else does", () => {
    expect(lineParts(linePart(DOC, L1))).toEqual({ docNo: DOC, itemId: L1 });
    for (const bad of [DOC, `${DOC}${LINE_SEP}`, `${LINE_SEP}${L1}`, `${DOC}${LINE_SEP}${L1}${LINE_SEP}x`, ""]) expect(lineParts(bad), bad).toBe(null);
  });

  it("refuses a document number that holds the separator rather than splitting it wrongly", async () => {
    const h = harness();
    const out = await proposeLinePhoto(h.slot, { doc_no: `A${LINE_SEP}B`, line: 1, file_name: "f.png", mime: "image/png", base64: PNG });
    expect(out.isError).toBe(true);
    expect(out.text).toBe(`A sales order number cannot hold "${LINE_SEP}".`);
    expect(h.rows).toEqual([]);
  });
});

describe("what propose_line_photo refuses before anything is proposed", () => {
  it("a photo with no line named, no photo, or a photo that is not an image", async () => {
    const h = harness();
    expect((await ask(h, { line: 0, item_code: "" })).text).toMatch(/give line \(the line number on the order\) or item_code/);
    expect((await ask(h, { line: 1, base64: "" })).text).toMatch(/Give the photo's content as base64/);
    expect((await ask(h, { line: 1, file_name: "doc.pdf", mime: "application/pdf", base64: PDF })).isError).toBe(true);
    expect((await ask(h, { line: 1, file_name: "front.png", mime: "image/png", base64: EXE })).isError).toBe(true);
    expect(h.rows).toEqual([]);
    expect(h.writes).toEqual([]);
    expect(h.reads).toEqual([]);
  });

  it("the place itself takes an image only, whatever asked it to", async () => {
    const h = harness();
    registerLinePhotoTarget();
    const out = await proposeUpload(h.deps, { target: SO_LINE_PHOTO.key, id: linePart(DOC, L1), company: "HOUZS", file: { fileName: "doc.pdf", mime: "application/pdf", b64: PDF } });
    expect(out.isError).toBe(true);
    expect(h.rows).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it("reads the order as the person before it proposes anything", async () => {
    const h = harness({ status: 403 });
    const out = await ask(h, { line: 1 });
    expect(out.isError).toBe(true);
    expect(h.reads).toEqual([`/api/scm/mfg-sales-orders/${DOC}`]);
    expect(h.rows).toEqual([]);
  });
});

describe("the card the person sees", () => {
  it("names the line, counts the photos, and says the photo itself is on the card", async () => {
    const h = harness();
    const out = await ask(h, { line: 1 });
    expect(out.isError, out.text).toBe(false);
    const row = h.rows[0] as PendingAction;
    const card = String(row.payload.summary);
    expect(card).toContain(`Add a photo to line 1 ZZTEST-SOFA (3 seater) of sales order ${DOC}`);
    expect(card).toContain("It has 1 photo now, so it would have 2.");
    expect(card).toContain("Look at the photo on this card before you approve it: it is the photo that goes in.");
    expect(card).toContain("Nothing already there is replaced or removed.");
    /* The handler calls so-photo-po-carry.ts, so the card says so: owner 2026-12-24. */
    expect(card).toContain(PO_CARRY_LINE);
    expect(row.payload.tier).toBe("high");
    expect(row.payload.path).toBe(`/api/scm/mfg-sales-orders/${DOC}/items/${L1}/photos`);
    expect(row.payload.beforePath).toBe(`/api/scm/mfg-sales-orders/${DOC}`);
  });

  it("carries the photo's facts to the approval page, so the page can show it", async () => {
    const h = harness();
    await ask(h, { line: 2 });
    const row = h.rows[0] as PendingAction;
    const view = approvalView({ id: "mcpx_1", kind: "route", payload_json: JSON.stringify(row.payload), summary: row.summary, created_at: new Date(0).toISOString(), expires_at: new Date(Date.now() + 9e8).toISOString(), outcome: AWAITING_APPROVAL }, Date.now(), []);
    expect(view).not.toBe(null);
    expect(view?.file).toEqual({ name: "front.png", mime: "image/png", bytes: Math.floor((PNG.length * 3) / 4), image: true });
    expect(JSON.stringify(view)).not.toContain(PNG);
  });

  it("says nothing about a file on a card that carries none", () => {
    const view = approvalView({ id: "x", kind: "route", payload_json: JSON.stringify({ tier: "high", summary: "Plain change", method: "PATCH", path: "/api/assr/1", body: {} }), summary: "s", created_at: new Date(0).toISOString(), expires_at: new Date(Date.now() + 9e8).toISOString(), outcome: AWAITING_APPROVAL }, Date.now(), []);
    expect(view?.file).toBe(undefined);
  });
});

describe("the photo reaches the ERP only on the person's Approve", () => {
  it("goes nowhere without it, and goes as multipart with it", async () => {
    const h = harness();
    await ask(h, { line: 2 });
    const row = h.rows[0] as PendingAction;
    const no = await confirmUpload(h.deps, row, "zztest-client", false);
    expect(no.isError).toBe(true);
    expect(no.text).toMatch(/runs only from your Approve click on the approval list in the ERP/);
    expect(h.writes).toEqual([]);
    const yes = await confirmUpload(h.deps, row, "zztest-client", true);
    expect(yes.isError, yes.text).toBe(false);
    expect(h.writes.map((x) => `${x.method} ${x.path}`)).toEqual([
      `PATCH /api/scm/mfg-sales-orders/${DOC}`,
      `POST /api/scm/mfg-sales-orders/${DOC}/items/${L2}/photos`,
      `PATCH /api/scm/mfg-sales-orders/${DOC}`,
    ]);
    expect((h.writes[0] as { body: Obj }).body).toMatchObject({ version: 7, reserveLineWrites: true });
    /* 8, not 7: a reserve bumps the order's version, and the route checks the version before it will release the
       lock, so giving back the version that was READ leaves the order locked (owner 2026-12-24). */
    expect((h.writes[2] as { body: Obj }).body).toMatchObject({ version: 8, completeLineWrites: true });
    expect((h.writes[1] as { lease: string | null }).lease).toBe((h.writes[0] as { body: { lineWriteLeaseToken: string } }).body.lineWriteLeaseToken);
    const w = h.writes[1] as { method: string; path: string; upload: { target: { key: string }; file: { b64: string; mime: string } } };
    expect(w.method).toBe("POST");
    expect(w.path).toBe(`/api/scm/mfg-sales-orders/${DOC}/items/${L2}/photos`);
    expect(w.upload.target.key).toBe(SO_LINE_PHOTO.key);
    expect(w.upload.file.b64).toBe(PNG);
    expect(w.upload.file.mime).toBe("image/png");
  });

  it("re-reads the order as the person at Approve, and refuses if it is no longer theirs", async () => {
    const h = harness();
    await ask(h, { line: 2 });
    const row = h.rows[0] as PendingAction;
    h.reads.length = 0;
    const gone = { ...h.deps, read: async () => ({ ok: false, status: 404, message: "no", note: "" }) } as unknown as RouteWriteDeps;
    const out = await confirmUpload(gone, row, "zztest-client", true);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/the record could not be read as you any more/);
    expect(h.writes).toEqual([]);
  });

  it("refuses a row whose stored path was edited away from its line", async () => {
    const h = harness();
    await ask(h, { line: 2 });
    const row = h.rows[0] as PendingAction;
    const moved = { ...row, payload: { ...row.payload, path: `/api/scm/mfg-sales-orders/${DOC}/items/SOMEONE-ELSE/photos` } };
    const out = await confirmUpload(h.deps, moved, "zztest-client", true);
    expect(out.isError).toBe(true);
    expect(out.text).toBe("That attachment cannot be done through the AI.");
    expect(h.writes).toEqual([]);
  });

  it("refuses a row whose stored bytes were swapped for something that is not an image", async () => {
    const h = harness();
    await ask(h, { line: 2 });
    const row = h.rows[0] as PendingAction;
    const swapped = { ...row, payload: { ...row.payload, upload: { ...(row.payload.upload as Obj), b64: EXE } } };
    const out = await confirmUpload(h.deps, swapped, "zztest-client", true);
    expect(out.isError).toBe(true);
    expect(h.writes).toEqual([]);
  });
});

describe("serving the photo back to the person before they approve it", () => {
  it("is served as what the content is, never as the type the card stored", () => {
    const got = servableFile(PNG, "front.png");
    expect("problem" in got).toBe(false);
    if ("problem" in got) return;
    expect(got.mime).toBe("image/png");
    expect(got.name).toBe("front.png");
    expect([...got.bytes]).toEqual([...atob(PNG)].map((ch) => ch.charCodeAt(0)));
    /* A card whose stored type says image but whose bytes are a page must not come back as that page: owner 2026-12-24. */
    expect(servableFile(btoa("<html>hi</html>"), "front.png")).toEqual({ problem: "That file is not a kind the ERP shows.", status: 415 });
    expect(servableFile(EXE, "front.png")).toEqual({ problem: "That file is not a kind the ERP shows.", status: 415 });
    expect(servableFile("", "front.png")).toEqual({ problem: "That file is not a kind the ERP shows.", status: 415 });
  });

  it("renames a file whose name would travel badly in a header", () => {
    const got = servableFile(PNG, 'a"b/../c.png');
    expect("problem" in got).toBe(false);
    if ("problem" in got) return;
    expect(got.name).not.toMatch(/["/\\]/);
  });

  it("finds the file on the person's own row only, and takes no decision", async () => {
    const rows = [{ id: "mcpx_1", user_id: 9, kind: "route", payload_json: JSON.stringify({ upload: { fileName: "front.png", mime: "image/png", b64: PNG } }) }];
    const db = fakeDb(rows);
    expect(await pendingFileRow(db as unknown as Parameters<typeof pendingFileRow>[0], "mcpx_1", 9)).toEqual({ fileName: "front.png", mime: "image/png", b64: PNG });
    expect(await pendingFileRow(db as unknown as Parameters<typeof pendingFileRow>[0], "mcpx_1", 7)).toBe(null);
    expect(await pendingFileRow(db as unknown as Parameters<typeof pendingFileRow>[0], "nope", 9)).toBe(null);
    expect(db.ran.every((q) => /^SELECT/.test(q))).toBe(true);
  });

  it("says there is no file for a card that carries none, and for payload that will not parse", async () => {
    expect(await pendingFileRow(fakeDb([{ id: "a", user_id: 9, kind: "route", payload_json: JSON.stringify({ method: "PATCH" }) }]) as unknown as Parameters<typeof pendingFileRow>[0], "a", 9)).toBe(null);
    expect(await pendingFileRow(fakeDb([{ id: "a", user_id: 9, kind: "route", payload_json: "{oops" }]) as unknown as Parameters<typeof pendingFileRow>[0], "a", 9)).toBe(null);
  });
});

describe("the order's edit lock, which these routes demand of every writer", () => {
  it("is taken, carried on the write, and given back", async () => {
    const h = harness();
    await ask(h, { line: 2 });
    const out = await confirmUpload(h.deps, h.rows[0] as PendingAction, "zztest-client", true);
    expect(out.isError, out.text).toBe(false);
    const lock = (h.writes[0] as { body: { lineWriteLeaseToken: string } }).body.lineWriteLeaseToken;
    expect(lock).toMatch(/^so-lease-ai-/);
    expect((h.writes[1] as { lease: string | null }).lease).toBe(lock);
    expect((h.writes[2] as { body: { lineWriteLeaseToken: string } }).body.lineWriteLeaseToken).toBe(lock);
  });

  it("is given back even when the photo itself is refused, so nobody is locked out by a failure", async () => {
    const h = harness({ failPost: true });
    await ask(h, { line: 2 });
    const out = await confirmUpload(h.deps, h.rows[0] as PendingAction, "zztest-client", true);
    expect(out.isError).toBe(true);
    expect(h.writes.map((x) => x.method)).toEqual(["PATCH", "POST", "PATCH"]);
    expect((h.writes[2] as { body: Obj }).body).toMatchObject({ completeLineWrites: true });
  });

  it("is not taken from a colleague who has the order open: nothing is written and the person is told", async () => {
    const h = harness({ heldBy: "someone-else" });
    await ask(h, { line: 2 });
    const out = await confirmUpload(h.deps, h.rows[0] as PendingAction, "zztest-client", true);
    expect(out.isError).toBe(true);
    expect(out.text).toContain(LEASE_HELD);
    expect(h.writes.filter((w) => w.method === "POST")).toEqual([]);
  });

  it("reads the version where the order route really puts it, under salesOrder", async () => {
    expect(soVersionOf(ORDER)).toBe(7);
    expect(soVersionOf({ items: [], pwpCodes: [] })).toBe(null);
    const h = harness({ order: { items: (ORDER as { items: unknown[] }).items, pwpCodes: [] } });
    await ask(h, { line: 2 });
    const out = await confirmUpload(h.deps, h.rows[0] as PendingAction, "zztest-client", true);
    expect(out.isError).toBe(true);
    expect(h.writes).toEqual([]);
  });

  it("is given back when the write throws, not only when it answers badly", async () => {
    const h = harness({ throwOnPost: true });
    await ask(h, { line: 2 });
    const out = await confirmUpload(h.deps, h.rows[0] as PendingAction, "zztest-client", true);
    expect(out).toMatchObject({ isError: true, text: OUTCOME_UNKNOWN });
    const last = h.writes[h.writes.length - 1] as { body: Obj };
    expect(last.body).toMatchObject({ completeLineWrites: true });
    expect(h.held()).toBe(null);
  });

  it("says the photo is in when the lock would not come back, instead of calling it a failure", async () => {
    const h = harness({ releaseFails: true });
    await ask(h, { line: 2 });
    const out = await confirmUpload(h.deps, h.rows[0] as PendingAction, "zztest-client", true);
    expect(out.isError).toBe(false);
    expect(out.text).toContain("The order stays locked for up to a minute");
    expect(out.text).toContain("stays locked");
  });

  it("is refused when the order is on a version the reserve does not accept", async () => {
    const h = harness({ order: { ...ORDER, salesOrder: { doc_no: DOC, version: 99 } } });
    await ask(h, { line: 2 });
    const out = await confirmUpload(h.deps, h.rows[0] as PendingAction, "zztest-client", true);
    expect(out.isError).toBe(true);
    expect(out.text).toContain(LEASE_MOVED);
    expect(out.text).not.toContain(LEASE_HELD);
    expect(h.writes.filter((w) => w.method === "POST")).toEqual([]);
  });

  it("the card tells the person this can happen, in words, before they approve", () => {
    expect(LOCK_LINE).toMatch(/nothing is written and the card says so/);
  });
});

describe("the lock on the wire", () => {
  /* The fake write above is handed the token as an argument, so it would say yes to a request that never sent
     the header. This is the one place that says what actually goes out (owner 2026-12-24). */
  it("goes out under the exact name the sales-order routes read", () => {
    const h = innerWriteHeaders({ actionId: "mcpx_1", lease: "so-lease-ai-7", contentType: "application/json" });
    expect(h[SO_EDIT_LEASE_HEADER]).toBe("so-lease-ai-7");
    expect(SO_EDIT_LEASE_HEADER).toBe("X-SO-Edit-Lease");
  });

  it("is absent from a write that holds no lock, so no other route sees one", () => {
    expect(Object.keys(innerWriteHeaders({ actionId: "mcpx_1", lease: null, contentType: null }))).toEqual([MCP_ACTION_HEADER]);
  });
});
