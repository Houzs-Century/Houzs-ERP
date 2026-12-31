import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { DataTable, type Column } from "./DataTable";
import { downloadCSV } from "../lib/csv";

vi.mock("../lib/csv", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/csv")>();
  return { ...actual, downloadCSV: vi.fn() };
});

type Row = { id: number; name: string; city: string };
const ROWS: Row[] = Array.from({ length: 1000 }, (_, i) => ({
  id: i,
  name: `Row ${String(i).padStart(4, "0")}`,
  city: i % 2 ? "Klang" : "Ipoh",
}));
const columns: Column<Row>[] = [
  { key: "name", label: "Name", render: (r) => r.name, getValue: (r) => r.name },
  { key: "city", label: "City", render: (r) => r.city, getValue: (r) => r.city },
];
const mounted = () => document.querySelectorAll("tbody tr[data-vrow]").length;
const written = () => String(vi.mocked(downloadCSV).mock.calls[0]?.[1] ?? "");

beforeEach(() => {
  localStorage.clear();
  vi.mocked(downloadCSV).mockClear();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: false, media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
      addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    })),
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DataTable row windowing", () => {
  it("mounts only a screenful of 1,000 rows, yet Export writes all 1,000", () => {
    render(<DataTable tableId="win-export" exportName="x" columns={columns} rows={ROWS} getRowKey={(r) => r.id} />);
    expect(mounted()).toBeGreaterThan(0);
    expect(mounted()).toBeLessThan(80);
    expect(screen.queryByText("Row 0999")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Export$/ }));
    expect(written()).toContain("Row 0000");
    expect(written()).toContain("Row 0999");
    expect(written().trim().split("\n")).toHaveLength(1001);
  });

  it("the toolbar search finds a row that was never mounted", async () => {
    render(
      <DataTable tableId="win-search" columns={columns} rows={ROWS} getRowKey={(r) => r.id}
        clientSearch={{ placeholder: "Search rows" }} />,
    );
    expect(screen.queryByText("Row 0999")).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("Search rows"), { target: { value: "Row 0999" } });
    await waitFor(() => expect(screen.getByText("Row 0999")).toBeTruthy());
    expect(mounted()).toBe(1);
  });

  it("keeps a pinned column sticky in the windowed rows", () => {
    localStorage.setItem("dt:pinned:win-pin", JSON.stringify(["name"]));
    render(<DataTable tableId="win-pin" columns={columns} rows={ROWS} getRowKey={(r) => r.id} />);
    expect(mounted()).toBeLessThan(80);
    const firstRow = document.querySelector("tbody tr[data-vrow]")!;
    const nameCell = [...firstRow.querySelectorAll("td")].find((td) => td.textContent === "Row 0000")!;
    expect(nameCell.style.position).toBe("sticky");
  });

  it("first draws just enough rows to fill the window, then the rows kept ready below", () => {
    const table = <DataTable tableId="win-first" columns={columns} rows={ROWS} getRowKey={(r) => r.id} />;
    const firstDraw = renderToString(table).match(/data-vrow/g)?.length;
    expect(firstDraw).toBe(25);
    render(table);
    expect(mounted()).toBeGreaterThan(25);
  });

  it.each([
    ["at full size, only the rows that fit below where the loading table stood", false, 10],
    ["shrunk to fit, a whole window of rows, as shrunk rows are shorter", true, 25],
  ])("first draws, %s", (_, fitted, expected) => {
    if (fitted) localStorage.setItem("dt:fit:win-below", JSON.stringify(true));
    const place = vi.spyOn(HTMLTableSectionElement.prototype, "getBoundingClientRect").mockReturnValue({ top: 470 } as DOMRect);
    let firstDraw = 0;
    const table = (rows: Row[] | null) => (
      <DataTable tableId="win-below" fitToWidth columns={columns} rows={rows} loading={!rows} getRowKey={(r) => r.id}
        onFilteredRowsChange={() => { firstDraw = mounted(); }} />
    );
    const view = render(table(null));
    view.rerender(table(ROWS));
    place.mockRestore();
    expect(firstDraw).toBe(expected);
    expect(mounted()).toBeGreaterThan(25);
  });

  it("a list that changes before the first draw is on screen does not pull the spare rows in early", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    let drawn = 0;
    const table = (rows: Row[]) => (
      <DataTable tableId="win-early" columns={columns} rows={rows} getRowKey={(r) => r.id}
        onFilteredRowsChange={() => { drawn = mounted(); }} />
    );
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    flushSync(() => root.render(table(ROWS)));
    flushSync(() => root.render(table(ROWS.slice(0, 900))));
    drawn = 0;
    root.render(table(ROWS.slice(0, 800)));
    await vi.waitFor(() => expect(drawn).toBeGreaterThan(0));
    expect(drawn).toBe(25);
    await vi.waitFor(() => expect(mounted()).toBeGreaterThan(25));
    root.unmount();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps its height once scrolled past, so what stands below it stays where it is", () => {
    const rowHeight = 26;
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.matches("tr[data-vrow]") ? rowHeight : 0;
    });
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    render(<DataTable tableId="win-past" embedded columns={columns} rows={ROWS.slice(0, 64)} getRowKey={(r) => r.id} />);
    const body = document.querySelector("tbody")!;
    const height = () =>
      [...body.children].reduce((total, tr) => total + (tr.hasAttribute("data-vrow")
        ? rowHeight
        : Number.parseFloat(tr.querySelector("td")?.style.height || "0")), 0);
    const scrolledBy = (past: number) => {
      vi.spyOn(body, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -past, 1000, height()));
      act(() => {
        window.dispatchEvent(new Event("scroll"));
        frames.splice(0).forEach((frame) => frame(0));
      });
    };

    for (const past of [800, 1_664, 2_400, 5_000, 12_000]) {
      scrolledBy(past);
      expect(height(), `scrolled ${past} px past its top`).toBe(64 * rowHeight);
    }
    scrolledBy(0);
    expect(screen.getByText("Row 0000")).toBeTruthy();
    expect(height()).toBe(64 * rowHeight);
  });

  it("does not move the rows under the reader when rows of another height come into view", () => {
    const heightOf = (i: number) => (i % 40 < 20 ? 26 : 78);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.matches("tr[data-vrow]") ? heightOf(Number(this.dataset.rowkey)) : 0;
    });
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    render(<DataTable tableId="win-mixed" embedded columns={columns} rows={ROWS} getRowKey={(r) => r.id} />);
    const body = document.querySelector("tbody")!;
    for (let past = 0; past <= 12_000; past += 260) {
      vi.spyOn(body, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -past, 1000, 0));
      act(() => {
        window.dispatchEvent(new Event("scroll"));
        frames.splice(0).forEach((frame) => frame(0));
      });
      const first = Number(document.querySelector<HTMLElement>("tbody tr[data-vrow]")!.dataset.rowkey);
      const space = Number.parseFloat(document.querySelector<HTMLElement>("tbody tr[aria-hidden] td")!.style.height);
      const above = Array.from({ length: first }, (_, i) => heightOf(i)).reduce((a, b) => a + b, 0);
      if (first > 0) expect(space, `space above row ${first}`).toBe(above);
    }
  });
});
