import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { doDraft } = vi.hoisted(() => ({ doDraft: { offered: true, pending: false, run: vi.fn(async () => {}) } }));
vi.mock("./MobileSoDoDraftButton", () => ({ useSoDoDraftAction: () => doDraft }));

import { MobileSoActionBar, MobileSoDraftActionBar } from "./MobileSoActionBar";

afterEach(cleanup);
beforeEach(() => { doDraft.offered = true; doDraft.pending = false; doDraft.run.mockClear(); });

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
  it("shows one row: Edit Draft, Create Sales Order and More, with Discard draft hidden until More is tapped", () => {
    setupDraft();
    expect(screen.getAllByRole("button").map((b) => b.textContent || b.getAttribute("aria-label"))).toEqual(["Edit Draft", "Create Sales Order", "More"]);
    expect(screen.queryByText("Discard draft")).toBeNull();
  });

  it("runs Edit Draft and Create Sales Order in one tap each", async () => {
    const h = setupDraft();
    await userEvent.click(screen.getByRole("button", { name: "Edit Draft" }));
    await userEvent.click(screen.getByRole("button", { name: "Create Sales Order" }));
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

  it("keeps the migrated lock: Edit Draft, Create Sales Order and Add line disabled, Discard draft still allowed", async () => {
    setupDraft({ locked: true });
    expect(screen.getByRole("button", { name: "Edit Draft" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Create Sales Order" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: /Add line/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Discard draft/ })).toBeEnabled();
  });
});
