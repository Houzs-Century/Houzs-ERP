import { act, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { holdUnsavedWork } from "../lib/unsavedWork";
import { useIsMobile, useShellIsMobile } from "./useIsMobile";

const resize = (width: number) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  act(() => { window.dispatchEvent(new Event("resize")); });
};

const device = (width: number, touch: boolean) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: touch && query === "(pointer: coarse)" }));
};

const add = (html: string) => {
  const holder = document.createElement("div");
  holder.innerHTML = html;
  document.body.appendChild(holder);
  return holder;
};

const type = (el: HTMLInputElement, value: string) => {
  act(() => el.focus());
  fireEvent.input(el, { target: { value } });
};

const mount = async <T,>(hook: () => T) => {
  const rendered = renderHook(hook);
  await act(async () => { await vi.dynamicImportSettled(); });
  return rendered;
};

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("useShellIsMobile", () => {
  it("gives the phone app to a touch device that opened wide and was turned upright with nothing in progress", async () => {
    device(1280, true);
    const { result } = await mount(() => useShellIsMobile());
    expect(result.current).toBe(false);
    resize(800);
    expect(result.current).toBe(true);
  });

  it("gives the computer app to a touch device that opened upright and was turned sideways with nothing in progress", async () => {
    device(744, true);
    const { result } = await mount(() => useShellIsMobile());
    resize(1133);
    expect(result.current).toBe(false);
  });

  it("keeps the tree while a field holds typed text, and follows once it is emptied", async () => {
    device(744, true);
    const { result } = await mount(() => ({ shell: useShellIsMobile(), layout: useIsMobile() }));
    const input = add("<input />").querySelector("input")!;
    type(input, "Tan");
    act(() => input.blur());
    resize(1133);
    expect(result.current).toEqual({ shell: true, layout: false });

    type(input, "");
    expect(result.current.shell).toBe(true);
    await act(async () => input.blur());
    expect(result.current.shell).toBe(false);
  });

  it("keeps the computer tree while a form field was changed, until the form is gone", async () => {
    device(1376, true);
    const { result } = await mount(() => useShellIsMobile());
    const form = add('<input type="checkbox" />');
    fireEvent.click(form.querySelector("input")!);
    resize(507);
    expect(result.current).toBe(false);
    await act(async () => form.remove());
    expect(result.current).toBe(true);
  });

  it("is not held by a field that was only focused, nor by search text", async () => {
    device(744, true);
    const { result } = await mount(() => useShellIsMobile());
    const form = add('<input id="a" value="seeded" /><input id="b" type="search" />');
    act(() => form.querySelector<HTMLInputElement>("#a")!.focus());
    type(form.querySelector<HTMLInputElement>("#b")!, "sofa");
    resize(1133);
    expect(result.current).toBe(false);
  });

  it.each([
    '<div class="sheet-bd"></div>',
    '<div role="dialog"></div>',
    '<div role="alertdialog"></div>',
  ])("keeps the tree while %s is open, and follows once it closes", async (html) => {
    device(744, true);
    const { result } = await mount(() => useShellIsMobile());
    const sheet = add(html);
    resize(1133);
    expect(result.current).toBe(true);
    await act(async () => sheet.remove());
    expect(result.current).toBe(false);
  });

  it.each([
    '<div aria-hidden="true" role="dialog"></div>',
    '<aside role="dialog" class="translate-x-full"></aside>',
  ])("is not held by a drawer that stays mounted while closed: %s", async (html) => {
    device(744, true);
    const { result } = await mount(() => useShellIsMobile());
    add(html);
    resize(1133);
    expect(result.current).toBe(false);
  });

  it("keeps the tree while a screen declares unsaved work, such as a picked photo", async () => {
    device(744, true);
    const { result } = await mount(() => useShellIsMobile());
    const release = holdUnsavedWork();
    resize(1133);
    expect(result.current).toBe(true);
    await act(async () => release());
    expect(result.current).toBe(false);
  });

  it("leaves a mouse browser on the computer shell at any width", async () => {
    device(1440, false);
    const { result } = await mount(() => useShellIsMobile());
    resize(400);
    expect(result.current).toBe(false);
  });

  it("still follows the ?mobile=1 preview switch", async () => {
    device(1440, false);
    window.history.replaceState(null, "", "/?mobile=1");
    expect(renderHook(() => useShellIsMobile()).result.current).toBe(true);
  });
});
