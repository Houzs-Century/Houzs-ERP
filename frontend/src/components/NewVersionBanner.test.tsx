import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MemoryRouter } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { useVersionCheck } = vi.hoisted(() => ({
  useVersionCheck: vi.fn(() => ({ updateReady: false })),
}));
vi.mock("../hooks/useVersionCheck", () => ({ useVersionCheck }));
vi.mock("../lib/errorReporter", () => ({ reportClientError: vi.fn() }));

const src = (p: string) => readFileSync(join(process.cwd(), "src", p), "utf8");

type LoadBar = () => Promise<typeof import("./VersionBar")>;

async function mount({ updateReady, loadBar }: { updateReady: boolean; loadBar?: LoadBar }) {
  vi.resetModules();
  useVersionCheck.mockReturnValue({ updateReady });
  const stale = await import("../lib/staleBuild");
  const { NewVersionBanner } = await import("./NewVersionBanner");
  const dispose = stale.installChunkFailureWatch();
  const tree = () => (
    <MemoryRouter>
      <NewVersionBanner loadBar={loadBar} />
    </MemoryRouter>
  );
  const view = render(tree());
  await act(async () => { await vi.dynamicImportSettled(); });
  const again = async () => {
    view.rerender(tree());
    await act(async () => { await vi.dynamicImportSettled(); });
  };
  return { dispose, again };
}

function dispatchPreloadError(message: string) {
  const event = new Event("vite:preloadError", { cancelable: true });
  (event as Event & { payload?: unknown }).payload = new Error(message);
  act(() => {
    window.dispatchEvent(event);
  });
}

const CHUNK_GONE =
  "Failed to fetch dynamically imported module: https://erp.houzscentury.com/assets3/purchase-order-pdf-AbC123.js";

