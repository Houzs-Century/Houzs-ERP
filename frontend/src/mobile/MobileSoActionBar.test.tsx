import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { doDraft, view } = vi.hoisted(() => ({ doDraft: { offered: true, pending: false, run: vi.fn(async () => {}) }, view: { phone: true } }));
vi.mock("../hooks/useSmallViewport", () => ({ useSmallViewport: () => view.phone }));
vi.mock("./MobileSoDoDraftButton", () => ({ useSoDoDraftAction: () => doDraft }));

import { MobileSoActionBar, MobileSoDraftActionBar, MobileSoDraftHint, TAB_TAP_WIDTH } from "./MobileSoActionBar";

afterEach(cleanup);
beforeEach(() => { view.phone = true; doDraft.offered = true; doDraft.pending = false; doDraft.run.mockClear(); });

const SO = { doc_no: "HC-SO-2612-020", status: "CONFIRMED", on_hold: null, has_undelivered: true };

function setup(over: Partial<Parameters<typeof MobileSoActionBar>[0]> = {}) {
  const h = { onEdit: vi.fn(), onAddLine: vi.fn(), onCopy: vi.fn(), onRequestCancel: vi.fn() };
  render(<MobileSoActionBar docNo="HC-SO-2612-020" busy={false} editLocked={false} addLineLocked={false} doDraftSo={SO} onDoDraftCreated={null} {...h} {...over} />);
  return h;
}

describe("MobileSoActionBar", () => {
  it("shows one row: Edit and More, with every other action hidden until More is tapped", () => {
    setup();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Edit", "More"]);
    expect(screen.queryByText("Request cancel")).toBeNull();
  });

  it("runs Edit in one tap", async () => {
    const h = setup();
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(h.onEdit).toHaveBeenCalledTimes(1);
  });

  it("lists Add line, Convert to DO Draft, Copy as new and Request cancel behind More, cancel last", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    const rows = within(screen.getByRole("dialog", { name: "More actions" })).getAllByRole("button").slice(1);
    expect(rows.map((r) => r.textContent.replace(/(Add an item|Start a|New order|Ask the).*/, ""))).toEqual(["Add line", "Convert to DO Draft", "Copy as new", "Request cancel"]);
  });

  it("closes the sheet and runs the tapped action", async () => {
    const h = setup();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("button", { name: /Request cancel/ }));
    expect(h.onRequestCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("button", { name: /Convert to DO Draft/ }));
    expect(doDraft.run).toHaveBeenCalledTimes(1);
  });

  it("keeps the lock rules: Edit and Add line disabled, cancel absent with the Items locked note", async () => {
    const h = setup({ editLocked: true, addLineLocked: true, onRequestCancel: null });
    expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: /Add line/ })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Request cancel/ })).toBeNull();
    expect(screen.getByText("Items locked")).toBeTruthy();
    expect(h.onAddLine).not.toHaveBeenCalled();
  });

  it("drops More when nothing sits behind it", () => {
    doDraft.offered = false;
    setup({ onAddLine: null, onCopy: null, onRequestCancel: null });
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Edit"]);
  });
});

function setupDraft(over: Partial<Parameters<typeof MobileSoDraftActionBar>[0]> = {}) {
  const h = { onEdit: vi.fn(), onCreate: vi.fn(), onAddLine: vi.fn(), onDiscard: vi.fn() };
  render(<MobileSoDraftActionBar docNo="HC-SO-2612-031" busy={false} locked={false} {...h} {...over} />);
  return h;
}

