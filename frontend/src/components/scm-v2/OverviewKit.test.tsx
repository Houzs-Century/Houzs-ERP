import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const device = vi.hoisted(() => ({ phone: true }));
vi.mock("../../hooks/useSmallViewport", () => ({ useSmallViewport: () => device.phone }));
import { Panel, showPanel } from "./OverviewKit";
import { PageFilters, type PageFilter } from "./PageFilters";

const panel = (phone: "open" | "closed") => render(
  <Panel id="rent" title="Venue rent" note="Highest: Mid Valley" how={["Total rent ÷ booth area."]} phone={phone}><p>the rows</p></Panel>,
);
beforeEach(() => { device.phone = true; Element.prototype.scrollIntoView = vi.fn(); });

describe("Panel", () => {
  it("a folded panel on a phone keeps its fact in sight and opens on a tap", () => {
    panel("closed");
    expect(screen.queryByText("the rows")).toBeNull();
    const head = screen.getByRole("button", { name: /Venue rent/ });
    expect(head.textContent).toContain("Highest: Mid Valley");
    fireEvent.click(head);
    expect(screen.getByText("the rows")).toBeTruthy();
  });

  it("is always whole on a computer", () => {
    device.phone = false;
    panel("closed");
    expect(screen.getByText("the rows")).toBeTruthy();
  });

  it("keeps how a figure is counted behind the i", () => {
    panel("open");
    expect(screen.queryByText("Total rent ÷ booth area.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "How this is counted: Venue rent" }));
    expect(screen.getByText("Total rent ÷ booth area.")).toBeTruthy();
  });

  it("unfolds and comes into view when another part of the page points at it", () => {
    vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => { run(0); return 0; });
    panel("closed");
    act(() => { showPanel("something-else"); });
    expect(screen.queryByText("the rows")).toBeNull();
    act(() => { showPanel("rent"); });
    expect(screen.getByText("the rows")).toBeTruthy();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("PageFilters", () => {
  const filters = (brand: string, onChange = vi.fn()): PageFilter[] => [
    { label: "Brand", all: "All brands", value: brand, options: [["a", "AKEMI"], ["z", "ZANOTTI"]], onChange },
    { label: "State", all: "All states", value: "", options: [["kl", "Kuala Lumpur"]], onChange: vi.fn() },
  ];

  it("is one button on a phone that says how many filters are on, each removable", () => {
    const onChange = vi.fn();
    render(<PageFilters filters={filters("z", onChange)} onClear={() => {}} />);
    expect(screen.queryByLabelText("Brand")).toBeNull();
    expect(screen.getByRole("button", { name: "Filter (1)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove filter: Brand" }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("opens them on their own screen", () => {
    const onChange = vi.fn();
    const onClear = vi.fn();
    render(<PageFilters filters={filters("", onChange)} onClear={onClear} />);
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    fireEvent.change(screen.getByLabelText("Brand"), { target: { value: "a" } });
    expect(onChange).toHaveBeenCalledWith("a");
    fireEvent.click(screen.getByRole("button", { name: "Show results" }));
    expect(screen.queryByLabelText("Brand")).toBeNull();
  });

  it("is a row of lists on a computer", () => {
    device.phone = false;
    render(<PageFilters filters={filters("")} onClear={() => {}} />);
    expect(screen.getByLabelText("Brand")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Filter/ })).toBeNull();
  });
});
