import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Panel } from "./Panel";
import { ResizableDrawer } from "./ResizableDrawer";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const closePanel = vi.fn();
const closeDrawer = vi.fn();

describe("Escape closes one window at a time", () => {
  it("a panel opened from a drawer closes alone; the drawer that holds it stays", () => {
    const drawer = (panelOpen: boolean) => (
      <ResizableDrawer onClose={closeDrawer} title="Order" storageKey="test-drawer">
        {panelOpen && <Panel open onClose={closePanel} title="New Service Case" centered>form</Panel>}
      </ResizableDrawer>
    );
    const view = render(drawer(false));
    view.rerender(drawer(true));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(closePanel).toHaveBeenCalledTimes(1);
    expect(closeDrawer).not.toHaveBeenCalled();
    view.rerender(drawer(false));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeDrawer).toHaveBeenCalledTimes(1);
  });

  it("a panel with unsaved typing asks instead of closing", () => {
    const ask = vi.fn();
    render(<Panel open dirty onClose={closePanel} onAttemptClose={ask} title="New Service Case">form</Panel>);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(closePanel).not.toHaveBeenCalled();
  });

  it("a closed panel takes no key", () => {
    render(<Panel open={false} onClose={closePanel} title="New Service Case">form</Panel>);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(closePanel).not.toHaveBeenCalled();
  });

  it("a centred panel sits above the Last Mile drawer it is opened from", () => {
    render(<Panel open centered onClose={closePanel} title="New Service Case">form</Panel>);
    expect(screen.getByRole("dialog", { name: "New Service Case" }).className).toContain("z-[95]");
  });
});