describe("NewVersionBanner", () => {
  const disposers: Array<() => void> = [];
  afterEach(() => {
    while (disposers.length) disposers.pop()!();
    cleanup();
  });

  it("shows nothing when the build is current and nothing has failed", async () => {
    disposers.push((await mount({ updateReady: false })).dispose);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("asks for the bar again when it did not arrive the first time", async () => {
    let missed = 0;
    const loadBar: LoadBar = () => (missed++ === 0 ? Promise.reject(new Error("missing")) : import("./VersionBar"));
    const { dispose, again } = await mount({ updateReady: false, loadBar });
    disposers.push(dispose);
    useVersionCheck.mockReturnValue({ updateReady: true });
    await again();
    expect(await screen.findByText("Update ready")).toBeTruthy();
  });

  it.each(["./VersionBar", "../lib/newVersionMoments"])(
    "says so in a plain message with Refresh when %s cannot be fetched and a newer version is known",
    async (file) => {
      const barMissed = file === "./VersionBar";
      if (!barMissed) {
        vi.doMock(file, () => { throw new Error("missing"); });
        disposers.push(() => vi.doUnmock(file));
      }
      const loadBar: LoadBar | undefined = barMissed ? () => Promise.reject(new Error("missing")) : undefined;
      const { dispose, again } = await mount({ updateReady: false, loadBar });
      disposers.push(dispose);
      expect(screen.queryByRole("status")).toBeNull();
      useVersionCheck.mockReturnValue({ updateReady: true });
      await again();
      await vi.waitFor(() => expect(screen.getByRole("status").textContent).toBe("A newer version is ready.Refresh"));
      expect(screen.getByRole("status").hasAttribute("data-update-bar")).toBe(true);
    },
  );

  it("offers the upgrade when a poll finds a newer build", async () => {
    disposers.push((await mount({ updateReady: true })).dispose);
    expect(screen.getByText("Update ready")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Update now" })).toBeTruthy();
  });

  it("asks first when something is unsaved, and Later only hides it for half an hour", async () => {
    const confirm = vi.fn(async () => false);
    vi.doMock("../hooks/useDialog", () => ({ useDialogOptional: () => ({ confirm }) }));
    disposers.push((await mount({ updateReady: true })).dispose, () => vi.doUnmock("../hooks/useDialog"));
    const { holdUnsavedWork } = await import("../lib/unsavedWork");
    disposers.push(holdUnsavedWork());
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Update now" })); });
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));

    vi.useFakeTimers();
    disposers.push(() => vi.useRealTimers());
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByRole("status")).toBeNull();
    act(() => { vi.advanceTimersByTime(30 * 60_000); });
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("on a phone or tablet has one button, and keeps the close button only for a broken tab", async () => {
    vi.doMock("../mobile/useIsMobile", () => ({ isTouchDevice: () => true }));
    disposers.push((await mount({ updateReady: true })).dispose, () => vi.doUnmock("../mobile/useIsMobile"));
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Update now"]);
    dispatchPreloadError(CHUNK_GONE);
    expect(screen.getByRole("button", { name: "Refresh now" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Later" })).toBeTruthy();
  });

  it("goes above the bottom tabs when a phone screen gives it a place", async () => {
    disposers.push((await mount({ updateReady: true })).dispose);
    const { setUpdateBarSlot } = await import("../lib/updateBarSlot");
    const slot = document.body.appendChild(document.createElement("div"));
    disposers.push(() => { act(() => setUpdateBarSlot(null)); slot.remove(); });
    act(() => setUpdateBarSlot(slot));
    expect(slot.contains(screen.getByRole("status"))).toBe(true);
    act(() => setUpdateBarSlot(null));
    expect(slot.childElementCount).toBe(0);
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("shows a missing-file message that comes after Later was pressed", async () => {
    disposers.push((await mount({ updateReady: true })).dispose);
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByRole("status")).toBeNull();
    dispatchPreloadError(CHUNK_GONE);
    expect(screen.getByText(/This tab is on an older version/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("appears on a FAILED dynamic import even when no poll has noticed yet", async () => {
    disposers.push((await mount({ updateReady: false })).dispose);
    expect(screen.queryByRole("status")).toBeNull();

    dispatchPreloadError(CHUNK_GONE);

    expect(screen.getByText(/This tab is on an older version/)).toBeTruthy();
    expect(screen.getByText(/Refresh to finish that action/)).toBeTruthy();
  });

  it("can be dragged by mouse or touch, but the button still just refreshes", async () => {
    if (typeof window.PointerEvent === "undefined") {
      class JsdomPointerEvent extends MouseEvent {
        pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) {
          super(type, init);
          this.pointerId = init.pointerId ?? 0;
        }
      }
      vi.stubGlobal("PointerEvent", JsdomPointerEvent);
      disposers.push(() => vi.unstubAllGlobals());
    }
    disposers.push((await mount({ updateReady: true })).dispose);
    const pill = screen.getByRole("status").firstElementChild as HTMLElement;
    pill.getBoundingClientRect = () =>
      ({ left: 400, right: 700, top: 600, bottom: 640, width: 300, height: 40 }) as DOMRect;
    pill.setPointerCapture = vi.fn();

    fireEvent.pointerDown(pill, { clientX: 500, clientY: 620, pointerId: 1 });
    fireEvent.pointerMove(pill, { clientX: 450, clientY: 420, pointerId: 1 });
    fireEvent.pointerUp(pill, { clientX: 450, clientY: 420, pointerId: 1 });
    expect(pill.style.transform).toBe("translate(-50px,-200px)");

    fireEvent.pointerMove(pill, { clientX: 0, clientY: 0, pointerId: 1 });
    expect(pill.style.transform).toBe("translate(-50px,-200px)");

    fireEvent.pointerDown(screen.getByRole("button", { name: "Update now" }), {
      clientX: 0,
      clientY: 0,
      pointerId: 2,
    });
    fireEvent.pointerMove(pill, { clientX: 900, clientY: 900, pointerId: 2 });
    expect(pill.style.transform).toBe("translate(-50px,-200px)");
  });

  it("stays hidden when the failing module merely threw while evaluating", async () => {
    disposers.push((await mount({ updateReady: false })).dispose);
    dispatchPreloadError("Cannot read properties of undefined (reading 'jsPDF')");
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("NewVersionBanner is mounted where BOTH surfaces see it", () => {
  it("is mounted from main.tsx and not from the desktop-only App", () => {
    expect(src("main.tsx")).toContain("<NewVersionBanner />");
    expect(src("App.tsx")).not.toContain("<NewVersionBanner");
    expect(src("auth/AuthGate.tsx")).toContain("<MobileApp />");
  });
});

describe("the card covers neither the tabs nor a button", () => {
  afterEach(() => cleanup());

  it("is in the page flow below the computer width, and floats only from that width", async () => {
    const { dispose } = await mount({ updateReady: true });
    const bar = screen.getByRole("status");
    expect(bar.hasAttribute("data-update-bar")).toBe(true);
    expect(bar.className).toBe("");
    const css = src("index.css");
    const rule = css.match(/\[data-update-bar\] \{([^}]*)\}/)![1];
    expect(rule).not.toMatch(/\bfixed\b/);
    expect(rule).toContain("order-last");
    expect(rule).toContain("env(safe-area-inset-bottom)");
    expect(css).toMatch(/@media \(min-width: 1024px\) \{\s*\[data-update-bar\] \{[^}]*\bfixed\b/);
    dispose();
  });

  it("takes its own room above the phone shell's tabs, and beside the app on other screens", () => {
    expect(src("main.tsx")).toMatch(/<div data-app-frame[^>]*>\s*<AuthGate>/);
    expect(src("mobile/MobileApp.tsx")).toMatch(/<div ref=\{setUpdateBarSlot\} \/>\s*<div className="navwrap">/);
    const css = src("index.css");
    expect(css).toContain("@media screen and (max-width: 1023.98px)");
    expect(css).toContain("#root:has(> [data-update-bar]) > [data-app-frame]");
    expect(css).toMatch(/\.hz-m \[data-update-bar\] \{[^}]*env\(safe-area-inset-bottom\) \+ 98px/);
    expect(src("mobile/useIsMobile.ts")).toContain("breakpoint = 1024");
    expect(readFileSync(join(process.cwd(), "tailwind.config.js"), "utf8")).not.toMatch(/\bscreens\b/);
  });
});