describe("MobileSoDraftActionBar", () => {
  it("shows one row: Edit Draft, Create SO and More, with Discard draft hidden until More is tapped", () => {
    setupDraft();
    expect(screen.getAllByRole("button").map((b) => b.textContent || b.getAttribute("aria-label"))).toEqual(["Edit Draft", "Create SO", "More"]);
    expect(screen.queryByText("Discard draft")).toBeNull();
  });

  it("gives Edit Draft and Create SO the same share of the row", () => {
    setupDraft();
    expect(screen.getByRole("button", { name: "Create SO" }).style.flex).toBe(screen.getByRole("button", { name: "Edit Draft" }).style.flex);
  });

  it("runs Edit Draft and Create SO in one tap each", async () => {
    const h = setupDraft();
    await userEvent.click(screen.getByRole("button", { name: "Edit Draft" }));
    await userEvent.click(screen.getByRole("button", { name: "Create SO" }));
    expect(h.onEdit).toHaveBeenCalledTimes(1);
    expect(h.onCreate).toHaveBeenCalledTimes(1);
  });

  it("puts Add line and Discard draft behind More and runs the tapped one", async () => {
    const h = setupDraft();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(within(screen.getByRole("dialog", { name: "More actions" })).getAllByRole("button").slice(1).map((r) => r.textContent.replace(/(Add an item|Delete this).*/, ""))).toEqual(["Add line", "Discard draft"]);
    await userEvent.click(screen.getByRole("button", { name: /Discard draft/ }));
    expect(h.onDiscard).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the migrated lock: Edit Draft, Create SO and Add line disabled, Discard draft still allowed", async () => {
    setupDraft({ locked: true });
    expect(screen.getByRole("button", { name: "Edit Draft" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Create SO" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: /Add line/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Discard draft/ })).toBeEnabled();
  });
});

describe("tablet width", () => {
  beforeEach(() => { view.phone = false; });

  it("shows every submitted-SO action as a tab in one row, the red Request cancel on the left, with no More", async () => {
    const h = setup();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Request cancel", "Edit", "Add line", "Convert to DO Draft", "Copy as new"]);
    await userEvent.click(screen.getByRole("button", { name: "Copy as new" }));
    await userEvent.click(screen.getByRole("button", { name: "Convert to DO Draft" }));
    expect(h.onCopy).toHaveBeenCalledTimes(1);
    expect(doDraft.run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the submitted lock rules on the tabs", () => {
    setup({ editLocked: true, addLineLocked: true, onRequestCancel: null });
    expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add line" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Request cancel" })).toBeNull();
  });

  it("shows the four draft actions as tabs: Discard draft first, Create Sales Order last", async () => {
    const h = setupDraft();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Discard draft", "Edit Draft", "Add line", "Create Sales Order"]);
    await userEvent.click(screen.getByRole("button", { name: "Create Sales Order" }));
    await userEvent.click(screen.getByRole("button", { name: "Add line" }));
    expect(h.onCreate).toHaveBeenCalledTimes(1);
    expect(h.onAddLine).toHaveBeenCalledTimes(1);
  });

  it("keeps the migrated lock on the draft tabs, Discard draft still allowed", () => {
    setupDraft({ locked: true });
    expect(screen.getByRole("button", { name: "Edit Draft" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Create Sales Order" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add line" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Discard draft" })).toBeEnabled();
  });
});

describe("tablet tab tap areas", () => {
  it("caps each plain tab so the space between two tabs is not tappable, and a tap there runs nothing", async () => {
    view.phone = false;
    const h = setupDraft();
    for (const name of ["Discard draft", "Edit Draft", "Add line"]) expect(screen.getByRole("button", { name }).style.maxWidth).toBe(TAB_TAP_WIDTH + "px");
    const slot = screen.getByRole("button", { name: "Discard draft" }).parentElement;
    expect(slot?.hasAttribute("data-tab-slot")).toBe(true);
    if (slot) await userEvent.click(slot);
    expect(h.onDiscard).not.toHaveBeenCalled();
    expect(h.onEdit).not.toHaveBeenCalled();
  });
});

describe("More sheet motion", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  function motion(reduced: boolean, animationName: string) {
    vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const style = real(el, pseudo);
      return el instanceof HTMLElement && el.getAttribute("role") === "dialog" ? new Proxy(style, { get: (t, k) => (k === "animationName" ? animationName : Reflect.get(t, k)) }) : style;
    });
  }

  it("slides out before it leaves when motion is allowed, and runs the tapped action at once", async () => {
    motion(false, "hzSheetUp");
    const h = setupDraft();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: /Add line/ }));
    expect(h.onAddLine).toHaveBeenCalledTimes(1);
    const sheet = screen.getByRole("dialog", { name: "More actions" });
    expect(sheet.parentElement?.className).toContain("closing");
    fireEvent.animationEnd(sheet);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("still leaves, and More opens again, when the browser cancels the slide-out", async () => {
    motion(false, "hzSheetUp");
    setupDraft();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent(screen.getByRole("dialog", { name: "More actions" }), new Event("animationcancel", { bubbles: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("dialog", { name: "More actions" })).toBeTruthy();
  });

  it("leaves at once when something has switched the animation off", async () => {
    motion(false, "none");
    setupDraft();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("leaves at once for someone who asked for reduced motion", async () => {
    motion(true, "hzSheetUp");
    setupDraft();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("MobileSoDraftHint", () => {
  it("names the confirm button the way the bar labels it at that width", () => {
    render(<MobileSoDraftHint />);
    expect(screen.getByText(/tap Create SO to confirm/)).toBeTruthy();
    cleanup();
    view.phone = false;
    render(<MobileSoDraftHint />);
    expect(screen.getByText(/tap Create Sales Order to confirm/)).toBeTruthy();
  });
});
