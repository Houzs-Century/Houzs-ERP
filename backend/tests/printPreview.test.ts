// ----------------------------------------------------------------------------
// The parked print preview: the viewer's Download icon and Ctrl+S re-fetch the
// iframe's URL outside the service worker, so the URL itself must answer a real
// PDF named after the document. Driven through the real routers over a fake R2.
// ----------------------------------------------------------------------------
import { describe, expect, test, beforeEach } from "vitest";
import {
  PRINT_PREVIEW_MAX_BYTES,
  PRINT_PREVIEW_TTL_MS,
  printPreviewUpload,
  publicPrintPreview,
  previewKindOf,
  sanitizePdfFilename,
  sanitizePreviewFilename,
  sweepExpiredPrintPreviews,
} from "../src/routes/printPreview";

type Stored = {
  bytes: Uint8Array;
  uploaded: Date;
  customMetadata: Record<string, string>;
  httpMetadata: { contentType?: string };
};
let store: Map<string, Stored>;

function fakeBucket() {
  return {
    async put(
      key: string,
      bytes: Uint8Array,
      opts: { customMetadata: Record<string, string>; httpMetadata: { contentType?: string } },
    ) {
      store.set(key, { bytes, uploaded: new Date(), customMetadata: opts.customMetadata, httpMetadata: opts.httpMetadata });
    },
    async get(key: string) {
      const o = store.get(key);
      if (!o) return null;
      return {
        body: new Blob([o.bytes]).stream(),
        size: o.bytes.byteLength,
        uploaded: o.uploaded,
        customMetadata: o.customMetadata,
        httpMetadata: o.httpMetadata,
      };
    },
    async list({ prefix }: { prefix: string }) {
      const objects = [...store.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([key, o]) => ({ key, uploaded: o.uploaded }));
      return { objects, truncated: false };
    },
    async delete(keys: string[]) {
      for (const k of keys) store.delete(k);
    },
  };
}

const env = () => ({ POD_BUCKET: fakeBucket() }) as never;
const PDF = new TextEncoder().encode("%PDF-1.7\n%fake\n");

async function upload(body: BodyInit, filename: string) {
  return printPreviewUpload.request(
    `/?filename=${encodeURIComponent(filename)}`,
    { method: "POST", body, headers: { "content-type": "application/pdf" } },
    env(),
  );
}

beforeEach(() => {
  store = new Map();
});

describe("print preview upload", () => {
  test("stores the PDF under a random id and returns a path ending in the document name", async () => {
    const res = await upload(PDF, "VNB9058-2026-11-24.pdf");
    expect(res.status).toBe(201);
    const { path } = (await res.json()) as { path: string };
    expect(path).toMatch(/^\/api\/public\/print-preview\/[0-9a-f]{32}\/VNB9058-2026-11-24\.pdf$/);
    expect(store.size).toBe(1);
  });

  test("two uploads of the same document get different ids", async () => {
    const a = ((await (await upload(PDF, "x.pdf")).json()) as { path: string }).path;
    const b = ((await (await upload(PDF, "x.pdf")).json()) as { path: string }).path;
    expect(a).not.toBe(b);
  });

  test("refuses bytes that are not a PDF", async () => {
    const res = await upload("<!doctype html><html></html>", "x.pdf");
    expect(res.status).toBe(400);
    expect(store.size).toBe(0);
  });

  test("refuses a PDF over the size cap", async () => {
    const big = new Uint8Array(PRINT_PREVIEW_MAX_BYTES + 1);
    big.set(PDF);
    const res = await upload(big, "big.pdf");
    expect(res.status).toBe(413);
    expect(store.size).toBe(0);
  });
});

