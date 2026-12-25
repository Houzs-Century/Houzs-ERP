import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openLoadedTab, POPUP_BLOCKED_MESSAGE } from "./openLoadedTab";
import * as namedPreview from "./namedPreview";

function fakeTab() {
  return { opener: {} as unknown, location: { href: "" }, close: vi.fn() };
}

describe("openLoadedTab", () => {
  afterEach(() => vi.restoreAllMocks());

  it("opens the tab before the file has loaded, then points it at the file", async () => {
    const tab = fakeTab();
    const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    let resolve!: (u: string) => void;
    const done = openLoadedTab(() => new Promise<string>((r) => { resolve = r; }), null, null);
    expect(open).toHaveBeenCalledWith("", "_blank");
    expect(tab.location.href).toBe("");
    resolve("blob:x");
    await done;
    expect(tab.location.href).toBe("blob:x");
    expect(tab.opener).toBeNull();
  });

  it("closes the empty tab and rethrows when the file fails to load", async () => {
    const tab = fakeTab();
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    await expect(openLoadedTab(() => Promise.reject(new Error("404")), null, null)).rejects.toThrow("404");
    expect(tab.close).toHaveBeenCalled();
  });

  it("says the popup was blocked instead of doing nothing", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    const load = vi.fn(async () => "blob:x");
    await expect(openLoadedTab(load, null, null)).rejects.toThrow(POPUP_BLOCKED_MESSAGE);
    expect(load).not.toHaveBeenCalled();
  });
});

describe("openLoadedTab with a file name", () => {
  afterEach(() => vi.restoreAllMocks());

  function withBlob(blob: Blob) {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ blob: async () => blob } as Response);
  }

  it("shows a PDF from the parked URL that ends in its name", async () => {
    const tab = fakeTab();
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    withBlob(new Blob(["%PDF-1.7"], { type: "application/pdf" }));
    const park = vi.spyOn(namedPreview, "parkNamedPreview").mockResolvedValue("/api/public/print-preview/ab/GRN-2612-004.pdf");
    await openLoadedTab(async () => "blob:x", null, "GRN-2612-004.pdf");
    expect(park).toHaveBeenCalledWith(expect.any(Blob), "GRN-2612-004.pdf");
    expect(tab.location.href).toBe("/api/public/print-preview/ab/GRN-2612-004.pdf");
  });

  it("falls back to the blob when parking fails", async () => {
    const tab = fakeTab();
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    withBlob(new Blob(["x"], { type: "image/png" }));
    vi.spyOn(namedPreview, "parkNamedPreview").mockResolvedValue(null);
    await openLoadedTab(async () => "blob:x", null, "photo.png");
    expect(tab.location.href).toBe("blob:x");
  });

  it("downloads a file a tab cannot show under its name and closes the tab", async () => {
    const tab = fakeTab();
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    withBlob(new Blob(["PK"], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const park = vi.spyOn(namedPreview, "parkNamedPreview");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe("Quote Q1.xlsx");
    });
    await openLoadedTab(async () => "blob:x", null, "Quote Q1.xlsx");
    expect(park).not.toHaveBeenCalled();
    expect(click).toHaveBeenCalledTimes(1);
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.href).toBe("");
  });

  it("leaves a non-blob URL alone", async () => {
    const tab = fakeTab();
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    const f = vi.spyOn(globalThis, "fetch");
    await openLoadedTab(async () => "https://files.example/x.pdf", null, "x.pdf");
    expect(f).not.toHaveBeenCalled();
    expect(tab.location.href).toBe("https://files.example/x.pdf");
  });
});

const SYNC_WINDOW_OPEN_FILES = new Set([
  "components/TopNavbar.tsx",
  "lib/openLoadedTab.ts",
  "mobile/RecordedPayments.tsx",
  "pages/ServiceCases.tsx",
  "pages/pos-admin/PosReportTab.tsx",
  "pages/pos-admin/labelPrint.ts",
  "vendor/scm/lib/pdf-common.ts",
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

describe("no window.open after an await", () => {
  it("only the known synchronous call sites call window.open", () => {
    const src = join(__dirname, "..");
    const offenders = sourceFiles(src)
      .filter((f) => /window\.open\(/.test(readFileSync(f, "utf8").replace(/\/\/.*|\/\*[\s\S]*?\*\//g, "")))
      .map((f) => relative(src, f).split(sep).join("/"))
      .filter((f) => !SYNC_WINDOW_OPEN_FILES.has(f));
    expect(offenders).toEqual([]);
  });
});
