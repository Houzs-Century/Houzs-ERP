import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DataTable, type Column } from "./DataTable";

type Row = { id: number; no: string; customer: string; status: string; date: string; total: string; note: string; venue: string };
const rows: Row[] = [{ id: 1, no: "SO-9", customer: "Ah Seng", status: "Confirmed", date: "11 Jan", total: "RM 10.00", note: "", venue: "-" }];
const column = (key: keyof Row, label: string): Column<Row> => ({ key, label, render: (r) => r[key], getValue: (r) => r[key] });
const columns: Column<Row>[] = [
  column("no", "Doc No."),
  column("customer", "Customer"),
  column("status", "Status"),
  column("date", "Delivery date"),
  column("total", "Total"),
  column("venue", "Venue"),
  column("note", "Note"),
];

beforeEach(() => {
  localStorage.clear();
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

const card = () => document.querySelector<HTMLElement>("[data-mobile-card]")!;

describe("a list row on a phone", () => {
  it("writes no label for a cell with nothing in it, and keeps the rest one press away", () => {
    render(<DataTable tableId="card-blank" columns={columns} rows={rows} getRowKey={(r) => r.id} />);
    expect(card().textContent).toContain("Delivery date");
    expect(card().textContent).not.toContain("Venue");
    expect(card().textContent).not.toContain("Note");
  });

  it("opens the record with one tap, using the double-click action when that is the only one", () => {
    const open = vi.fn();
    render(<DataTable tableId="card-open" columns={columns} rows={rows} getRowKey={(r) => r.id} onRowDoubleClick={open} />);
    fireEvent.click(card());
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("puts the right-click actions behind one button, without opening the record", () => {
    const open = vi.fn();
    const cancel = vi.fn();
    render(
      <DataTable tableId="card-menu" columns={columns} rows={rows} getRowKey={(r) => r.id} onRowClick={open}
        contextMenu={() => [{ label: "Cancel order", onClick: cancel }]} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it("ticks a row without opening it", () => {
    const open = vi.fn();
    const toggle = vi.fn();
    render(
      <DataTable tableId="card-tick" columns={columns} rows={rows} getRowKey={(r) => r.id} onRowClick={open}
        selection={{ selectedIds: new Set(), onToggle: toggle, onToggleAll: vi.fn(), rowLabel: () => "Tick SO-9" }} />,
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Tick SO-9" }));
    expect(toggle).toHaveBeenCalledWith("1");
    expect(open).not.toHaveBeenCalled();
  });

  it("shows the columns the card has no room for when asked", () => {
    const many = [...columns, ...["a", "b", "c"].map((k) => ({ key: k, label: `Extra ${k}`, render: () => `value ${k}` }))];
    const open = vi.fn();
    render(<DataTable tableId="card-all" columns={many} rows={rows} getRowKey={(r) => r.id} onRowClick={open} />);
    expect(screen.queryByText("value c")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all details" }));
    expect(screen.getByText("value c")).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
  });
});
