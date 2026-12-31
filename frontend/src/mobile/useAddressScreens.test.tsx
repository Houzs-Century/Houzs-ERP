import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { useAddressScreens } from "./useAddressScreens";

type S = { t: string; path?: string };

function setup(restored: S | null = null) {
  return renderHook(() => {
    const location = useLocation();
    const navigate = useNavigate();
    const screens = useAddressScreens<S>({
      screenHere: () => ({ t: "page", path: location.pathname }),
      home: { t: "home" },
      onArrive: vi.fn(),
      restored,
    });
    return { ...screens, navigate, location };
  }, { wrapper: ({ children }: { children: ReactNode }) => createElement(MemoryRouter, { initialEntries: ["/a"] }, children) });
}

describe("useAddressScreens", () => {
  it("opens on the screen written down before a version reload", () => {
    const { result } = setup({ t: "detail" });
    expect(result.current.screen).toEqual({ t: "detail" });
  });

  it("opens the screen of a new address", () => {
    const { result } = setup();
    act(() => { void result.current.navigate("/b"); });
    expect(result.current.screen).toEqual({ t: "page", path: "/b" });
  });

  it("opens the computer page on request and returns to the screen left behind", () => {
    const { result } = setup();
    act(() => result.current.setScreen({ t: "list" }));
    act(() => result.current.openFullPage("/scm/purchase-orders"));
    expect(result.current.screen).toEqual({ t: "staff-page" });
    expect(result.current.location.pathname).toBe("/scm/purchase-orders");
    act(() => { void result.current.navigate(-1); });
    expect(result.current.screen).toEqual({ t: "list" });
  });

  it("stays on the computer page from one record to the next, and leaves it for another kind of page", () => {
    const { result } = setup();
    act(() => result.current.openFullPage("/assr/2"));
    act(() => { void result.current.navigate("/assr/3"); });
    expect(result.current.screen).toEqual({ t: "staff-page" });
    act(() => { void result.current.navigate("/projects/3"); });
    expect(result.current.screen).toEqual({ t: "page", path: "/projects/3" });
  });

  it("goes back to the page a record was opened from", () => {
    const { result } = setup();
    act(() => { void result.current.navigate("/assr/2"); });
    const opened = result.current.screen;
    expect(opened).toEqual({ t: "page", path: "/assr/2" });
    window.history.replaceState({ idx: 1 }, "");
    act(() => result.current.leave({ t: "home" }));
    expect(result.current.location.pathname).toBe("/a");
    expect(result.current.screen).toEqual({ t: "page", path: "/a" });
  });
});
