import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { DataTable, type Column } from "./DataTable";
import { resetInVisitColFilters } from "./dataTableColFilterMemory";
import { filterPopoverSize } from "./DataTableFilterPopover";

type Row = { id: number; doc: string; debtor: string; amount: number };
const rows: Row[] = [
  { id: 1, doc: "HC-SO-2612-001", debtor: "Chai Min Yeaw", amount: 1200 },
  { id: 2, doc: "HC-SO-2612-005", debtor: "Ryan Koo", amount: 800 },
  { id: 3, doc: "HC-SO-2612-030", debtor: "Lim Ye Tong", amount: 4000 },
  { id: 4, doc: "HC-SO-2611-300", debtor: "Tan Wei Ling", amount: 2500 },
  { id: 5, doc: "HC-SO-013255", debtor: "Siti Aminah", amount: 950 },
];
const columns: Column<Row>[] = [
  { key: "doc", label: "Doc. No.", render: (r) => r.doc, getValue: (r) => r.doc },
  { key: "debtor", label: "Debtor Name", render: (r) => r.debtor, getValue: (r) => r.debtor },
  { key: "amount", label: "Amount", render: (r) => String(r.amount), getValue: (r) => r.amount, numberValue: (r) => r.amount, filterType: "number" },
];
const shown = () => Array.from(document.querySelectorAll("tbody tr[data-vrow]")).map((tr) => tr.querySelector("td")?.textContent ?? "");
const open = (label: string) => fireEvent.click(screen.getByRole("button", { name: `Filter & sort ${label}` }));
const docs = () => shown().filter((t) => t.startsWith("HC-"));

beforeEach(() => {
  localStorage.clear();
  resetInVisitColFilters();
});
afterEach(cleanup);

const renderTable = () =>
  render(<DataTable tableId="col-filter-redesign" persistFilters={false} rows={rows} columns={columns} getRowKey={(r) => r.id} />);

describe("the redesigned column filter", () => {
  it("a document number column opens on Find, and part of the number finds it", () => {
    renderTable();
    open("Doc. No.");
    expect(screen.getByRole("button", { name: "Find" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(screen.getByLabelText("Find in Doc. No."), { target: { value: "13255" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(docs()).toEqual(["HC-SO-013255"]);
    expect(screen.getByRole("button", { name: /Remove filter Doc. No.: contains "13255"/ })).toBeTruthy();
  });

  it("Range takes short input, shows the full numbers and filters between them", () => {
    renderTable();
    open("Doc. No.");
    fireEvent.click(screen.getByRole("button", { name: "Range" }));
    fireEvent.change(screen.getByLabelText("Doc. No. from"), { target: { value: "2612-001" } });
    fireEvent.change(screen.getByLabelText("Doc. No. to"), { target: { value: "010" } });
    expect(screen.getByTestId("doc-from-resolved").textContent).toBe("= HC-SO-2612-001");
    expect(screen.getByTestId("doc-to-resolved").textContent).toBe("= HC-SO-2612-010");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(docs().sort()).toEqual(["HC-SO-2612-001", "HC-SO-2612-005"]);
    const chip = screen.getByRole("button", { name: /Remove filter Doc. No.: HC-SO-2612-001 to 010/ });
    fireEvent.click(chip);
    expect(docs()).toHaveLength(5);
  });

  it("a number column filters by Min / Max; a text column by Contains", () => {
    renderTable();
    open("Amount");
    fireEvent.change(screen.getByLabelText("Minimum"), { target: { value: "1000" } });
    fireEvent.change(screen.getByLabelText("Maximum"), { target: { value: "3000" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(docs().sort()).toEqual(["HC-SO-2611-300", "HC-SO-2612-001"]);
    open("Debtor Name");
    fireEvent.change(screen.getByLabelText("Debtor Name contains"), { target: { value: "ling" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(docs()).toEqual(["HC-SO-2611-300"]);
    const chips = screen.getByTestId("active-filters-chip");
    fireEvent.click(within(chips).getByRole("button", { name: "Clear all" }));
    expect(docs()).toHaveLength(5);
  });

  it("Cancel puts back what the column had when the popover opened", () => {
    renderTable();
    open("Debtor Name");
    fireEvent.click(screen.getByRole("checkbox", { name: /Ryan Koo/ }));
    expect(docs()).toEqual(["HC-SO-2612-005"]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(docs()).toHaveLength(5);
  });

  it("sort sits on one line at the top as small buttons", () => {
    renderTable();
    open("Debtor Name");
    fireEvent.click(screen.getByRole("button", { name: "Sort Z → A" }));
    expect(docs()[0]).toBe("HC-SO-2611-300");
  });

  it("is about 380 px wide on a desktop and a normal 340 px popover on a phone", () => {
    expect(filterPopoverSize({ width: 1280, height: 800 })).toEqual({ width: 380, maxHeight: 640 });
    expect(filterPopoverSize({ width: 390, height: 844 })).toEqual({ width: 340, maxHeight: 520 });
    expect(filterPopoverSize({ width: 320, height: 640 })).toEqual({ width: 296, maxHeight: 480 });
  });
});
