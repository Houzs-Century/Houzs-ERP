import { afterEach, describe, expect, it, vi } from "vitest";
import {
  copyOrDownloadPng,
  cropFileName,
  isUsableRect,
  oppositeCorner,
  rectFromPoints,
  toPixelRect,
} from "./mediaCrop";

const PNG = () => Promise.resolve(new Blob(["x"], { type: "image/png" }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("crop box maths", () => {
  it("spans two points in any drag direction and stays inside the photo", () => {
    expect(rectFromPoints({ x: 0.8, y: 0.9 }, { x: 0.2, y: 0.3 })).toEqual({ x: 0.2, y: 0.3, w: 0.6000000000000001, h: 0.6000000000000001 });
    expect(rectFromPoints({ x: -0.5, y: 0.5 }, { x: 1.4, y: 0.5 })).toEqual({ x: 0, y: 0.5, w: 1, h: 0 });
  });

  it("dragging a corner keeps the opposite corner still", () => {
    const r = { x: 0.1, y: 0.2, w: 0.5, h: 0.4 };
    expect(oppositeCorner(r, "nw")).toEqual({ x: 0.6, y: 0.6000000000000001 });
    expect(oppositeCorner(r, "se")).toEqual({ x: 0.1, y: 0.2 });
  });

  it("a click without a drag is not a usable box", () => {
    expect(isUsableRect({ x: 0.5, y: 0.5, w: 0, h: 0 })).toBe(false);
    expect(isUsableRect({ x: 0.5, y: 0.5, w: 0.2, h: 0.1 })).toBe(true);
  });

  it("turns the box into whole pixels of the full-size photo", () => {
    expect(toPixelRect({ x: 0.1, y: 0.345, w: 0.8, h: 0.34 }, 900, 1200)).toEqual({ sx: 90, sy: 414, sw: 720, sh: 408 });
    expect(toPixelRect(null, 900, 1200)).toEqual({ sx: 0, sy: 0, sw: 900, sh: 1200 });
    expect(toPixelRect({ x: 0.999, y: 0.999, w: 0.5, h: 0.5 }, 100, 100)).toEqual({ sx: 99, sy: 99, sw: 1, sh: 1 });
  });

  it("names the downloaded part after the stored file", () => {
    expect(cropFileName("so-lines/123/slip.jpg")).toBe("slip-crop.png");
    expect(cropFileName("")).toBe("picture-crop.png");
  });
});

describe("copyOrDownloadPng", () => {
  const stubClipboard = (write: (items: unknown[]) => Promise<void>) => {
    vi.stubGlobal("ClipboardItem", class { constructor(public items: Record<string, unknown>) {} });
    vi.stubGlobal("navigator", { ...navigator, clipboard: { write } });
  };

  it("puts the picture on the clipboard as a PNG", async () => {
    const write = vi.fn((_items: unknown[]) => Promise.resolve());
    stubClipboard(write);
    expect(await copyOrDownloadPng(PNG(), "a-crop.png")).toBe("copied");
    expect(write).toHaveBeenCalledTimes(1);
    expect(Object.keys((write.mock.calls[0][0][0] as { items: object }).items)).toEqual(["image/png"]);
  });

  it("downloads the picture when the browser refuses to copy it", async () => {
    stubClipboard(() => Promise.reject(new Error("NotAllowedError")));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
    expect(await copyOrDownloadPng(PNG(), "a-crop.png")).toBe("downloaded");
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("reports failure when the picture could not be made at all", async () => {
    stubClipboard(() => Promise.reject(new Error("no")));
    expect(await copyOrDownloadPng(Promise.reject(new Error("tainted")), "a-crop.png")).toBe("failed");
  });

  it("does not say copied when the clipboard accepted a picture that was never made", async () => {
    stubClipboard(() => Promise.resolve());
    expect(await copyOrDownloadPng(Promise.reject(new Error("tainted")), "a-crop.png")).toBe("failed");
  });
});
