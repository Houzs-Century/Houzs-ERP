import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DataTableCardDetails } from "./DataTableCardDetails";
import type { Column } from "./dataTableTypes";

type Row = { id: string };
const columns = [
  { key: "item", label: "Item" },
  { key: "qty", label: "Qty" },
  { key: "note", label: "Note" },
] as unknown as Column<Row>[];
const childRows = () => [
  { key: "head", caption: "Two lines", cells: {} },
  { key: "a", cells: { item: "SOFA-1", qty: 2, note: "" } },
];

describe("what a phone card shows when its details are opened", () => {
  it("opens and closes with one press, without opening the row itself", () => {
    const onToggle = vi.fn();
    const onRow = vi.fn();
    render(
      <div onClick={onRow}>
        <DataTableCardDetails row={{ id: "1" }} expandable={{ childRows }} columns={columns} open={false} onToggle={onToggle} />
      </div>,
    );
    expect(screen.queryByText("SOFA-1")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onRow).not.toHaveBeenCalled();
  });

  it("stacks each line with the names of its columns and leaves empty ones out", () => {
    render(<DataTableCardDetails row={{ id: "1" }} expandable={{ childRows }} columns={columns} open onToggle={() => {}} />);
    expect(screen.getByText("Two lines")).toBeTruthy();
    expect(screen.getByText("Item").nextSibling?.textContent).toBe("SOFA-1");
    expect(screen.getByText("Qty").nextSibling?.textContent).toBe("2");
    expect(screen.queryByText("Note")).toBeNull();
    expect(screen.getByRole("button", { name: "Hide details" })).toBeTruthy();
  });

  it("shows a table's own details when it has no lines", () => {
    render(<DataTableCardDetails row={{ id: "7" }} expandable={{ render: (r: Row) => <p>Record {r.id}</p> }} columns={columns} open onToggle={() => {}} />);
    expect(screen.getByText("Record 7")).toBeTruthy();
  });
});
