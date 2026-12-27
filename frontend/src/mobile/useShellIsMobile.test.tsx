import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useIsMobile, useShellIsMobile } from "./useIsMobile";

const resize = (width: number) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  act(() => { window.dispatchEvent(new Event("resize")); });
};

const device = (width: number, touch: boolean) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: touch && query === "(pointer: coarse)" }));
};

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("useShellIsMobile", () => {
  it("keeps the phone shell while a touch device is unfolded or rotated wide and back", () => {
    device(744, true);
    const { result } = renderHook(() => ({ shell: useShellIsMobile(), layout: useIsMobile() }));
    expect(result.current).toEqual({ shell: true, layout: true });
    resize(1133);
    expect(result.current).toEqual({ shell: true, layout: false });
    resize(744);
    expect(result.current).toEqual({ shell: true, layout: true });
  });

  it("keeps the computer shell when a touch device that opened wide is narrowed", () => {
    device(1376, true);
    const { result } = renderHook(() => useShellIsMobile());
    resize(507);
    expect(result.current).toBe(false);
  });

  it("decides again on the next page load", () => {
    device(744, true);
    renderHook(() => useShellIsMobile()).unmount();
    device(1133, true);
    expect(renderHook(() => useShellIsMobile()).result.current).toBe(false);
  });

  it("leaves a mouse browser on the computer shell at any width", () => {
    device(1440, false);
    const { result } = renderHook(() => useShellIsMobile());
    resize(400);
    expect(result.current).toBe(false);
  });

  it("still follows the ?mobile=1 preview switch", () => {
    device(1440, false);
    window.history.replaceState(null, "", "/?mobile=1");
    expect(renderHook(() => useShellIsMobile()).result.current).toBe(true);
  });
});