describe("print preview serve", () => {
  async function parked(filename: string): Promise<string> {
    return ((await (await upload(PDF, filename)).json()) as { path: string }).path.replace("/api/public/print-preview", "");
  }

  test("answers application/pdf, inline, named, never cached", async () => {
    const path = await parked("TC-SO-2611-018.pdf");
    const res = await publicPrintPreview.request(path, {}, env());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe(
      `inline; filename="TC-SO-2611-018.pdf"; filename*=UTF-8''TC-SO-2611-018.pdf`,
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
  });

  test("the stored name wins over whatever the URL says", async () => {
    const path = await parked("TC-SO-2611-018.pdf");
    const res = await publicPrintPreview.request(path.replace(/[^/]+$/, "other.pdf"), {}, env());
    expect(res.headers.get("content-disposition")).toContain('filename="TC-SO-2611-018.pdf"');
  });

  test("an unknown or malformed id is 404", async () => {
    expect((await publicPrintPreview.request(`/${"0".repeat(32)}/x.pdf`, {}, env())).status).toBe(404);
    expect((await publicPrintPreview.request(`/..%2F..%2Fslips/x.pdf`, {}, env())).status).toBe(404);
  });

  test("a preview older than an hour is 404, and the sweep deletes it", async () => {
    const path = await parked("old.pdf");
    const fresh = await parked("fresh.pdf");
    const [key] = [...store.keys()];
    store.get(key)!.uploaded = new Date(Date.now() - PRINT_PREVIEW_TTL_MS - 1000);

    expect((await publicPrintPreview.request(path, {}, env())).status).toBe(404);
    expect((await publicPrintPreview.request(fresh, {}, env())).status).toBe(200);

    const r = await sweepExpiredPrintPreviews(fakeBucket() as never, Date.now());
    expect(r).toEqual({ scanned: 2, deleted: 1 });
    expect(store.has(key)).toBe(false);
    expect(store.size).toBe(1);
  });
});

describe("sanitizePdfFilename", () => {
  test.each([
    ["VNB9058-2026-11-24.pdf", "VNB9058-2026-11-24.pdf"],
    ["TC-SO-2611-018", "TC-SO-2611-018.pdf"],
    ["../../etc/passwd", "passwd.pdf"],
    ['a"b\r\nc.PDF', "abc.pdf"],
    ["", "document.pdf"],
    [null, "document.pdf"],
    ["...pdf", "document.pdf"],
    [".pdf", "document.pdf"],
  ])("%j -> %j", (raw, want) => {
    expect(sanitizePdfFilename(raw)).toBe(want);
  });

  test("a non-ASCII name keeps its UTF-8 form and gets an ASCII fallback", async () => {
    const res = await upload(PDF, "报价 Q1.pdf");
    const { path } = (await res.json()) as { path: string };
    const served = await publicPrintPreview.request(path.replace("/api/public/print-preview", ""), {}, env());
    expect(served.headers.get("content-disposition")).toBe(
      `inline; filename="__ Q1.pdf"; filename*=UTF-8''${encodeURIComponent("报价 Q1.pdf")}`,
    );
  });
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);

describe("an attachment image parks under its own name too", () => {
  test.each([
    [PNG, "delivery-photo.png", "image/png", "delivery-photo.png"],
    [JPEG, "IMG_2041.JPEG", "image/jpeg", "IMG_2041.jpeg"],
    [JPEG, "scan", "image/jpeg", "scan.jpg"],
    [WEBP, "slip.webp", "image/webp", "slip.webp"],
  ])("%#: %s served as %s named %s", async (bytes, name, mime, served) => {
    const res = await upload(bytes, name);
    expect(res.status).toBe(201);
    const { path } = (await res.json()) as { path: string };
    expect(path.endsWith(`/${encodeURIComponent(served)}`)).toBe(true);
    const got = await publicPrintPreview.request(path.replace("/api/public/print-preview", ""), {}, env());
    expect(got.headers.get("content-type")).toBe(mime);
    expect(got.headers.get("content-disposition")).toContain(`filename="${served}"`);
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("HTML and SVG never park, whatever they are called", async () => {
    expect((await upload("<svg xmlns='http://www.w3.org/2000/svg'/>", "logo.svg")).status).toBe(400);
    expect((await upload("<html><script>1</script></html>", "x.png")).status).toBe(400);
    expect(store.size).toBe(0);
  });

  test("the kind comes from the bytes, not the name", () => {
    expect(previewKindOf(PNG)?.mime).toBe("image/png");
    expect(previewKindOf(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x41, 0x56, 0x49, 0x20]))).toBeNull();
    expect(sanitizePreviewFilename("../a/b.webp", "webp")).toBe("b.webp");
  });
});
