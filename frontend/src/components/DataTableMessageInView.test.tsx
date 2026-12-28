import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { DataTable, type Column } from "./DataTable";
import { DataTableMessageRow } from "./DataTableMessageRow";

type Row = { id: string };
const columns: Column<Row>[] = Array.from({ length: 20 }, (_, i) => ({
  key: `c${i}`, label: `Column ${i}`, width: "200px", render: () => "x", getValue: () => "x",
}));

let visibleWidth = 0;
let resize: (() => void)[] = [];
const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");

beforeEach(() => {
  localStorage.clear();
  visibleWidth = 800;
  resize = [];
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) { return this.firstElementChild?.tagName === "TABLE" ? visibleWidth : 0; },
  });
  vi.stubGlobal("ResizeObserver", class {
    constructor(private cb: () => void) {}
    observe() { resize.push(this.cb); }
    unobserve() {}
    disconnect() { resize = resize.filter((cb) => cb !== this.cb); }
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", originalClientWidth);
  else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
});

const table = (props: { error?: string }) => (
  <DataTable tableId="t-message-in-view" columns={columns} rows={[]} getRowKey={(r: Row) => r.id} emptyLabel="No orders yet." {...props} />
);
const pinned = (text: string) => screen.getByText(text).closest<HTMLElement>(".sticky")!;

describe("DataTable message in a table wider than the screen", () => {
  for (const [what, error, text] of [
    ["empty message", undefined, "No orders yet."],
    ["load error and its Retry", "HTTP 503", "Couldn't load this list."],
  ] as const) {
    it(`keeps the ${what} inside the visible width`, () => {
      render(table({ error }));
      const pin = pinned(text);
      expect(pin.className.split(/\s+/)).toContain("left-0");
      expect((pin.firstElementChild as HTMLElement).style.width).toBe("800px");
      if (error) expect(pin.contains(screen.getByRole("button", { name: "Retry" }))).toBe(true);
    });
  }

  it("stays at normal size when Fit shrinks the table", () => {
    render(<table><tbody><DataTableMessageRow colSpan={2} scale={0.25} className="py-20">No orders yet.</DataTableMessageRow></tbody></table>);
    expect((pinned("No orders yet.").firstElementChild as HTMLElement).style.zoom).toBe("4");
  });

  it("follows the visible width when the window changes size", () => {
    render(table({}));
    visibleWidth = 500;
    act(() => resize.forEach((cb) => cb()));
    expect((pinned("No orders yet.").firstElementChild as HTMLElement).style.width).toBe("500px");
  });
});
