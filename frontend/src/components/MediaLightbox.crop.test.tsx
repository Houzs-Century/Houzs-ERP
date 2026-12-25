import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../api/client", () => ({
  api: {
    fetchBlobUrl: vi.fn(() => Promise.resolve("blob:photo")),
    downloadFile: vi.fn(() => Promise.resolve()),
  },
}));

import { MediaLightbox } from "./MediaLightbox";

const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
const PHONE_UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36";

function setScreen(ua: string, width: number) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
  vi.stubGlobal("innerWidth", width);
}

function stubClipboard(write: () => Promise<void>) {
  vi.stubGlobal("ClipboardItem", class { constructor(public items: Record<string, unknown>) {} });
  Object.defineProperty(navigator, "clipboard", { value: { write }, configurable: true });
}

async function open(items = [{ r2_key: "so/1/slip.jpg", content_type: "image/jpeg", caption: "Slip" }]) {
  const onClose = vi.fn();
  render(<MediaLightbox items={items} index={0} onChange={() => {}} onClose={onClose} baseUrl="/api/files" />);
  await act(async () => {});
  return { onClose };
}

beforeEach(() => {
  setScreen(DESKTOP_UA, 1440);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("MediaLightbox Crop & copy", () => {
  it("shows Crop & copy for a photo on a computer", async () => {
    await open();
    expect(screen.getByRole("button", { name: /crop & copy/i })).toBeTruthy();
  });

  it("does not show it on a phone yet", async () => {
    setScreen(PHONE_UA, 390);
    await open();
    expect(screen.queryByRole("button", { name: /crop & copy/i })).toBeNull();
  });

  it("does not show it for a PDF", async () => {
    await open([{ r2_key: "so/1/quote.pdf", content_type: "application/pdf", caption: "Quote" }]);
    expect(screen.queryByRole("button", { name: /crop & copy/i })).toBeNull();
  });

  it("opens the crop step, and Escape leaves the crop step without closing the viewer", async () => {
    const { onClose } = await open();
    fireEvent.click(screen.getByRole("button", { name: /crop & copy/i }));
    expect(screen.getByText(/drag on the photo/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /copy selected part/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByText(/drag on the photo/i)).toBeNull();
    expect(screen.getByRole("button", { name: /crop & copy/i })).toBeTruthy();
  });

  it("copies the whole photo and tells the user how to paste it", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: () => {} } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => { done(new Blob(["x"], { type: "image/png" })); });
    const write = vi.fn(() => Promise.resolve());
    stubClipboard(write);
    await open();
    fireEvent.click(screen.getByRole("button", { name: /crop & copy/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /copy whole photo/i }));
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toContain("Press Ctrl+V");
    expect(screen.queryByText(/drag on the photo/i)).toBeNull();
  });

  it("shows the failure when the picture can be neither copied nor downloaded", async () => {
    stubClipboard(() => Promise.reject(new Error("denied")));
    await open();
    fireEvent.click(screen.getByRole("button", { name: /crop & copy/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /copy selected part/i }));
    });
    expect(screen.getByRole("status").textContent).toContain("Could not copy");
    expect(screen.getByText(/drag on the photo/i)).toBeTruthy();
  });

  it("dragging on the photo draws a new box", async () => {
    if (typeof window.PointerEvent === "undefined") {
      vi.stubGlobal("PointerEvent", class extends MouseEvent { pointerId = 1; });
    }
    await open();
    fireEvent.click(screen.getByRole("button", { name: /crop & copy/i }));
    const img = screen.getByRole("img");
    vi.spyOn(img, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    const area = screen.getByTestId("crop-area");
    fireEvent.pointerDown(area, { clientX: 2, clientY: 2, button: 0, pointerId: 1 });
    fireEvent.pointerMove(area, { clientX: 100, clientY: 50, pointerId: 1 });
    fireEvent.pointerUp(area, { pointerId: 1 });
    const box = screen.getByTestId("crop-box");
    expect(box.style.left).toBe("1%");
    expect(box.style.width).toBe("49%");
    expect(box.style.height).toBe("48%");
  });

  it("a drag that starts inside the current box draws a new box, it does not move the old one", async () => {
    if (typeof window.PointerEvent === "undefined") {
      vi.stubGlobal("PointerEvent", class extends MouseEvent { pointerId = 1; });
    }
    await open();
    fireEvent.click(screen.getByRole("button", { name: /crop & copy/i }));
    vi.spyOn(screen.getByRole("img"), "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    const area = screen.getByTestId("crop-area");
    fireEvent.pointerDown(area, { clientX: 60, clientY: 30, button: 0, pointerId: 1 });
    fireEvent.pointerMove(area, { clientX: 100, clientY: 50, pointerId: 1 });
    fireEvent.pointerUp(area, { pointerId: 1 });
    const box = screen.getByTestId("crop-box");
    expect(box.style.left).toBe("30%");
    expect(box.style.top).toBe("30%");
    expect(box.style.width).toBe("20%");
  });
});
